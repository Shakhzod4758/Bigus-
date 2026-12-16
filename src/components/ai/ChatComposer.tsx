/**
 * BIGUS AI input row, shared by the AI tab (phone) and the side panel (desktop):
 *   [ text field ] [ 🎤 ] [ ➤ ]
 * Typing works exactly as before. Empty field -> the microphone is the big button; once the
 * patient types, ➤ takes over and the mic gets small. Mic states: ready -> recording (pulse,
 * timer, "Bekor qilish") -> recognising (spinner) -> thinking -> speaking (wave, ⏹).
 */
import React, { useEffect, useState } from 'react';
import { Mic, Square, ChevronRight, X } from 'lucide-react';
import { micHelpKey } from '../../lib/voice';
import { cn } from '../../lib/utils';
import type { VoiceChat } from './useVoiceChat';

const HINT_KEY = 'bigus_voice_hint_seen';
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

export default function ChatComposer({ value, onChange, onSend, busy, voice, t, compact = false }: {
  value: string; onChange: (v: string) => void; onSend: () => void; busy: boolean;
  voice: VoiceChat; t: (k: string) => string; compact?: boolean;
}) {
  const typing = value.trim().length > 0;
  const [hint, setHint] = useState(false);
  useEffect(() => {
    if (!voice.enabled) return;
    try { if (!localStorage.getItem(HINT_KEY)) setHint(true); } catch { /* private mode */ }
  }, [voice.enabled]);
  const closeHint = () => { setHint(false); try { localStorage.setItem(HINT_KEY, '1'); } catch { /* */ } };
  useEffect(() => { if (hint && (voice.phase !== 'idle' || busy)) closeHint(); }, [voice.phase, busy]);   // used once -> learned

  const p = voice.phase;
  const recording = p === 'recording';
  const working = p === 'recognizing' || p === 'thinking';

  return (
    <div className="max-w-4xl mx-auto" data-testid="ai-composer" data-phase={p}>
      <style>{`@keyframes bigusWave{0%,100%{transform:scaleY(.35)}50%{transform:scaleY(1)}}@keyframes bigusRing{0%{transform:scale(1);opacity:.55}100%{transform:scale(1.9);opacity:0}}`}</style>

      {hint && voice.enabled && p === 'idle' && (
        <div className="mb-2 flex items-center gap-2 px-3 py-2 rounded-2xl bg-cyan-500/10 text-cyan-800 dark:text-cyan-200 text-[13px] font-bold" data-testid="ai-voice-hint">
          <span className="flex-1">{t('aiVoiceHint')}</span>
          <button onClick={closeHint} aria-label="OK" className="-my-2 -mr-2 shrink-0 w-11 h-11 rounded-full flex items-center justify-center hover:bg-cyan-500/10"><X className="w-5 h-5" /></button>
        </div>
      )}
      {voice.error && (
        <div role="alert" className="mb-2 flex items-start gap-1 pl-3 pr-1 py-2 rounded-2xl bg-amber-500/15 text-amber-900 dark:text-amber-100 text-[14px] font-bold" data-testid="ai-voice-error">
          <div className="flex-1 min-w-0 pt-0.5">
            <p>{t(voice.error)}</p>
            {voice.error === 'aiMicDenied' && <p className="mt-1 font-semibold leading-snug" data-testid="ai-mic-help" data-help={micHelpKey()}>{t(micHelpKey())}</p>}
          </div>
          <button onClick={voice.clearError} aria-label="OK" className="-my-1 shrink-0 w-11 h-11 rounded-full flex items-center justify-center hover:bg-amber-500/15"><X className="w-5 h-5" /></button>
        </div>
      )}

      {recording ? (
        // ---- recording: pulse + timer + cancel + send
        <div className="flex items-center gap-2 rounded-full bg-white dark:bg-white/5 border-2 border-red-400/60 pl-4 pr-1.5 py-1.5" data-testid="ai-recording">
          <span className="relative flex w-3 h-3 shrink-0"><span className="absolute inset-0 rounded-full bg-red-500 animate-ping" /><span className="relative w-3 h-3 rounded-full bg-red-500" /></span>
          <span className="min-w-0 flex flex-col leading-tight">
            <span className="font-black text-[15px] text-zinc-900 dark:text-white truncate">{t('aiMicRecording')}</span>
            <span className="font-mono font-bold text-[13px] text-red-600 tabular-nums whitespace-nowrap">{mmss(voice.seconds)} <span className="text-zinc-400">/ 0:30</span></span>
          </span>
          <button onClick={voice.cancel} className="ml-auto shrink-0 h-11 px-3 rounded-full text-[13px] font-bold text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/10 whitespace-nowrap" data-testid="ai-mic-cancel">{t('aiMicCancel')}</button>
          <button onClick={voice.toggleMic} aria-label={t('aiMicStop')} data-testid="ai-mic-stop"
            className="relative w-14 h-14 shrink-0 rounded-full bg-red-500 text-white flex items-center justify-center shadow-lg shadow-red-500/40">
            <span className="absolute inset-0 rounded-full bg-red-500" style={{ animation: 'bigusRing 1.4s ease-out infinite' }} />
            <ChevronRight className="relative w-7 h-7" strokeWidth={3} />
          </button>
        </div>
      ) : (
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && onSend()}
            placeholder={t('askBigus')}
            disabled={working}
            data-testid="ai-input"
            className={cn('min-w-0 flex-1 bg-white dark:bg-white/5 border border-black/5 dark:border-white/10 rounded-full px-5 text-[16px] font-medium focus:outline-none text-zinc-900 dark:text-white placeholder-slate-500/60 dark:placeholder-blue-100/40 focus:ring-4 focus:ring-cyan-500/20 focus:border-cyan-500/50 transition-all disabled:opacity-60',
              compact ? 'py-3.5' : 'py-3.5 md:py-4')}
          />
          {voice.enabled && (
            <button onClick={voice.toggleMic} disabled={working || busy} aria-label={t('aiMicStart')} title={t('aiMicStart')} data-testid="ai-mic"
              className={cn('shrink-0 rounded-full flex items-center justify-center transition-all duration-300 disabled:opacity-50',
                typing ? 'w-11 h-11 bg-zinc-100 dark:bg-white/10 text-zinc-600 dark:text-zinc-200'
                  : 'w-14 h-14 bg-gradient-to-br from-violet-600 to-fuchsia-500 text-white shadow-lg shadow-violet-500/35 hover:scale-105 active:scale-95')}>
              <Mic className={typing ? 'w-5 h-5' : 'w-7 h-7'} strokeWidth={2.4} />
            </button>
          )}
          {(typing || !voice.enabled) && (
            <button onClick={onSend} disabled={busy || working} aria-label="Send" data-testid="ai-send"
              className="shrink-0 w-14 h-14 rounded-full bg-gradient-to-br from-blue-500 to-cyan-400 text-white flex items-center justify-center shadow-[0_4px_12px_rgba(56,189,248,0.3)] hover:scale-105 active:scale-95 transition-all disabled:opacity-50">
              <ChevronRight className="w-6 h-6" strokeWidth={2.6} />
            </button>
          )}
        </div>
      )}

      {/* ---- what the voice is doing now ---- */}
      {(working || p === 'speaking') && (
        <div className="mt-2 flex items-center justify-center gap-2 text-[13px] font-black text-violet-700 dark:text-violet-300" data-testid="ai-voice-status">
          {working ? <span className="w-4 h-4 border-2 border-violet-500/30 border-t-violet-600 rounded-full animate-spin" />
            : <span className="flex items-end gap-[3px] h-5" aria-hidden>{[0, 1, 2, 3, 4].map(i => <span key={i} className="w-[4px] h-5 rounded-full bg-violet-500 origin-bottom" style={{ animation: `bigusWave .9s ease-in-out ${i * 0.12}s infinite` }} />)}</span>}
          <span>{t(p === 'recognizing' ? 'aiMicRecognizing' : p === 'thinking' ? 'aiMicThinking' : 'aiMicSpeaking')}</span>
          {p === 'speaking' && (
            <button onClick={voice.stop} className="ml-1 h-11 px-4 rounded-full bg-violet-600 text-white flex items-center gap-1.5" data-testid="ai-voice-stop"><Square className="w-3.5 h-3.5" fill="currentColor" />{t('aiStopSpeaking')}</button>
          )}
        </div>
      )}
    </div>
  );
}
