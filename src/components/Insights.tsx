/**
 * "Tahlillar": what the patient's own dose history says.
 *  - key numbers (overall / this week / streak + best streak / camera-confirmed share)
 *  - a daily chart for the last 30 days (full / partial / missed)
 *  - punctuality: how early or late each dose was taken compared with its scheduled time
 *  - weekday pattern: on which weekday doses are missed most
 *  - per-medicine breakdown, and personal tips worked out from all of the above.
 * Everything is computed from BIGUS data in the browser; nothing is invented.
 */
import React, { useMemo } from 'react';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, Cell } from 'recharts';
import { Activity, Flame, ScanFace, CalendarDays, Clock, Lightbulb, Pill, ShieldCheck, TrendingUp, Trophy } from 'lucide-react';
import { pillsPerDay, dayIndexFor, takenOn, computeAdherence, computeAdherenceInRange, computeStreak, courseDate } from '../lib/adherence';
import { cn } from '../lib/utils';

type T = (k: any) => string;
const DAY = 86400000;
const startOfDay = (d: Date) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const toMin = (hhmm: string) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };
const WD_KEYS = ['wdSun', 'wdMon', 'wdTue', 'wdWed', 'wdThu', 'wdFri', 'wdSat'];
const rateTone = (r: number | null) => r === null ? 'text-zinc-400' : r >= 80 ? 'text-emerald-600 dark:text-emerald-400' : r >= 60 ? 'text-amber-600 dark:text-amber-400' : 'text-red-600 dark:text-red-400';

export default function Insights({ meds, t, isDark, onOpenReport, onEnableReminders }: { meds: any[]; t: T; isDark: boolean; onOpenReport: () => void; onEnableReminders?: () => void }) {
  const a = useMemo(() => analyse(meds), [meds]);
  const hasData = a.overall !== null;

  return (
    <div className="space-y-6 md:space-y-8">
      {/* ---- header + key numbers ---- */}
      <section className="glass-panel rounded-[32px] md:rounded-[40px] p-5 md:p-8 xl:p-10 border-white/60 dark:border-white/10">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-6">
          <div>
            <h2 className="text-[22px] md:text-[28px] font-black text-zinc-900 dark:text-white">{t('longTermReport')}</h2>
            <p className="text-zinc-500 dark:text-blue-100/70 text-[13px] md:text-[15px] font-medium mt-1">{t('insSubtitle')}</p>
          </div>
          <button onClick={onOpenReport} className="self-start px-5 py-2.5 rounded-full bg-gradient-to-r from-blue-600 to-cyan-500 text-white font-bold text-sm flex items-center gap-2 shadow-lg shadow-cyan-500/25">
            <ShieldCheck className="w-4 h-4" /> {t('docReportOpen')}
          </button>
        </div>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 md:gap-4">
          <Kpi icon={<Activity className="w-5 h-5" />} tone="cyan" label={t('insOverall')} value={a.overall === null ? '—' : `${a.overall}%`} valueClass={rateTone(a.overall)} />
          <Kpi icon={<CalendarDays className="w-5 h-5" />} tone="blue" label={t('insThisWeek')} value={a.week === null ? '—' : `${a.week}%`} valueClass={rateTone(a.week)}
            sub={a.week !== null && a.prevWeek !== null ? `${a.week - a.prevWeek >= 0 ? '▲' : '▼'} ${Math.abs(a.week - a.prevWeek)}% ${t('insVsLastWeek')}` : undefined}
            subClass={a.week !== null && a.prevWeek !== null && a.week >= a.prevWeek ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-500'} />
          <Kpi icon={<Flame className="w-5 h-5" />} tone="amber" label={t('insStreak')} value={`${a.streak}`} sub={t('insBestStreak').replace('{n}', String(a.bestStreak))} />
          <Kpi icon={<ScanFace className="w-5 h-5" />} tone="green" label={t('insCamera')} value={a.camera === null ? '—' : `${a.camera}%`} sub={a.camera === null ? t('insCameraNone') : t('insCameraSub')} />
        </div>
      </section>

      {/* ---- daily chart ---- */}
      <section className="glass-panel rounded-[32px] md:rounded-[40px] p-5 md:p-8 border-white/60 dark:border-white/10">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <h3 className="text-[18px] md:text-[20px] font-black text-zinc-900 dark:text-white flex items-center gap-2"><TrendingUp className="w-5 h-5 text-cyan-500" />{t('insDailyTitle')}</h3>
          <div className="flex gap-3 text-[11px] font-bold text-zinc-500">
            <span className="flex items-center gap-1"><i className="w-2.5 h-2.5 rounded-sm bg-emerald-400" />{t('reportLegendFull')}</span>
            <span className="flex items-center gap-1"><i className="w-2.5 h-2.5 rounded-sm bg-amber-400" />{t('reportLegendPart')}</span>
            <span className="flex items-center gap-1"><i className="w-2.5 h-2.5 rounded-sm bg-red-400" />{t('reportLegendMiss')}</span>
          </div>
        </div>
        <div className="relative h-[220px] md:h-[260px]">
          {!hasData && <Empty t={t} />}
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={a.daily} margin={{ top: 8, right: 4, left: -24, bottom: 0 }}>
              <XAxis dataKey="label" tickLine={false} axisLine={false} interval={4} tick={{ fill: isDark ? '#93c5fd' : '#64748b', fontSize: 11, fontWeight: 700 }} />
              <YAxis domain={[0, 100]} ticks={[0, 50, 100]} tickLine={false} axisLine={false} tick={{ fill: isDark ? '#93c5fd' : '#64748b', fontSize: 11, fontWeight: 700 }} />
              <Tooltip cursor={{ fill: isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.04)' }}
                formatter={(v: any, _n: any, p: any) => [p?.payload?.expected ? `${p.payload.taken}/${p.payload.expected} (${v}%)` : '—', t('insDoses')]}
                contentStyle={{ borderRadius: 14, border: 'none', background: isDark ? 'rgba(15,23,42,0.92)' : 'rgba(255,255,255,0.95)', color: isDark ? '#fff' : '#0f172a', boxShadow: '0 8px 24px rgba(0,0,0,0.15)' }} />
              <Bar dataKey="shown" radius={[6, 6, 2, 2]} maxBarSize={18}>
                {a.daily.map((d, i) => <Cell key={i} fill={d.expected === 0 ? (isDark ? '#334155' : '#e2e8f0') : d.rate === 100 ? '#34d399' : d.rate! > 0 ? '#fbbf24' : '#f87171'} />)}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 md:gap-8">
        {/* ---- punctuality ---- */}
        <section className="glass-panel rounded-[32px] p-5 md:p-7 border-white/60 dark:border-white/10">
          <h3 className="text-[18px] font-black text-zinc-900 dark:text-white flex items-center gap-2 mb-1"><Clock className="w-5 h-5 text-blue-500" />{t('insPunctTitle')}</h3>
          <p className="text-[13px] text-zinc-500 font-medium mb-4">{t('insPunctSub')}</p>
          {a.punct.total === 0 ? <p className="text-sm text-zinc-500 font-bold py-6 text-center">{t('insNoData')}</p> : (
            <>
              <div className="flex h-4 rounded-full overflow-hidden">
                {[['onTime', 'bg-emerald-400'], ['late', 'bg-amber-400'], ['veryLate', 'bg-red-400'], ['early', 'bg-sky-400']].map(([k, c]) =>
                  (a.punct as any)[k] > 0 && <div key={k} className={c} style={{ width: `${(a.punct as any)[k] / a.punct.total * 100}%` }} />)}
              </div>
              <div className="grid grid-cols-2 gap-2 mt-3 text-[13px] font-bold">
                <Leg c="bg-emerald-400" l={t('insOnTime')} n={a.punct.onTime} tot={a.punct.total} />
                <Leg c="bg-amber-400" l={t('insLate')} n={a.punct.late} tot={a.punct.total} />
                <Leg c="bg-red-400" l={t('insVeryLate')} n={a.punct.veryLate} tot={a.punct.total} />
                <Leg c="bg-sky-400" l={t('insEarly')} n={a.punct.early} tot={a.punct.total} />
              </div>
              <div className="mt-4 grid grid-cols-2 gap-2">
                <div className="rounded-2xl bg-black/[0.03] dark:bg-white/5 p-3">
                  <p className="text-[11px] font-black uppercase text-zinc-500">{t('insAvgDelay')}</p>
                  <p className="text-[20px] font-black text-zinc-900 dark:text-white">{a.punct.avgDelay} {t('insMin')}</p>
                </div>
                {a.punct.worstTime && (
                  <div className="rounded-2xl bg-black/[0.03] dark:bg-white/5 p-3">
                    <p className="text-[11px] font-black uppercase text-zinc-500">{t('insWorstTime')}</p>
                    <p className="text-[20px] font-black text-zinc-900 dark:text-white">{a.punct.worstTime} <span className="text-[12px] text-amber-600">+{a.punct.worstDelay} {t('insMin')}</span></p>
                  </div>
                )}
              </div>
            </>
          )}
        </section>

        {/* ---- weekday pattern ---- */}
        <section className="glass-panel rounded-[32px] p-5 md:p-7 border-white/60 dark:border-white/10">
          <h3 className="text-[18px] font-black text-zinc-900 dark:text-white flex items-center gap-2 mb-1"><CalendarDays className="w-5 h-5 text-violet-500" />{t('insWeekdayTitle')}</h3>
          <p className="text-[13px] text-zinc-500 font-medium mb-4">{t('insWeekdaySub')}</p>
          <div className="grid grid-cols-7 gap-1.5 items-end h-[150px]">
            {[1, 2, 3, 4, 5, 6, 0].map(w => {
              const r = a.weekday[w];
              const weakest = a.weakestDay === w;
              return (
                <div key={w} className="flex flex-col items-center gap-1.5 h-full justify-end">
                  <span className={cn('text-[11px] font-black', rateTone(r))}>{r === null ? '—' : `${r}%`}</span>
                  <div className={cn('w-full rounded-lg', r === null ? 'bg-zinc-200 dark:bg-white/10' : weakest ? 'bg-gradient-to-t from-red-500 to-amber-400' : 'bg-gradient-to-t from-violet-500 to-cyan-400')}
                    style={{ height: `${Math.max(6, (r ?? 0) * 0.95)}px` }} />
                  <span className={cn('text-[11px] font-bold', weakest ? 'text-red-500' : 'text-zinc-500')}>{t(WD_KEYS[w])}</span>
                </div>
              );
            })}
          </div>
        </section>
      </div>

      {/* ---- per medicine ---- */}
      <section className="glass-panel rounded-[32px] p-5 md:p-7 border-white/60 dark:border-white/10">
        <h3 className="text-[18px] font-black text-zinc-900 dark:text-white flex items-center gap-2 mb-4"><Pill className="w-5 h-5 text-cyan-500" />{t('insPerMed')}</h3>
        {a.perMed.length === 0 ? <p className="text-sm text-zinc-500 font-bold text-center py-6">{t('insNoData')}</p> : (
          <div className="space-y-3">
            {a.perMed.map(m => (
              <div key={m.id} className="rounded-2xl bg-white/60 dark:bg-white/5 border border-black/5 dark:border-white/10 p-4">
                <div className="flex items-center justify-between gap-3">
                  <p className="font-bold text-zinc-900 dark:text-white truncate">{m.name}</p>
                  <p className={cn('text-[20px] font-black', rateTone(m.rate))}>{m.rate === null ? '—' : `${m.rate}%`}</p>
                </div>
                <div className="mt-2 h-2 rounded-full bg-black/5 dark:bg-white/10 overflow-hidden">
                  <div className={cn('h-full rounded-full', m.rate === null ? '' : m.rate >= 80 ? 'bg-emerald-400' : m.rate >= 60 ? 'bg-amber-400' : 'bg-red-400')} style={{ width: `${m.rate ?? 0}%` }} />
                </div>
                <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-zinc-500 font-semibold">
                  <span>{t('reportTaken').replace('{a}', String(m.taken)).replace('{b}', String(m.expected))}</span>
                  {m.missed > 0 && <span className="text-red-500">{t('insMissed').replace('{n}', String(m.missed))}</span>}
                  {m.camera !== null && <span className="flex items-center gap-1"><ScanFace className="w-3.5 h-3.5" />{t('insCameraShort').replace('{n}', String(m.camera))}</span>}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* ---- personal tips ---- */}
      <section className="glass-panel rounded-[32px] p-5 md:p-7 border-white/60 dark:border-white/10 relative overflow-hidden">
        <div className="absolute -right-10 -top-10 w-44 h-44 bg-amber-400 rounded-full blur-[70px] opacity-10 pointer-events-none" />
        <h3 className="text-[18px] font-black text-zinc-900 dark:text-white flex items-center gap-2 mb-4 relative"><Lightbulb className="w-5 h-5 text-amber-500" />{t('insTipsTitle')}</h3>
        <div className="space-y-2.5 relative">
          {tipsFor(a, t).map((tip, i) => (
            <div key={i} className="flex gap-3 rounded-2xl bg-white/60 dark:bg-white/5 border border-black/5 dark:border-white/10 p-3.5">
              <span className="text-[20px] leading-none">{tip.icon}</span>
              <p className="text-[14px] font-medium text-zinc-700 dark:text-zinc-200 leading-snug">{tip.text}</p>
            </div>
          ))}
        </div>
        {onEnableReminders && a.punct.worstTime && a.punct.worstDelay >= 30 && (
          <button onClick={onEnableReminders} className="mt-4 px-4 py-2.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 font-bold text-sm relative">{t('insEnableReminders')}</button>
        )}
      </section>
    </div>
  );
}

function Kpi({ icon, label, value, sub, tone, valueClass, subClass }: { icon: React.ReactNode; label: string; value: string; sub?: string; tone: string; valueClass?: string; subClass?: string }) {
  const tones: Record<string, string> = { cyan: 'bg-cyan-500/10 text-cyan-600 dark:text-cyan-400', blue: 'bg-blue-500/10 text-blue-600 dark:text-blue-400', amber: 'bg-amber-500/10 text-amber-600 dark:text-amber-400', green: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' };
  return (
    <div className="rounded-[24px] bg-white/70 dark:bg-white/5 border border-black/5 dark:border-white/10 p-4">
      <span className={cn('w-9 h-9 rounded-xl flex items-center justify-center mb-3', tones[tone])}>{icon}</span>
      <p className="text-[11px] font-black uppercase tracking-wide text-zinc-500 [overflow-wrap:anywhere]">{label}</p>
      <p className={cn('text-[26px] md:text-[30px] font-black text-zinc-900 dark:text-white leading-tight', valueClass)}>{value}</p>
      {sub && <p className={cn('text-[11px] font-bold text-zinc-500 mt-0.5', subClass)}>{sub}</p>}
    </div>
  );
}
const Leg = ({ c, l, n, tot }: { c: string; l: string; n: number; tot: number }) => (
  <span className="flex items-center gap-2 text-zinc-700 dark:text-zinc-200"><i className={cn('w-3 h-3 rounded-sm shrink-0', c)} />{l}<span className="ml-auto text-zinc-500">{Math.round(n / tot * 100)}%</span></span>
);
const Empty = ({ t }: { t: T }) => (
  <div className="absolute inset-0 z-10 flex flex-col items-center justify-center text-center px-6 pointer-events-none">
    <Trophy className="w-9 h-9 text-cyan-500/50 mb-3" />
    <p className="font-bold text-zinc-700 dark:text-zinc-200">{t('chartEmptyTitle')}</p>
    <p className="text-sm text-zinc-500 dark:text-zinc-400 mt-1 max-w-xs">{t('chartEmptyText')}</p>
  </div>
);

// ---------------------------------------------------------------------------
export function analyse(meds: any[], now = new Date()) {
  const started = meds.filter(m => dayIndexFor(m, now) >= 0);
  const overall = computeAdherence(started, now).rate;
  const today = startOfDay(now);
  const week = computeAdherenceInRange(started, new Date(today.getTime() - 6 * DAY), today, now).rate;
  const prevWeek = computeAdherenceInRange(started, new Date(today.getTime() - 13 * DAY), new Date(today.getTime() - 7 * DAY), now).rate;

  // daily, last 30 days
  const daily: { label: string; rate: number | null; shown: number; taken: number; expected: number }[] = [];
  for (let back = 29; back >= 0; back--) {
    const d = new Date(today.getTime() - back * DAY);
    const r = computeAdherenceInRange(started, d, d, now);
    daily.push({ label: `${d.getDate()}.${String(d.getMonth() + 1).padStart(2, '0')}`, rate: r.rate, shown: r.expected === 0 ? 4 : Math.max(r.rate ?? 0, 6), taken: r.taken, expected: r.expected });
  }

  // best streak of fully completed days (any time in the courses)
  let bestStreak = 0, run = 0;
  const first = started.map(m => courseDate(m, 0)?.getTime() ?? today.getTime()).reduce((x, y) => Math.min(x, y), today.getTime());
  for (let d = startOfDay(new Date(first)).getTime(); d < today.getTime(); d += DAY) {
    const r = computeAdherenceInRange(started, new Date(d), new Date(d), now);
    if (r.expected === 0) continue;
    run = r.taken >= r.expected ? run + 1 : 0;
    bestStreak = Math.max(bestStreak, run);
  }
  const streak = computeStreak(meds, now);
  bestStreak = Math.max(bestStreak, streak);

  // weekday pattern (all past days)
  const wdExp = Array(7).fill(0), wdTk = Array(7).fill(0);
  for (let d = startOfDay(new Date(first)).getTime(); d < today.getTime(); d += DAY) {
    const r = computeAdherenceInRange(started, new Date(d), new Date(d), now);
    const w = new Date(d).getDay();
    wdExp[w] += r.expected; wdTk[w] += r.taken;
  }
  const weekday = wdExp.map((e, i) => e ? Math.round(wdTk[i] / e * 100) : null);
  const valid = weekday.map((r, i) => ({ r, i })).filter(x => x.r !== null) as { r: number; i: number }[];
  const avgWd = valid.length ? valid.reduce((s, x) => s + x.r, 0) / valid.length : 0;
  const lowest = valid.sort((x, y) => x.r - y.r)[0];
  const weakestDay = lowest && valid.length >= 4 && lowest.r < avgWd - 5 ? lowest.i : null;

  // punctuality: each taken dose vs the nearest scheduled time of that day
  const punct = { onTime: 0, late: 0, veryLate: 0, early: 0, total: 0, avgDelay: 0, worstTime: '' as string, worstDelay: 0 };
  const perTime: Record<string, { sum: number; n: number }> = {};
  let delaySum = 0;
  for (const m of started) {
    const times: number[] = (m.scheduledTimes || []).map(toMin);
    if (!times.length) continue;
    for (const h of m.history || []) {
      if (h.action !== 'taken' || !h.timestamp) continue;
      const day = courseDate(m, h.dayIndex); if (!day) continue;
      const mins = (h.timestamp - startOfDay(day).getTime()) / 60000;
      if (mins < -6 * 60 || mins > 30 * 60) continue;             // marked on another day (rehearsal) — skip
      const near = times.reduce((b, x) => Math.abs(mins - x) < Math.abs(mins - b) ? x : b, times[0]);
      const delay = Math.round(mins - near);
      punct.total++;
      if (delay < -30) punct.early++; else if (delay <= 30) punct.onTime++; else if (delay <= 120) punct.late++; else punct.veryLate++;
      delaySum += Math.max(0, delay);
      const key = `${String(Math.floor(near / 60)).padStart(2, '0')}:${String(near % 60).padStart(2, '0')}`;
      perTime[key] = perTime[key] || { sum: 0, n: 0 };
      perTime[key].sum += Math.max(0, delay); perTime[key].n++;
    }
  }
  if (punct.total) {
    punct.avgDelay = Math.round(delaySum / punct.total);
    const worst = Object.entries(perTime).map(([k, v]) => ({ k, avg: Math.round(v.sum / v.n), n: v.n })).filter(x => x.n >= 3).sort((x, y) => y.avg - x.avg)[0];
    if (worst && worst.avg >= 15) { punct.worstTime = worst.k; punct.worstDelay = worst.avg; }
  }

  // per medicine
  const perMed = started.map(m => {
    const s = computeAdherence([m], now);
    const methods = (m.history || []).filter((h: any) => h.action === 'taken' && h.method);
    const idx = Math.min(dayIndexFor(m, now), m.durationDays);
    let missed = 0;
    for (let i = 0; i < idx; i++) missed += Math.max(0, pillsPerDay(m) - takenOn(m, i));
    return {
      id: m.id, name: `${m.customName}${m.dosage ? ` · ${m.dosage}` : ''}`, rate: s.rate, taken: s.taken, expected: s.expected, missed,
      camera: methods.length ? Math.round(methods.filter((h: any) => h.method === 'camera').length / methods.length * 100) : null,
    };
  }).sort((x, y) => (x.rate ?? 101) - (y.rate ?? 101));
  const allMethods = started.flatMap(m => (m.history || []).filter((h: any) => h.action === 'taken' && h.method));
  const camera = allMethods.length ? Math.round(allMethods.filter((h: any) => h.method === 'camera').length / allMethods.length * 100) : null;

  return { overall, week, prevWeek, daily, streak, bestStreak, weekday, weakestDay, punct, perMed, camera };
}

function tipsFor(a: ReturnType<typeof analyse>, t: T): { icon: string; text: string }[] {
  const tips: { icon: string; text: string }[] = [];
  if (a.overall === null) return [{ icon: '🌱', text: t('tipStart') }];
  if (a.punct.worstTime && a.punct.worstDelay >= 30) tips.push({ icon: '⏰', text: t('tipLateTime').replace('{time}', a.punct.worstTime).replace('{n}', String(a.punct.worstDelay)) });
  if (a.weakestDay !== null) tips.push({ icon: '📅', text: t('tipWeekday').replace('{day}', t(['wdSunL', 'wdMonL', 'wdTueL', 'wdWedL', 'wdThuL', 'wdFriL', 'wdSatL'][a.weakestDay])) });
  const weakMed = a.perMed.find(m => m.rate !== null && m.rate < 80);
  if (weakMed) tips.push({ icon: '💊', text: t('tipWeakMed').replace('{name}', weakMed.name).replace('{n}', String(weakMed.rate)) });
  if (a.week !== null && a.prevWeek !== null && a.week < a.prevWeek - 10) tips.push({ icon: '📉', text: t('tipDrop').replace('{n}', String(a.prevWeek - a.week)) });
  if (a.camera !== null && a.camera < 60) tips.push({ icon: '📷', text: t('tipCamera') });
  if (a.streak >= 3 && a.streak >= a.bestStreak) tips.push({ icon: '🔥', text: t('tipRecord').replace('{n}', String(a.streak)) });
  if (!tips.length) tips.push({ icon: '🏆', text: t('tipGreat') });
  // a weekday name can start the sentence ("juma kunlari...")
  return tips.slice(0, 4).map(x => ({ ...x, text: x.text.charAt(0).toUpperCase() + x.text.slice(1) }));
}
