/**
 * Patient side of "Eslatish": when a relative nudges, a card appears on the patient's screen —
 * "Qizingiz Dilnoza eslatyapti: Amlodipin ichish vaqti". Being on screen (app visible) marks it
 * seen, so the relative's page turns "Yuborildi" into "Ko'rildi ✓".
 * Polls every 2 seconds while the app is open, visible and a relative is connected (so the nudge
 * shows in under 3 seconds — fast enough in front of the jury), every 15 seconds otherwise — and at once on the fast rhythm when the
 * patient hands out a code (FamilyModal fires CARE_CHANGED).
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { BellRing } from 'lucide-react';
import { api, poll } from '../../lib/api';
import { useLanguage } from '../../contexts/LanguageContext';

export const NUDGE_POLL_FAST_MS = 2_000;  // a relative is connected
export const NUDGE_POLL_SLOW_MS = 15_000; // nobody follows this patient (yet)
// FamilyModal fires this when the patient hands out a code or the list of relatives changes.
// Without it an app opened BEFORE the relative connected stayed on the slow rhythm, and the first
// nudge took up to 30 s to appear (measured: never within 15 s).
export const CARE_CHANGED = 'bigus:care-changed';

type Nudge = { id: string; medName: string; time: string; createdAt: number; fromName: string; relation: string };

export default function NudgeBanner({ onTake }: { onTake?: () => void }) {
  const { t } = useLanguage();
  const tt = t as (k: string) => string;
  const [queue, setQueue] = useState<Nudge[]>([]);
  const marked = useRef(new Set<string>());

  const [watched, setWatched] = useState(false);
  const inFlight = useRef(false);
  const load = useCallback(async () => {
    if (inFlight.current) return; // a slow answer must not pile up requests
    inFlight.current = true;
    try {
      const r = await api<{ nudges: Nudge[]; watched?: boolean }>('/api/me/nudges');
      setWatched(!!r.watched);
      setQueue(prev => {
        const shown = new Set(prev.map(n => n.id));
        return [...prev, ...r.nudges.filter(n => !shown.has(n.id))];
      });
    } catch { /* offline or signed out — try again on the next tick */ }
    finally { inFlight.current = false; }
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => poll(load, watched ? NUDGE_POLL_FAST_MS : NUDGE_POLL_SLOW_MS), [load, watched]);
  useEffect(() => {
    const onCare = () => { setWatched(true); load(); };   // someone may connect any moment: go fast now
    window.addEventListener(CARE_CHANGED, onCare);
    return () => window.removeEventListener(CARE_CHANGED, onCare);
  }, [load]);

  const current = queue[0];
  // On screen and the app is visible -> the relative sees "Ko'rildi ✓".
  useEffect(() => {
    if (!current || marked.current.has(current.id)) return;
    const mark = () => {
      if (document.visibilityState !== 'visible' || marked.current.has(current.id)) return;
      marked.current.add(current.id);
      api(`/api/me/nudges/${current.id}/seen`, { body: {} }).catch(() => marked.current.delete(current.id));
    };
    mark();
    document.addEventListener('visibilitychange', mark);
    return () => document.removeEventListener('visibilitychange', mark);
  }, [current]);

  const close = (take: boolean) => {
    setQueue(q => q.slice(1));
    if (take) onTake?.();
  };

  return (
    <AnimatePresence>
      {current && (
        <motion.div key={current.id} initial={{ y: -40, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: -40, opacity: 0 }}
          role="alertdialog" aria-labelledby="nudge-text" data-testid="nudge-banner"
          className="fixed top-3 left-1/2 -translate-x-1/2 z-[95] w-[calc(100%-24px)] max-w-md rounded-[26px] bg-white dark:bg-[#161a24] border-2 border-violet-400/60 shadow-[0_20px_60px_rgba(124,58,237,0.35)] p-4">
          <div className="flex gap-3">
            <div className="w-12 h-12 shrink-0 rounded-2xl bg-gradient-to-br from-violet-600 to-fuchsia-500 flex items-center justify-center text-white">
              <BellRing className="w-6 h-6" />
            </div>
            <div className="min-w-0">
              <p id="nudge-text" className="font-black text-[16px] leading-snug text-zinc-900 dark:text-white">
                {tt('careNudgeFrom').replace('{rel}', tt('careRelYour_' + current.relation)).replace('{name}', current.fromName).replace('{med}', current.medName)}
              </p>
              {current.time && <p className="text-[13px] font-bold text-violet-700 dark:text-violet-300 mt-0.5">🕒 {current.time}</p>}
            </div>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <button onClick={() => close(false)} className="h-11 rounded-2xl bg-zinc-100 dark:bg-white/10 font-bold text-zinc-800 dark:text-white">{tt('careNudgeOk')}</button>
            <button onClick={() => close(true)} className="h-11 rounded-2xl bg-violet-600 hover:bg-violet-700 text-white font-black">{tt('careNudgeTake')}</button>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
