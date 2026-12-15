/**
 * Dose confirmation by camera — the patient is guided through actually taking the
 * pill: face in frame → show the pill between two fingers → put it in the mouth
 * (fingers at an open mouth) → swallow. Two MediaPipe models (face + hand) run in
 * the browser; the step logic is in lib/intakeCheck.ts. Nothing is uploaded —
 * video never leaves the phone. Models are served by our own site (public/mediapipe).
 *
 * "Confirm manually" stays available; the dose is then recorded as manual, so the
 * doctor can tell camera-checked doses from self-reported ones.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, ScanFace, Loader2, X, RotateCcw, CameraOff, ShieldCheck, Check } from 'lucide-react';
import { useLanguage } from '../contexts/LanguageContext';
import type { HandLandmarker as HandLandmarkerT, FaceLandmarker as FaceLandmarkerT } from '@mediapipe/tasks-vision';
import { advance, initialCheck, measure, STEPS, type CheckState, type Frame } from '../lib/intakeCheck';
import { cn } from '../lib/utils';

export type VerifyMethod = 'camera' | 'manual';
interface CameraCheckProps {
  onVerify: (success: boolean, method: VerifyMethod) => void;
  onClose: () => void;
  reward?: number;
}

type Status = 'starting' | 'loading' | 'analyzing' | 'success' | 'failed';
type FailReason = 'denied' | 'nocamera' | 'insecure' | 'model' | 'busy' | 'noframes' | 'other';

// A promise that gives up after `ms` (webcam and GPU calls can hang instead of failing).
const withTimeout = <T,>(p: Promise<T>, ms: number, what: string) => Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error('timeout:' + what)), ms))]);
const sleepMs = (ms: number) => new Promise(r => setTimeout(r, ms));

const BASE = (import.meta as any).env?.BASE_URL || '/';
const HAND_LINKS: [number, number][] = [
  [0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17],
];
// outer lip contour, for drawing the mouth
const LIPS = [61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291, 375, 321, 405, 314, 17, 84, 181, 91, 146, 61];

// The models are ~8 MB + ~4 MB; keep one instance of each for the whole session.
let modelsPromise: Promise<{ hand: HandLandmarkerT; face: FaceLandmarkerT }> | null = null;
function getModels() {
  if (!modelsPromise) {
    modelsPromise = (async () => {
      const { FilesetResolver, HandLandmarker, FaceLandmarker } = await import('@mediapipe/tasks-vision');
      const fileset = await FilesetResolver.forVisionTasks(`${BASE}mediapipe/wasm`);
      // The GPU path can hang on some Windows graphics drivers — give it 15 s, then use the CPU.
      const withFallback = async <T,>(make: (d: 'GPU' | 'CPU') => Promise<T>) => { try { return await withTimeout(make('GPU'), 15000, 'gpu'); } catch { return await make('CPU'); } };
      const [hand, face] = await Promise.all([
        withFallback(delegate => HandLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: `${BASE}mediapipe/hand_landmarker.task`, delegate },
          runningMode: 'VIDEO', numHands: 1, minHandDetectionConfidence: 0.5, minHandPresenceConfidence: 0.5, minTrackingConfidence: 0.5,
        })),
        withFallback(delegate => FaceLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: `${BASE}mediapipe/face_landmarker.task`, delegate },
          runningMode: 'VIDEO', numFaces: 1, outputFaceBlendshapes: true,
        })),
      ]);
      return { hand, face };
    })();
    modelsPromise.catch(() => { modelsPromise = null; }); // allow a retry
  }
  return modelsPromise;
}

const STEP_KEYS = { face: 'intakeStepFace', show: 'intakeStepShow', toMouth: 'intakeStepMouth', swallow: 'intakeStepSwallow' } as const;
const HINT_KEYS = { noFace: 'intakeHintNoFace', closer: 'intakeHintCloser', noHand: 'intakeHintNoHand', pinch: 'intakeHintPinch', openMouth: 'intakeHintOpenMouth', handAway: 'intakeHintHandAway', ok: '' } as const;

export default function CameraCheck({ onVerify, onClose, reward = 50 }: CameraCheckProps) {
  const { t } = useLanguage();
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef(0);
  const doneRef = useRef(false);
  const checkRef = useRef<CheckState>(initialCheck());
  const onVerifyRef = useRef(onVerify);
  onVerifyRef.current = onVerify;

  const [status, setStatus] = useState<Status>('starting');
  const [reason, setReason] = useState<FailReason>('other');
  const [check, setCheck] = useState<CheckState>(initialCheck());
  const [attempt, setAttempt] = useState(0);
  const [method, setMethod] = useState<VerifyMethod>('camera');
  const [stuck, setStuck] = useState(false);
  const [detail, setDetail] = useState('');   // technical reason, shown small on the error screen
  useEffect(() => {
    setStuck(false);
    if (status !== 'analyzing') return;
    const id = setTimeout(() => setStuck(true), 25000);
    return () => clearTimeout(id);
  }, [check.step, status]);

  const finish = useCallback((m: VerifyMethod) => {
    if (doneRef.current) return;
    doneRef.current = true;
    setMethod(m);
    setStatus('success');
    setTimeout(() => onVerifyRef.current(true, m), 1400);
  }, []);

  useEffect(() => {
    let cancelled = false;
    checkRef.current = initialCheck();
    setCheck(checkRef.current);
    const fail = (r: FailReason) => { if (!cancelled) { setReason(r); setStatus('failed'); } };

    setDetail('');
    (async () => {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) { fail('insecure'); return; }
      setStatus('starting');
      let stream: MediaStream | null = null;
      // On Windows a webcam is used by one program at a time; right after the previous check
      // (or while another tab / Zoom / Telegram holds it) opening it fails or hangs — retry a few times.
      // The last two tries ask for "any camera" with no size / facing wishes (some webcams refuse those).
      for (let i = 0; i < 4 && !stream; i++) {
        const constraints: MediaStreamConstraints = i < 2
          ? { video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }, audio: false }
          : { video: true, audio: false };
        const pending = navigator.mediaDevices.getUserMedia(constraints);
        try {
          stream = await withTimeout(pending, 12000, 'camera');
        } catch (e: any) {
          // If it opens after we stopped waiting, close it at once — otherwise it keeps the webcam busy.
          pending.then(late => late.getTracks().forEach(tr => tr.stop())).catch(() => {});
          if (cancelled) return;
          const n = e?.name || '';
          setDetail(`${n || 'Error'}: ${e?.message || e}`);
          if (n === 'NotAllowedError' || n === 'SecurityError' || n === 'PermissionDeniedError') { fail('denied'); return; }
          if (n === 'NotFoundError' || n === 'DevicesNotFoundError') { fail('nocamera'); return; }
          if (i === 3) { fail(/NotReadable|TrackStart|Abort|SourceUnavailable/.test(n) || /timeout/.test(e?.message) ? 'busy' : 'other'); return; }
          await sleepMs(900);
        }
      }
      if (!stream) return;
      if (cancelled) { stream.getTracks().forEach(tr => tr.stop()); return; }
      streamRef.current = stream;
      const video = videoRef.current!;
      video.srcObject = stream;
      try { await video.play(); } catch { /* muted + playsInline autoplays */ }

      setStatus('loading');
      let models: Awaited<ReturnType<typeof getModels>>;
      try { models = await withTimeout(getModels(), 40000, 'models'); } catch (e: any) { console.error('Camera models failed to load', e); setDetail(`model: ${e?.message || e}`); fail('model'); return; }
      if (cancelled) return;
      setStatus('analyzing');

      let lastTime = -1, lastUi = 0, lastFrameAt = performance.now();
      const loop = () => {
        if (cancelled || doneRef.current) return;
        // No new picture from the webcam for 8 s (black screen: the camera was taken by another program).
        // Counted from the end of the last processed frame, so a slow first (warm-up) detection doesn't trip it.
        if (performance.now() - lastFrameAt > 8000) { fail('noframes'); return; }
        if (video.readyState >= 2 && video.currentTime !== lastTime) {
          lastTime = video.currentTime;
          const now = performance.now();
          const w = video.videoWidth, h = video.videoHeight;
          let faceRes: any = null, handRes: any = null;
          try { faceRes = models.face.detectForVideo(video, now); } catch { /* skip frame */ }
          try { handRes = models.hand.detectForVideo(video, now); } catch { /* skip frame */ }
          const toPx = (l: any[] | undefined) => l ? l.map(p => ({ x: p.x * w, y: p.y * h })) : null;
          const jaw = faceRes?.faceBlendshapes?.[0]?.categories?.find((c: any) => c.categoryName === 'jawOpen')?.score;
          const frame: Frame = { t: now, face: toPx(faceRes?.faceLandmarks?.[0]), jawOpen: jaw, hand: toPx(handRes?.landmarks?.[0]), width: w, height: h };
          const prevStep = checkRef.current.step;
          const next = advance(checkRef.current, frame);
          checkRef.current = next;
          draw(canvasRef.current, frame, next);
          // React state ~10×/s is plenty for the text and the progress bar
          if (now - lastUi > 100 || next.step !== prevStep) { lastUi = now; setCheck(next); }
          if (next.step === 'done') { finish('camera'); return; }
          lastFrameAt = performance.now();
        }
        rafRef.current = requestAnimationFrame(loop);
      };
      rafRef.current = requestAnimationFrame(loop);
    })().catch((e: any) => { console.error('Camera check failed', e); setDetail(`${e?.name || 'Error'}: ${e?.message || e}`); fail('other'); });

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafRef.current);
      streamRef.current?.getTracks().forEach(tr => tr.stop());
      streamRef.current = null;
      if (videoRef.current) videoRef.current.srcObject = null; // release the webcam right away
    };
  }, [attempt, finish]);

  // Stop the camera as soon as we're done.
  useEffect(() => {
    if (status === 'success' || status === 'failed') streamRef.current?.getTracks().forEach(tr => tr.stop());
  }, [status]);

  const failText = reason === 'denied' ? t('cameraDenied')
    : reason === 'nocamera' ? t('cameraNotFound')
    : reason === 'insecure' ? t('cameraInsecure')
    : reason === 'model' ? t('cameraModelFailed')
    : reason === 'busy' ? t('cameraBusy' as any)
    : reason === 'noframes' ? t('cameraNoFrames' as any)
    : t('cameraStartFailed');

  const stepIdx = Math.max(0, STEPS.indexOf(check.step as any));
  const hintKey = HINT_KEYS[check.hint];

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/80 backdrop-blur-sm p-3 sm:p-4" onClick={onClose}>
      <div className="w-full max-w-md bg-[#1C1C1E] rounded-3xl overflow-hidden border border-white/10 relative shadow-2xl flex flex-col max-h-[96dvh]" onClick={e => e.stopPropagation()}>
        <div className="p-4 flex justify-between items-center border-b border-white/10 shrink-0">
          <h3 className="text-white font-bold text-lg flex items-center gap-2"><ScanFace className="w-5 h-5 text-cyan-400" /> {t('intakeTitle' as any)}</h3>
          <button onClick={onClose} aria-label={t('close' as any)} className="p-2 bg-white/10 rounded-full text-white/70 hover:text-white transition"><X className="w-5 h-5" /></button>
        </div>

        <div className="relative w-full aspect-[3/4] max-h-[52dvh] bg-black shrink-0 overflow-hidden">
          {/* mirrored like a selfie camera; the overlay is mirrored the same way */}
          <video ref={videoRef} muted playsInline className="absolute inset-0 w-full h-full object-cover -scale-x-100" />
          <canvas ref={canvasRef} className="absolute inset-0 w-full h-full object-cover -scale-x-100 pointer-events-none" />

          {(status === 'starting' || status === 'loading') && (
            <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/75 backdrop-blur-sm text-center px-6">
              <Loader2 className="w-11 h-11 text-cyan-400 animate-spin mb-4" />
              <p className="text-cyan-300 font-semibold">{status === 'starting' ? t('cameraStarting') : t('cameraLoadingModel')}</p>
            </div>
          )}

          {status === 'analyzing' && (
            <>
              <div className="absolute top-3 inset-x-3 z-10">
                <div className="bg-black/65 backdrop-blur rounded-2xl px-4 py-3 border border-white/10 text-center">
                  <p className="text-[11px] font-black uppercase tracking-widest text-cyan-300">{stepIdx + 1} / 4</p>
                  <p className="text-white font-extrabold text-[17px] leading-snug mt-0.5">{t(STEP_KEYS[STEPS[stepIdx]] as any)}</p>
                  {hintKey && <p className="text-amber-300 text-[13px] font-bold mt-1">{t(hintKey as any)}</p>}
                  {stuck && <p className="text-white/70 text-[12px] font-semibold mt-1.5">{t('intakeStuck' as any)}</p>}
                </div>
              </div>
              <div className="absolute bottom-3 left-3 right-3">
                <div className="h-2 w-full bg-white/15 rounded-full overflow-hidden">
                  <div className="h-full bg-gradient-to-r from-emerald-500 to-cyan-400 rounded-full transition-[width] duration-100" style={{ width: `${Math.round(((stepIdx + check.progress) / 4) * 100)}%` }} />
                </div>
              </div>
            </>
          )}

          {status === 'failed' && (
            <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/90 p-6 text-center">
              <CameraOff className="w-12 h-12 text-amber-400 mb-4" />
              <p className="text-white font-semibold leading-relaxed mb-2">{failText}</p>
              {detail && <p className="text-white/40 text-[11px] font-mono break-all mb-4 max-w-full">{detail}</p>}
              {!detail && <div className="mb-3" />}
              {reason !== 'insecure' && (
                <button onClick={() => setAttempt(a => a + 1)} className="px-5 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-white font-bold text-sm flex items-center gap-2">
                  <RotateCcw className="w-4 h-4" />{t('retry' as any)}
                </button>
              )}
            </div>
          )}

          {status === 'success' && (
            <div className="absolute inset-0 flex flex-col items-center justify-center bg-emerald-600/30 backdrop-blur-md text-center px-6">
              <CheckCircle2 className="w-16 h-16 text-emerald-300 mb-4" />
              <p className="text-white font-black text-xl">{method === 'camera' ? t('cameraVerified') : t('intakeManualDone' as any)}</p>
              <p className="text-emerald-200 font-bold">{t('cameraCoins').replace('{amount}', String(reward))}</p>
            </div>
          )}
        </div>

        {status !== 'success' && (
          <div className="p-4 sm:p-5 overflow-y-auto space-y-4">
            <ol className="grid grid-cols-4 gap-1.5">
              {STEPS.map((s, i) => {
                const done = status === 'analyzing' && i < stepIdx, cur = status === 'analyzing' && i === stepIdx;
                return (
                  <li key={s} className={cn('rounded-xl px-1.5 py-2 text-center border transition-colors',
                    done ? 'bg-emerald-500/15 border-emerald-500/30' : cur ? 'bg-cyan-500/10 border-cyan-400/40' : 'bg-white/[0.03] border-white/10')}>
                    <span className={cn('mx-auto mb-1 w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-black',
                      done ? 'bg-emerald-500 text-white' : cur ? 'bg-cyan-400 text-black' : 'bg-white/10 text-white/60')}>
                      {done ? <Check className="w-3.5 h-3.5" /> : i + 1}
                    </span>
                    <span className={cn('block text-[10px] leading-tight font-bold', done ? 'text-emerald-200' : cur ? 'text-white' : 'text-white/45')}>{t((STEP_KEYS[s] + 'Short') as any)}</span>
                  </li>
                );
              })}
            </ol>
            <p className="text-white/45 text-xs text-center flex items-center justify-center gap-1.5"><ShieldCheck className="w-3.5 h-3.5 shrink-0" />{t('cameraPrivacy')}</p>
            <button onClick={() => finish('manual')}
              className="w-full py-3.5 bg-white/5 hover:bg-white/10 text-white/85 font-bold rounded-2xl border border-white/10 active:scale-95 transition-all text-sm">
              {t('cameraManualVerify')}
            </button>
            <p className="text-white/35 text-[11px] text-center -mt-2">{t('intakeManualNote' as any)}</p>
          </div>
        )}
      </div>
    </div>
  );
}

// Overlay: mouth outline (green when open), fingertips, hand skeleton.
function draw(canvas: HTMLCanvasElement | null, f: Frame, s: CheckState) {
  const ctx = canvas?.getContext('2d');
  if (!canvas || !ctx || !f.width) return;
  if (canvas.width !== f.width) { canvas.width = f.width; canvas.height = f.height; }
  ctx.clearRect(0, 0, f.width, f.height);
  const m = measure(f);
  const lw = Math.max(2, f.width / 180);
  if (f.face && m.faceOk) {
    ctx.lineWidth = lw;
    ctx.strokeStyle = m.mouthOpen ? 'rgba(52,211,153,0.95)' : 'rgba(255,255,255,0.7)';
    ctx.beginPath();
    LIPS.forEach((i, k) => { const p = f.face![i]; if (k) ctx.lineTo(p.x, p.y); else ctx.moveTo(p.x, p.y); });
    ctx.stroke();
    if (s.step === 'toMouth' && m.mouth) {
      ctx.setLineDash([lw * 3, lw * 3]);
      ctx.strokeStyle = 'rgba(34,211,238,0.85)';
      ctx.beginPath(); ctx.arc(m.mouth.x, m.mouth.y, m.faceW * 0.5, 0, Math.PI * 2); ctx.stroke();
      ctx.setLineDash([]);
    }
  }
  if (f.hand) {
    const p = f.hand;
    ctx.lineWidth = lw;
    ctx.strokeStyle = m.pinch ? 'rgba(52,211,153,0.9)' : 'rgba(255,255,255,0.6)';
    ctx.beginPath();
    for (const [a, b] of HAND_LINKS) { ctx.moveTo(p[a].x, p[a].y); ctx.lineTo(p[b].x, p[b].y); }
    ctx.stroke();
    if (m.fingers) {
      ctx.fillStyle = m.nearMouth ? '#34d399' : m.pinch ? '#22d3ee' : '#f59e0b';
      ctx.beginPath(); ctx.arc(m.fingers.x, m.fingers.y, lw * 3.5, 0, Math.PI * 2); ctx.fill();
    }
  }
}
