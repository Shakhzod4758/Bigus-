// BIGUS AI voice in the browser: record the microphone, send it to /api/ai/transcribe, and play
// answers streamed from /api/ai/speak/stream (fallback /api/ai/speak). The ElevenLabs key is only on the server.
//
// iPhone Safari plays audio only from a tap. So the SAME <audio> element is "unlocked" with a
// silent clip inside the mic / 🔊 tap, and the answer (which arrives seconds later) plays through it.
import { tokens } from './api';

export const MAX_RECORD_MS = 30_000;

// 0.05 s of silence (8 kHz mono WAV) — played inside the tap to unlock the audio element on iOS.
const SILENCE = 'data:audio/wav;base64,UklGRkQDAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YSADAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==';

let player: HTMLAudioElement | null = null;
let currentUrl: string | null = null;
function audioEl() {
  if (!player) { player = new Audio(); player.preload = 'auto'; (player as any).playsInline = true; }
  return player;
}

// Call synchronously inside a click/tap handler.
export function unlockAudio() {
  try {
    const a = audioEl();
    if (!a.paused && a.src && a.src !== SILENCE) return;   // already speaking: don't interrupt
    a.muted = true;
    a.src = SILENCE;
    a.play().then(() => { a.pause(); a.muted = false; }).catch(() => { a.muted = false; });
  } catch { /* old browser: speaking may need a second tap */ }
}

export function stopSpeaking() {
  const a = audioEl();
  a.pause();
  a.onended = null;
  a.onerror = null;
  a.onplaying = null;
  if (currentUrl) { URL.revokeObjectURL(currentUrl); currentUrl = null; }
}

export type SpeakResult = 'played' | 'voice-off' | 'limit' | 'error';

const authHeaders = () => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${tokens.get('patient') || ''}` });

function play(src: string, onStart?: () => void): Promise<SpeakResult | 'unsupported'> {
  const a = audioEl();
  a.muted = false;
  a.src = src;
  let started = false;
  return new Promise((resolve) => {
    a.onended = () => { stopSpeaking(); resolve('played'); };
    a.onerror = () => resolve(started ? 'error' : 'unsupported');
    a.onplaying = () => { if (!started) { started = true; onStart?.(); } };
    a.play().catch((e) => resolve(e?.name === 'NotAllowedError' ? 'error' : 'unsupported'));
  });
}

// Old way, kept as a fallback: the whole mp3 first, then play.
async function speakWhole(text: string, language: string, onStart?: () => void): Promise<SpeakResult> {
  let r: Response;
  try { r = await fetch('/api/ai/speak', { method: 'POST', headers: authHeaders(), body: JSON.stringify({ text, language }) }); }
  catch { return 'error'; }
  if (r.status === 429) return 'limit';
  if (!(r.headers.get('content-type') || '').includes('audio')) {
    const j = await r.json().catch(() => ({}));
    return j?.reason === 'voice-off' ? 'voice-off' : 'error';
  }
  const blob = await r.blob();
  stopSpeaking();
  currentUrl = URL.createObjectURL(blob);
  const res = await play(currentUrl, onStart);
  return res === 'unsupported' ? 'error' : res;
}

// Speak an answer: streamed (the first words play while the rest is still being made). `streamUrl`
// comes ready with a spoken question's answer; otherwise a ticket is asked for. Resolves when
// playback ENDS (or fails). If this browser can't play the stream, falls back to the whole file.
export async function speakText(text: string, language: string, onStart?: () => void, streamUrl?: string): Promise<SpeakResult> {
  let url = streamUrl;
  if (!url) {
    let r: Response;
    try { r = await fetch('/api/ai/speak/start', { method: 'POST', headers: authHeaders(), body: JSON.stringify({ text, language }) }); }
    catch { return 'error'; }
    if (r.status === 429) return 'limit';
    const j = await r.json().catch(() => ({}));
    if (!j?.ok) return j?.reason === 'voice-off' ? 'voice-off' : 'error';
    url = String(j.url);
  }
  stopSpeaking();
  const res = await play(url, onStart);
  return res === 'unsupported' ? speakWhole(text, language, onStart) : res;
}

// Which "how to allow the microphone" instructions fit this phone.
export function micHelpKey(): 'aiMicHelpIos' | 'aiMicHelpAndroid' | 'aiMicHelpDesktop' {
  const ua = navigator.userAgent || '';
  if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'aiMicHelpIos';
  if (/Android/i.test(ua)) return 'aiMicHelpAndroid';
  return 'aiMicHelpDesktop';
}
// The site itself may forbid the microphone (server header Permissions-Policy: microphone=()).
export function micBlockedByPolicy(): boolean {
  const d = document as any;
  const pol = d.permissionsPolicy || d.featurePolicy;
  try { return !!pol?.allowsFeature && !pol.allowsFeature('microphone'); } catch { return false; }
}

// ---- recording ----
const MIME_CANDIDATES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/ogg'];
export const canRecord = () =>
  typeof window !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && typeof (window as any).MediaRecorder !== 'undefined';

export interface Recording { stop: () => Promise<Blob>; cancel: () => void }

// Starts recording; throws 'denied' | 'unsupported'. Stops by itself after MAX_RECORD_MS (onAutoStop).
export async function startRecording(onAutoStop: () => void): Promise<Recording> {
  if (typeof window !== 'undefined' && window.isSecureContext === false) throw new Error('insecure');
  if (!canRecord()) throw new Error('unsupported');
  if (micBlockedByPolicy()) throw new Error('denied');
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
  } catch (e: any) {
    throw new Error(e?.name === 'NotAllowedError' || e?.name === 'SecurityError' ? 'denied' : 'unsupported');
  }
  const MR = (window as any).MediaRecorder as typeof MediaRecorder;
  const mimeType = MIME_CANDIDATES.find(m => MR.isTypeSupported?.(m)) || '';
  const rec = new MR(stream, mimeType ? { mimeType, audioBitsPerSecond: 32000 } : undefined);
  const chunks: BlobPart[] = [];
  rec.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };
  const release = () => stream.getTracks().forEach(t => t.stop());
  const timer = setTimeout(onAutoStop, MAX_RECORD_MS);
  rec.start(250);
  return {
    stop: () => new Promise<Blob>((resolve) => {
      clearTimeout(timer);
      rec.onstop = () => { release(); resolve(new Blob(chunks, { type: rec.mimeType || mimeType || 'audio/webm' })); };
      if (rec.state === 'inactive') { release(); resolve(new Blob(chunks, { type: rec.mimeType || 'audio/webm' })); }
      else rec.stop();
    }),
    cancel: () => { clearTimeout(timer); rec.onstop = null; try { rec.stop(); } catch { /* */ } release(); },
  };
}

export type TranscribeResult = { ok: true; text: string } | { ok: false; reason: 'voice-off' | 'error' | 'empty' | 'limit' };

export async function transcribeAudio(blob: Blob, language: string): Promise<TranscribeResult> {
  if (blob.size < 800) return { ok: false, reason: 'empty' };
  try {
    const r = await fetch(`/api/ai/transcribe?language=${encodeURIComponent(language)}`, {
      method: 'POST',
      headers: { 'Content-Type': (blob.type || 'audio/webm').split(';')[0], Authorization: `Bearer ${tokens.get('patient') || ''}` },
      body: blob,
    });
    if (r.status === 429) return { ok: false, reason: 'limit' };
    const j = await r.json();
    return j?.ok ? { ok: true, text: String(j.text) } : { ok: false, reason: j?.reason === 'voice-off' ? 'voice-off' : j?.reason === 'empty' ? 'empty' : 'error' };
  } catch { return { ok: false, reason: 'error' }; }
}
