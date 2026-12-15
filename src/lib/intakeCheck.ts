/**
 * "Did the patient actually take the pill?" — a step-by-step check fed with what the
 * camera models see in each frame (MediaPipe face + hand landmarks, all on the phone).
 *
 *   1. face     — the face is in the frame, close enough
 *   2. show     — the pill is shown held between thumb and index finger
 *   3. toMouth  — the fingers reach the mouth while the mouth is open
 *   4. swallow  — the hand goes away, the mouth closes, the face stays in frame
 *
 * Pure logic (no camera, no React) so it can be tested with recorded / synthetic frames.
 */
export type Pt = { x: number; y: number };           // pixel coordinates
export type Frame = {
  t: number;                                         // ms
  face: Pt[] | null;                                 // 478 face landmarks
  jawOpen?: number;                                  // 0..1 blendshape, if available
  hand: Pt[] | null;                                 // 21 hand landmarks
  width: number; height: number;
};
export type Step = 'face' | 'show' | 'toMouth' | 'swallow' | 'done';
export type CheckState = {
  step: Step;
  since: number;          // when the current condition started to hold (ms), -1 = not holding
  miss: number;           // when the condition stopped holding (ms), -1 = it holds
  lastFace: number;       // last time a face was seen
  mouthOpenAt: number;    // last time the mouth was seen open
  progress: number;       // 0..1 progress of the current step
  mouth: Pt | null;       // last place the mouth was seen — the hand covers it while putting the pill in
  faceW: number;
  mouthAt: number;
  hint: 'noFace' | 'closer' | 'noHand' | 'pinch' | 'openMouth' | 'handAway' | 'ok';
};

export const STEPS: Step[] = ['face', 'show', 'toMouth', 'swallow'];
const NEED: Record<Exclude<Step, 'done'>, number> = { face: 500, show: 700, toMouth: 350, swallow: 1600 };
const FACE_LOST_RESET = 2000;   // the face must not leave the frame for longer than this
const MOUTH_MEMORY = 1200;      // how long the last seen mouth position is trusted when the hand hides it
const FLICKER = 400;            // detector drop-outs shorter than this keep the step's progress

export const initialCheck = (): CheckState => ({ step: 'face', since: -1, miss: -1, lastFace: -1, mouthOpenAt: -1e9, progress: 0, hint: 'noFace', mouth: null, faceW: 0, mouthAt: -1e9 });

const d = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
const mid = (a: Pt, b: Pt): Pt => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

export function measure(f: Frame) {
  const out = { faceOk: false, faceW: 0, mouth: null as Pt | null, mouthOpen: false, pinch: false, fingers: null as Pt | null, nearMouth: false, handNear: false };
  if (f.face && f.face.length > 454) {
    const faceW = d(f.face[234], f.face[454]);
    out.faceW = faceW;
    out.faceOk = faceW > Math.min(f.width, f.height) * 0.12;
    out.mouth = mid(f.face[13], f.face[14]);
    const lipGap = d(f.face[13], f.face[14]) / Math.max(faceW, 1);
    out.mouthOpen = (f.jawOpen ?? 0) > 0.22 || lipGap > 0.07;
  }
  if (f.hand && f.hand.length >= 21) {
    const palm = d(f.hand[0], f.hand[9]);
    out.pinch = palm > 1 && d(f.hand[4], f.hand[8]) < palm * 0.45;
    out.fingers = mid(f.hand[4], f.hand[8]);
    if (out.mouth && out.faceW) {
      const md = d(out.fingers, out.mouth);
      out.nearMouth = md < out.faceW * 0.5;
      out.handNear = md < out.faceW * 1.1;
    }
  }
  return out;
}

export function advance(s: CheckState, f: Frame): CheckState {
  if (s.step === 'done') return s;
  const m = measure(f);
  const n: CheckState = { ...s };
  if (m.faceOk && m.mouth) { n.mouth = m.mouth; n.faceW = m.faceW; n.mouthAt = f.t; }
  // The face model loses the face when the hand covers the mouth: measure against where the mouth just was.
  if (!m.mouth && m.fingers && n.mouth && f.t - n.mouthAt < MOUTH_MEMORY) {
    const md = d(m.fingers, n.mouth);
    m.nearMouth = md < n.faceW * 0.5;
    m.handNear = md < n.faceW * 1.1;
  }
  const faceRecent = m.faceOk || f.t - n.mouthAt < MOUTH_MEMORY;
  if (m.faceOk) n.lastFace = f.t;
  if (m.mouthOpen) n.mouthOpenAt = f.t;

  // Walking away (or swapping in a photo of someone else) restarts the check.
  if (s.step !== 'face' && !m.faceOk && s.lastFace >= 0 && f.t - s.lastFace > FACE_LOST_RESET) {
    return { ...initialCheck(), lastFace: s.lastFace };
  }

  let holds = false;
  switch (s.step) {
    case 'face':
      holds = m.faceOk;
      n.hint = m.faceOk ? 'ok' : f.face ? 'closer' : 'noFace';
      break;
    case 'show':
      holds = m.faceOk && m.pinch && !m.nearMouth;
      n.hint = !f.hand ? 'noHand' : !m.pinch ? 'pinch' : m.nearMouth ? 'handAway' : 'ok';
      break;
    case 'toMouth': {
      const openedRecently = f.t - n.mouthOpenAt < 2000;
      holds = faceRecent && !!f.hand && m.nearMouth && openedRecently;
      n.hint = !f.hand ? 'noHand' : !m.nearMouth ? 'ok' : !openedRecently ? 'openMouth' : 'ok';
      break;
    }
    case 'swallow':
      holds = m.faceOk && !m.handNear && !m.mouthOpen;
      n.hint = !m.faceOk ? 'noFace' : m.handNear ? 'handAway' : 'ok';
      break;
  }

  if (holds) {
    n.miss = -1;
    if (n.since < 0) n.since = f.t;
    const need = NEED[s.step as Exclude<Step, 'done'>];
    n.progress = Math.min(1, (f.t - n.since) / need);
    if (f.t - n.since >= need) {
      const next = STEPS[STEPS.indexOf(s.step) + 1] || 'done';
      return { ...n, step: next as Step, since: -1, miss: -1, progress: 0, hint: 'ok' };
    }
  } else {
    // A short flicker of the detector keeps the progress; a real break resets it.
    if (n.since >= 0) {
      if (n.miss < 0) n.miss = f.t;
      if (f.t - n.miss > FLICKER) { n.since = -1; n.miss = -1; n.progress = 0; }
    }
  }
  return n;
}
