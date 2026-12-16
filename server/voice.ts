// Voice for BIGUS AI — ElevenLabs, called ONLY from the server (the key never reaches the browser).
//   Speech to Text: POST {base}/v1/speech-to-text  (multipart: model_id, file, language_code) -> { text, language_code, ... }
//   Text to Speech: POST {base}/v1/text-to-speech/{voice_id}?output_format=…  (json: text, model_id, language_code) -> audio/mpeg
//   Streaming TTS:  POST {base}/v1/text-to-speech/{voice_id}/stream?output_format=…  (same body) -> audio stream
// Models (ElevenLabs docs, "Models"): TTS eleven_v4_turbo — supports Uzbek (uz), ~100 ms; eleven_flash_v2_5 and
// eleven_multilingual_v2 do NOT support Uzbek. STT scribe_v2 (scribe_v1 is deprecated). Both can be changed in .env.
// Audio is never written to disk. Any ElevenLabs failure (no credit, network, 15 s timeout) returns
// { ok: false } — the chat keeps working as text; the reason goes to the server log.
const KEY = process.env.ELEVENLABS_API_KEY || '';
const VOICE_ID = process.env.ELEVENLABS_VOICE_ID || '';
export const voiceConfigured = Boolean(KEY && VOICE_ID);
const BASE = (process.env.ELEVENLABS_BASE_URL || 'https://api.elevenlabs.io').replace(/\/+$/, '');
export const TTS_MODEL = process.env.ELEVENLABS_TTS_MODEL || 'eleven_v4_turbo';
export const STT_MODEL = process.env.ELEVENLABS_STT_MODEL || 'scribe_v2';
const TTS_FORMAT = process.env.ELEVENLABS_TTS_FORMAT || 'mp3_44100_64';
const TIMEOUT_MS = 15_000;

// app language -> ISO-639-1 for ElevenLabs (Cyrillic Uzbek is still Uzbek speech)
const LANG: Record<string, string> = { uz: 'uz', 'uz-cyrl': 'uz', ru: 'ru', en: 'en' };

export type VoiceFail = { ok: false; reason: 'voice-off' | 'error' | 'empty' };

// Last outcome, for logs / Settings (like aiStatus).
export const voiceStatus: { lastOkAt: number; lastError: null | { at: number; where: string; message: string } } = { lastOkAt: 0, lastError: null };
function fail(where: string, message: string): VoiceFail {
  voiceStatus.lastError = { at: Date.now(), where, message: message.slice(0, 300) };
  console.error(`[voice] ${where}: ${message.slice(0, 300)}`);
  return { ok: false, reason: 'error' };
}
async function errorText(r: Response) {
  const body = await r.text().catch(() => '');
  const hint = r.status === 401 ? " (kalit noto'g'ri yoki bekor qilingan)" : r.status === 402 || /quota|credit/i.test(body) ? ' (kredit tugagan)' : r.status === 429 ? ' (limit)' : '';
  return `HTTP ${r.status}${hint}: ${body.slice(0, 200)}`;
}

const EXT: Record<string, string> = { 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/aac': 'aac' };

export async function transcribe(audio: Buffer, mime: string, language: string): Promise<{ ok: true; text: string; ms: number } | VoiceFail> {
  if (!voiceConfigured) return { ok: false, reason: 'voice-off' };
  if (!audio?.length || audio.length < 800) return { ok: false, reason: 'empty' };
  const t0 = Date.now();
  const type = (mime || 'audio/webm').split(';')[0].trim().toLowerCase();
  const form = new FormData();
  form.append('model_id', STT_MODEL);
  form.append('language_code', LANG[language] || 'uz');
  form.append('tag_audio_events', 'false');
  form.append('file', new Blob([new Uint8Array(audio)], { type }), `speech.${EXT[type] || 'webm'}`);
  try {
    const r = await fetch(`${BASE}/v1/speech-to-text`, { method: 'POST', headers: { 'xi-api-key': KEY }, body: form, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!r.ok) return fail('stt', await errorText(r));
    const j: any = await r.json();
    const text = String(j?.text || '').replace(/\s+/g, ' ').trim();
    voiceStatus.lastOkAt = Date.now();
    return text ? { ok: true, text: text.slice(0, 1000), ms: Date.now() - t0 } : { ok: false, reason: 'empty' };
  } catch (e: any) {
    return fail('stt', e?.name === 'TimeoutError' ? `timeout ${TIMEOUT_MS} ms` : String(e?.message || e));
  }
}

// What is read aloud: no emoji, markdown or list marks (they'd be spoken as symbols or skipped badly).
export function speakableText(text: string): string {
  return String(text || '')
    .replace(/\p{Extended_Pictographic}|️|‍/gu, '')
    .replace(/[*#_`>|]/g, '')
    .replace(/^\s*[-•]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 900);
}

function ttsCall(clean: string, language: string, stream: boolean, signal: AbortSignal) {
  const url = `${BASE}/v1/text-to-speech/${encodeURIComponent(VOICE_ID)}${stream ? '/stream' : ''}?output_format=${encodeURIComponent(TTS_FORMAT)}`;
  const call = (withLang: boolean) => fetch(url, {
    method: 'POST',
    headers: { 'xi-api-key': KEY, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
    body: JSON.stringify({ text: clean, model_id: TTS_MODEL, ...(withLang ? { language_code: LANG[language] || 'uz' } : {}) }),
    signal,
  });
  return (async () => {
    let r = await call(true);
    // some models don't take language_code (docs: not for multilingual_v2) — try once without it
    if ((r.status === 400 || r.status === 422) && /language/i.test(await r.clone().text().catch(() => ''))) r = await call(false);
    return r;
  })();
}

export async function speak(text: string, language: string): Promise<{ ok: true; audio: Buffer; ms: number } | VoiceFail> {
  if (!voiceConfigured) return { ok: false, reason: 'voice-off' };
  const clean = speakableText(text);
  if (!clean) return { ok: false, reason: 'empty' };
  const t0 = Date.now();
  try {
    const r = await ttsCall(clean, language, false, AbortSignal.timeout(TIMEOUT_MS));
    if (!r.ok) return fail('tts', await errorText(r));
    const audio = Buffer.from(await r.arrayBuffer());
    if (!audio.length) return fail('tts', 'empty audio');
    voiceStatus.lastOkAt = Date.now();
    return { ok: true, audio, ms: Date.now() - t0 };
  } catch (e: any) {
    return fail('tts', e?.name === 'TimeoutError' ? `timeout ${TIMEOUT_MS} ms` : String(e?.message || e));
  }
}

// Streaming version: the first audio bytes arrive while the rest is still being generated, so the
// patient hears the answer sooner. Calls onChunk for every piece; resolves when the audio is complete.
// `abort` stops it (the patient pressed ⏹ / left). The 15 s limit is for the FIRST byte only.
export async function speakStream(text: string, language: string, onChunk: (b: Buffer) => void, abort: AbortSignal):
  Promise<{ ok: true; firstByteMs: number; ms: number } | VoiceFail> {
  if (!voiceConfigured) return { ok: false, reason: 'voice-off' };
  const clean = speakableText(text);
  if (!clean) return { ok: false, reason: 'empty' };
  const t0 = Date.now();
  const ctl = new AbortController();
  const onAbort = () => ctl.abort();
  abort.addEventListener('abort', onAbort);
  let firstTimer: NodeJS.Timeout | null = setTimeout(() => ctl.abort(new Error(`timeout ${TIMEOUT_MS} ms`)), TIMEOUT_MS);
  const total = setTimeout(() => ctl.abort(new Error('timeout 60 s')), 60_000);
  let firstByteMs = 0;
  try {
    const r = await ttsCall(clean, language, true, ctl.signal);
    if (!r.ok || !r.body) return fail('tts-stream', await errorText(r));
    let bytes = 0;
    for await (const piece of r.body as any as AsyncIterable<Uint8Array>) {
      if (!piece.length) continue;
      if (!bytes) { firstByteMs = Date.now() - t0; if (firstTimer) { clearTimeout(firstTimer); firstTimer = null; } }
      bytes += piece.length;
      onChunk(Buffer.from(piece));
    }
    if (!bytes) return fail('tts-stream', 'empty audio');
    voiceStatus.lastOkAt = Date.now();
    return { ok: true, firstByteMs, ms: Date.now() - t0 };
  } catch (e: any) {
    if (abort.aborted) return { ok: false, reason: 'error' };   // the listener left — not an ElevenLabs problem
    return fail('tts-stream', String(ctl.signal.reason?.message || e?.message || e));
  } finally {
    if (firstTimer) clearTimeout(firstTimer);
    clearTimeout(total);
    abort.removeEventListener('abort', onAbort);
  }
}
