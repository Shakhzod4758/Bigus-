/**
 * "Dori qoldig'i": how many pills are left of each active course and for how many days
 * they last. When a medicine runs out before the course ends, the patient is warned and
 * "Qayerdan olaman?" opens the pharmacy map already searching for it.
 */
import React from 'react';
import { PackageOpen, MapPin, CheckCircle2, AlertTriangle } from 'lucide-react';
import { pillsPerDay, dayIndexFor } from '../lib/adherence';
import { cn } from '../lib/utils';

type T = (k: any) => string;

// onFind is optional: a relative's view (Yaqinlar nazorati) shows the supply without the pharmacy button.
export default function RefillCard({ meds, t, onFind, now }: { meds: any[]; t: T; onFind?: (name: string) => void; now?: Date }) {
  const rows = meds
    .filter(m => m.status === 'active')
    .map(m => {
      const idx = dayIndexFor(m, now), ppd = pillsPerDay(m);
      if (idx >= m.durationDays) return null;                       // course finished
      const courseDaysLeft = m.durationDays - Math.max(0, idx);
      const daysLeft = Math.floor((m.remainingPills ?? 0) / Math.max(1, ppd));
      const enough = daysLeft >= courseDaysLeft;
      return { m, daysLeft, enough, share: Math.min(1, (m.remainingPills ?? 0) / Math.max(1, m.totalPills || 1)) };
    })
    .filter(Boolean)
    .sort((a: any, b: any) => Number(a.enough) - Number(b.enough) || a.daysLeft - b.daysLeft) as any[];
  if (!rows.length) return null;

  return (
    <div className="glass-panel rounded-[32px] md:rounded-[40px] p-6 md:p-7 border-white/60 dark:border-white/10 relative overflow-hidden">
      <div className="absolute -right-10 -top-10 w-40 h-40 bg-cyan-400 rounded-full blur-[60px] opacity-10 pointer-events-none" />
      <div className="flex items-center gap-3 mb-5 relative">
        <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-cyan-400/20 to-blue-500/20 border border-cyan-400/30 flex items-center justify-center">
          <PackageOpen className="w-5 h-5 text-cyan-600 dark:text-cyan-400" />
        </div>
        <div>
          <h4 className="font-extrabold text-[18px] text-zinc-900 dark:text-white leading-tight">{t('refillTitle')}</h4>
          <p className="text-[12px] text-zinc-500 dark:text-zinc-400 font-medium">{t('refillSubtitle')}</p>
        </div>
      </div>
      <div className="space-y-3 relative">
        {rows.map(({ m, daysLeft, enough, share }) => {
          const low = !enough && daysLeft <= 3, mid = !enough && !low;
          return (
            <div key={m.id} className="rounded-2xl bg-white/60 dark:bg-white/5 border border-black/5 dark:border-white/10 p-3.5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-bold text-zinc-900 dark:text-white truncate">{m.customName}{m.dosage ? <span className="text-zinc-500 font-semibold"> · {m.dosage}</span> : null}</p>
                  <p className="text-[12px] text-zinc-500 dark:text-zinc-400 font-medium">{t('refillPills').replace('{n}', String(m.remainingPills ?? 0))} · {t('refillDays').replace('{n}', String(daysLeft))}</p>
                </div>
                {enough
                  ? <span className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-black uppercase"><CheckCircle2 className="w-3 h-3" />{t('refillEnough')}</span>
                  : <span className={cn('shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-black uppercase', low ? 'bg-red-500/15 text-red-600 dark:text-red-300' : 'bg-amber-500/15 text-amber-700 dark:text-amber-300')}><AlertTriangle className="w-3 h-3" />{t('refillLow')}</span>}
              </div>
              <div className="mt-2.5 h-1.5 rounded-full bg-black/5 dark:bg-white/10 overflow-hidden">
                <div className={cn('h-full rounded-full', enough ? 'bg-emerald-400' : low ? 'bg-red-400' : 'bg-amber-400')} style={{ width: `${Math.max(4, share * 100)}%` }} />
              </div>
              {onFind && <button onClick={() => onFind(m.customName)}
                className={cn('mt-3 w-full rounded-xl font-bold flex items-center justify-center gap-1.5 transition-colors',
                  low ? 'py-2.5 text-[13px] bg-red-500 hover:bg-red-600 text-white'
                    : mid ? 'py-2.5 text-[13px] bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-700 dark:text-cyan-300'
                    : 'py-1.5 text-[12px] text-cyan-700 dark:text-cyan-300 hover:bg-cyan-500/10')}>
                <MapPin className="w-4 h-4" /> {t('refillFind')}
              </button>}
            </div>
          );
        })}
      </div>
    </div>
  );
}
