// The voice side of BIGUS AI chat, one instance for the page (both chat panels share it):
//   idle -> recording (timer, cancel) -> recognizing -> thinking -> speaking (stop) -> idle
// A SPOKEN question's answer is read aloud automatically; a typed one is not (🔊 replays any answer).
import { useCallback, useEffect, useRef, useState } from 'react';
import { startRecording, transcribeAudio, speakText, stopSpeaking, unlockAudio, canRecord, MAX_RECORD_MS, type Recording } from '../../lib/voice';

export type VoicePhase = 'idle' | 'recording' | 'recognizing' | 'thinking' | 'speaking';

export function useVoiceChat({ enabled, language, onSpokenText }: {
  enabled: boolean;
  language: string;
  // sends the recognised text as a spoken question; resolves with the answer to read aloud (or null)
  // and, when the server prepared it, the streaming audio URL for it
  onSpokenText: (text: string) => Promise<{ text: string; speakUrl?: string } | null>;
}) {
  const [phase, setPhase] = useState<VoicePhase>('idle');
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState<string | null>(null);        // an i18n key
  const [speakingKey, setSpeakingKey] = useState<string | null>(null);
  const rec = useRef<Recording | null>(null);
  const tick = useRef<ReturnType<typeof setInterval> | null>(null);
  const finishing = useRef(false);

  // Most notices go away by themselves; "no microphone access" stays (it has instructions) until closed.
  const showError = useCallback((key: string) => {
    setError(key);
    if (key !== 'aiMicDenied') setTimeout(() => setError(e => (e === key ? null : e)), 6000);
  }, []);
  const clearError = useCallback(() => setError(null), []);
  const stopTick = () => { if (tick.current) clearInterval(tick.current); tick.current = null; };

  const speak = useCallback(async (text: string, key: string, fromTap = false, streamUrl?: string) => {
    if (fromTap) unlockAudio();
    setSpeakingKey(key);
    setPhase('speaking');
    const r = await speakText(text, language, undefined, streamUrl);
    setSpeakingKey(k => (k === key ? null : k));
    setPhase(p => (p === 'speaking' ? 'idle' : p));
    if (r === 'limit') showError('aiVoiceLimit');
    else if (r !== 'played') showError('aiVoiceOff');
  }, [language, showError]);

  const finish = useCallback(async () => {
    if (!rec.current || finishing.current) return;
    finishing.current = true;
    stopTick();
    const r = rec.current; rec.current = null;
    try {
      setPhase('recognizing');
      const blob = await r.stop();
      const tr = await transcribeAudio(blob, language);
      if (!('text' in tr)) {
        setPhase('idle');
        showError(tr.reason === 'empty' ? 'aiNotHeard' : tr.reason === 'limit' ? 'aiVoiceLimit' : 'aiVoiceOff');
        return;
      }
      setPhase('thinking');
      const reply = await onSpokenText(tr.text);
      if (!reply) { setPhase('idle'); return; }
      await speak(reply.text, 'last', false, reply.speakUrl);
    } finally { finishing.current = false; }
  }, [language, onSpokenText, showError, speak]);

  // 🎤 tap: start, or stop-and-send while recording. Must run inside the tap (iOS audio unlock).
  const toggleMic = useCallback(async () => {
    if (phase === 'recording') { finish(); return; }
    if (phase === 'speaking') { stopSpeaking(); setPhase('idle'); setSpeakingKey(null); }
    if (phase === 'recognizing' || phase === 'thinking') return;
    setError(null);
    unlockAudio();
    if (window.isSecureContext === false) { showError('aiMicHttps'); return; }
    if (!canRecord()) { showError('aiMicUnsupported'); return; }
    try {
      rec.current = await startRecording(() => finish());
    } catch (e: any) {
      showError(e?.message === 'denied' ? 'aiMicDenied' : e?.message === 'insecure' ? 'aiMicHttps' : 'aiMicUnsupported');
      return;
    }
    setSeconds(0);
    setPhase('recording');
    const t0 = Date.now();
    tick.current = setInterval(() => setSeconds(Math.min(MAX_RECORD_MS / 1000, Math.floor((Date.now() - t0) / 1000))), 250);
  }, [phase, finish, showError]);

  const cancel = useCallback(() => {
    stopTick();
    rec.current?.cancel(); rec.current = null;
    setPhase('idle');
  }, []);

  const stop = useCallback(() => { stopSpeaking(); setSpeakingKey(null); setPhase(p => (p === 'speaking' ? 'idle' : p)); }, []);

  useEffect(() => () => { stopTick(); rec.current?.cancel(); stopSpeaking(); }, []);

  return { enabled, phase, seconds, error, clearError, speakingKey, toggleMic, cancel, speak, stop };
}
export type VoiceChat = ReturnType<typeof useVoiceChat>;
