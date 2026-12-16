/**
 * One patient, as their relative sees it: a big "is everything all right?" banner, today's doses
 * (✅ 📷/✋/👪 · ⏳ · ❌), 7 / 30-day adherence with a 30-day chart, the time they are most often
 * late (from Insights' analysis), the medicine supply (RefillCard) and the 14-day report (DoctorReport).
 * Refreshes every 10 seconds. Never shows the patient's messages to the doctor or AI chats.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { BarChart, Bar, XAxis, ResponsiveContainer, Cell, Tooltip } from 'recharts';
import { ArrowLeft, Flame, Clock, FileText, ShieldCheck, UserMinus, CalendarDays, Activity } from 'lucide-react';
import { api, poll, ApiError } from '../../lib/api';
import { summarise, zonedNow, fmtTimeTz, dayKeyTz, alertText, whoForRelative, type DoseSlot, type CareAlert } from '../../lib/care';
import { cn, longDate } from '../../lib/utils';
import RefillCard from '../RefillCard';
import DoctorReport from '../DoctorReport';
import { STATUS_UI, useT, type CareSummary } from './shared';

type Stats = {
  week: number | null; month: number | null; camera: number | null; today: string;
  daily: { label: string; rate: number | null; shown: number; taken: number; expected: number }[];
  punct: { total: number; avgDelay: number; worstTime: string; worstDelay: number };
};
type Detail = { patient: CareSummary & { fullName: string; birthDate: string }; meds: any[]; slots: DoseSlot[]; stats: Stats; alerts: CareAlert[];
  nudges: { id: string; medId: string; medName: string; time: string; createdAt: number; seenAt: number | null }[] };
const ALERT_ICON: Record<string, string> = { missed: '⏰', daily: '📊', refill: '💊' };

const SLOT_UI: Record<DoseSlot['state'], { emoji: string; cls: string }> = {
  taken: { emoji: '✅', cls: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' },
  upcoming: { emoji: '⏳', cls: 'bg-zinc-500/10 text-zinc-600 dark:text-zinc-300' },
  due: { emoji: '⏳', cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300' },
  missed: { emoji: '❌', cls: 'bg-red-500/10 text-red-600 dark:text-red-300' },
  skipped: { emoji: '–', cls: 'bg-zinc-500/5 text-zinc-400' },
};
const METHOD_EMOJI: Record<string, string> = { camera: '📷', manual: '✋', caregiver: '👪', voice: '🎤', chat: '💬' };

export default function CarePatient({ onGone }: { onGone: () => void }) {
  const { tt, language, errText } = useT();
  const { id = '' } = useParams();
  const nav = useNavigate();
  const [d, setD] = useState<Detail | null>(null);
  const [gone, setGone] = useState(false);
  const [report, setReport] = useState(false);
  const [confirmGive, setConfirmGive] = useState<DoseSlot | null>(null);
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState<{ ok: boolean; text: string } | null>(null);
  const say = (ok: boolean, text: string) => { setFlash({ ok, text }); setTimeout(() => setFlash(null), 3500); };
  const isDark = document.documentElement.classList.contains('dark');

  const load = useCallback(async () => {
    try { setD(await api<Detail>(`/api/care/patients/${encodeURIComponent(id)}`)); setGone(false); }
    catch (e) { if (e instanceof ApiError && e.status === 404) { setGone(true); onGone(); } }
  }, [id, onGone]);
  useEffect(() => { setD(null); load(); return poll(load, 10_000); }, [load]);

  // Alerts on screen count as read (the red badge on the list goes away). The "Yangi" marks stay
  // until the next refresh so the relative can see what was new.
  const readUpTo = useRef(0);
  useEffect(() => {
    const newest = Math.max(0, ...(d?.alerts || []).filter(a => a.unread).map(a => a.id));
    if (!d || newest <= readUpTo.current) return;
    readUpTo.current = newest;
    const t = setTimeout(() => api(`/api/care/patients/${encodeURIComponent(d.patient.id)}/alerts/read`, { body: {} }).catch(() => {}), 1500);
    return () => clearTimeout(t);
  }, [d]);
  const [allAlerts, setAllAlerts] = useState(false);
  // While a reminder waits to be seen, check more often so "Ko'rildi ✓" appears almost at once.
  const waiting = !!d?.nudges.some(n => !n.seenAt);
  useEffect(() => { if (!waiting) return; const t = setInterval(load, 3000); return () => clearInterval(t); }, [waiting, load]);

  // All times are the PATIENT's (Asia/Tashkent), whatever time zone this phone is in.
  const time = (ms: number) => fmtTimeTz(ms);
  const back = <button onClick={() => nav('/care')} className="mb-3 inline-flex items-center gap-1.5 text-[14px] font-bold text-zinc-600 dark:text-zinc-300"><ArrowLeft className="w-4 h-4" />{tt('careBack')}</button>;

  if (gone) return <div className="mt-2">{back}<p className="glass-panel rounded-[28px] p-6 text-center font-bold text-zinc-600 dark:text-zinc-300">{tt('careNotFound')}</p></div>;
  if (!d) return <div className="mt-2">{back}<div className="h-40 rounded-[28px] bg-white/60 dark:bg-white/5 animate-pulse" /></div>;

  const p = d.patient;
  const today = summarise(d.slots);
  const ui = STATUS_UI[today.status];
  const Icon = ui.icon;
  const a = d.stats, month = d.stats.month;
  const lastSeen = p.lastSeenAt
    ? (dayKeyTz(p.lastSeenAt) === d.stats.today ? time(p.lastSeenAt) : `${longDate(zonedNow(undefined, new Date(p.lastSeenAt)), language)} ${time(p.lastSeenAt)}`)
    : tt('careNever');

  // Only the first not-yet-taken dose of each medicine gets actions: doses fill the day's times in
  // order, so "I gave it" on a later time would really mark the earlier one.
  const firstOpen = new Set<number>();
  const seenMed = new Set<string>();
  d.slots.forEach((s, i) => {
    if (s.state === 'taken' || s.state === 'skipped' || seenMed.has(s.medId)) return;
    seenMed.add(s.medId); firstOpen.add(i);
  });

  const nudge = async (s: DoseSlot) => {
    setBusy(true);
    try {
      await api(`/api/care/patients/${encodeURIComponent(p.id)}/nudge`, { body: { medId: s.medId } });
      await load();
    } catch (e) { say(false, errText(e)); }
    finally { setBusy(false); }
  };
  const lastNudge = (medId: string) => [...d.nudges].reverse().find(n => n.medId === medId);

  const give = async () => {
    if (!confirmGive) return;
    setBusy(true);
    try {
      await api(`/api/care/patients/${encodeURIComponent(p.id)}/doses`, { body: { medId: confirmGive.medId } });
      say(true, `✅ 👪 ${confirmGive.medName} · ${confirmGive.time}`);
      await load();
    } catch (e) { say(false, errText(e)); }
    finally { setBusy(false); setConfirmGive(null); }
  };

  const stop = async () => {
    if (!confirm(tt('careStopConfirm').replace('{name}', `${p.lastName} ${p.firstName}`))) return;
    await api(`/api/care/patients/${encodeURIComponent(p.id)}`, { method: 'DELETE' }).catch(() => {});
    onGone();
    nav('/care', { replace: true });
  };

  return (
    <div className="mt-2 space-y-4" data-testid="care-patient">
      {back}
      {/* ---- the one-glance answer ---- */}
      <section className={cn('rounded-[28px] border-2 p-5 bg-white/70 dark:bg-white/5 backdrop-blur', ui.soft)} data-testid="care-status" data-status={today.status}>
        <div className="flex items-center gap-4">
          <div className={cn('w-16 h-16 shrink-0 rounded-[22px] flex items-center justify-center text-white shadow-lg', ui.solid)}><Icon className="w-9 h-9" /></div>
          <div className="min-w-0">
            <h1 className="text-[22px] font-black leading-tight">{p.lastName} {p.firstName}</h1>
            <p className={cn('text-[17px] font-black', ui.text)}>{tt('careSt_' + today.status)}</p>
            <p className="text-[12px] font-bold text-zinc-500">{tt('careYouAre').replace('{rel}', tt('careRel_' + p.relation))}</p>
          </div>
        </div>
        <div className="mt-4 flex flex-wrap gap-1.5 text-[12px] font-bold">
          {today.total > 0 && <span className="px-2.5 py-1 rounded-full bg-black/5 dark:bg-white/10">{tt('careTodayCount').replace('{a}', String(today.taken)).replace('{b}', String(today.total))}</span>}
          {today.next && <span className="px-2.5 py-1 rounded-full bg-black/5 dark:bg-white/10">{tt('careNext').replace('{t}', today.next)}</span>}
          <span className="px-2.5 py-1 rounded-full bg-black/5 dark:bg-white/10">{tt('careLastSeen').replace('{t}', lastSeen)}</span>
        </div>
      </section>

      {/* ---- alerts ---- */}
      {d.alerts.length > 0 && (() => {
        const who = whoForRelative({ firstName: p.firstName, fatherName: p.fatherName }, p.relation, tt);
        const shown = allAlerts ? d.alerts : d.alerts.slice(0, 4);
        return (
          <section className="glass-panel rounded-[28px] p-5 border-white/60 dark:border-white/10" data-testid="care-alerts">
            <h2 className="text-[18px] font-black mb-3 flex items-center gap-2">{tt('careAlertsTitle')}
              {d.alerts.some(a => a.unread) && <span className="px-2 py-0.5 rounded-full bg-red-500 text-white text-[11px] font-black">{d.alerts.filter(a => a.unread).length}</span>}
            </h2>
            <ul className="space-y-2">
              {shown.map(a => (
                <li key={a.id} data-kind={a.kind} data-unread={a.unread ? '1' : '0'}
                  className={cn('flex gap-3 p-3 rounded-2xl border', a.unread ? 'bg-red-500/5 border-red-500/30' : 'bg-white/60 dark:bg-white/5 border-black/5 dark:border-white/10',
                    a.kind === 'daily' && a.data.missed === 0 && 'bg-emerald-500/5 border-emerald-500/20')}>
                  <span className="text-[22px] leading-none mt-0.5" aria-hidden>{ALERT_ICON[a.kind]}</span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[14px] font-bold leading-snug">{alertText(a, who, tt)}
                      {a.resolved && <span className="ml-1 text-emerald-600 dark:text-emerald-400 font-black">· {tt('careAlertResolved')}</span>}</p>
                    <p className="mt-0.5 text-[11px] font-bold text-zinc-500">
                      {dayKeyTz(a.createdAt) === d.stats.today ? time(a.createdAt) : `${longDate(zonedNow(undefined, new Date(a.createdAt)), language)} ${time(a.createdAt)}`}
                      {a.unread && <span className="ml-2 px-1.5 py-0.5 rounded bg-red-500 text-white">{tt('careAlertNew')}</span>}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
            {d.alerts.length > 4 && <button onClick={() => setAllAlerts(!allAlerts)} className="mt-2 text-[13px] font-bold text-violet-700 dark:text-violet-300">{allAlerts ? '−' : `+${d.alerts.length - 4}`}</button>}
          </section>
        );
      })()}

      {/* ---- today ---- */}
      <section className="glass-panel rounded-[28px] p-5 border-white/60 dark:border-white/10">
        <h2 className="text-[18px] font-black mb-3">{tt('careToday')}</h2>
        {!d.meds.length ? <p className="text-zinc-500 font-bold py-2">{tt('careNoMeds')}</p>
          : !d.slots.length ? <p className="text-zinc-500 font-bold py-2">{tt('careNoDosesToday')}</p>
          : (
            <ul className="space-y-2" data-testid="care-slots">
              {d.slots.map((s, i) => {
                const su = SLOT_UI[s.state];
                const label = s.state === 'taken'
                  ? (s.takenAt ? tt('careSlot_taken').replace('{t}', time(s.takenAt)) : tt('careSlot_takenNoTime'))
                  : tt('careSlot_' + s.state);
                return (
                  <li key={i} data-state={s.state} className="flex items-center gap-3 p-3 rounded-2xl bg-white/60 dark:bg-white/5 border border-black/5 dark:border-white/10">
                    <span className="w-14 shrink-0 text-center font-black text-[18px] tabular-nums">{s.time}</span>
                    <div className="min-w-0 flex-1">
                      <p className="font-bold truncate">{s.medName}{s.dosage && <span className="text-zinc-500 font-semibold"> · {s.dosage}</span>}</p>
                      <span className={cn('inline-flex items-center gap-1 mt-0.5 px-2 py-0.5 rounded-lg text-[12px] font-black', su.cls)}>
                        <span aria-hidden>{su.emoji}</span>{label}
                        {s.state === 'taken' && s.method && <span title={tt('careM_' + s.method)}>· {METHOD_EMOJI[s.method]} {tt('careM_' + s.method)}</span>}
                      </span>
                      {firstOpen.has(i) && (() => {
                        const n = lastNudge(s.medId);
                        return (
                          <>
                            <div className="mt-2 flex flex-wrap gap-1.5">
                              {(s.state === 'due' || s.state === 'missed') && (
                                <button onClick={() => nudge(s)} disabled={busy} data-testid="care-nudge"
                                  className="h-9 px-3 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-[13px] font-black disabled:opacity-60">🔔 {tt('careNudgeBtn')}</button>
                              )}
                              <button onClick={() => setConfirmGive(s)} data-testid="care-give"
                                className="h-9 px-3 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-[13px] font-black">👪 {tt('careGaveBtn')}</button>
                            </div>
                            {n && (
                              <p data-testid="care-nudge-status" data-seen={n.seenAt ? '1' : '0'}
                                className={cn('mt-1.5 inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[12px] font-black',
                                  n.seenAt ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' : 'bg-amber-500/10 text-amber-700 dark:text-amber-300')}>
                                {n.seenAt ? tt('careNudgeSeen').replace('{t}', time(n.seenAt)) : '🔔 ' + tt('careNudgeSent').replace('{t}', time(n.createdAt))}
                              </p>
                            )}
                          </>
                        );
                      })()}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
      </section>

      {/* ---- statistics ---- */}
      <section className="grid grid-cols-3 gap-2.5" data-testid="care-stats" data-week={String(a.week)} data-month={String(month)} data-today={a.today}>
        <Kpi icon={<CalendarDays className="w-4 h-4" />} label={tt('careWeek')} value={a.week} />
        <Kpi icon={<Activity className="w-4 h-4" />} label={tt('careMonth')} value={month} />
        <div className="glass-panel rounded-[22px] p-3.5 border-white/60 dark:border-white/10">
          <p className="text-[11px] font-black text-zinc-500 flex items-center gap-1"><Flame className="w-4 h-4 text-amber-500" />{tt('careStreak')}</p>
          <p className="mt-1 text-[26px] font-black text-amber-600 dark:text-amber-400">{p.streak}</p>
        </div>
      </section>

      <section className="glass-panel rounded-[28px] p-5 border-white/60 dark:border-white/10">
        <h2 className="text-[16px] font-black mb-2">{tt('careChart30')}</h2>
        <div className="h-36 -mx-1" data-testid="care-chart" data-days={a.daily.map(x => `${x.label}:${x.taken}/${x.expected}`).join(',')}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={a.daily} margin={{ top: 4, right: 0, left: 0, bottom: 0 }}>
              <XAxis dataKey="label" tick={{ fontSize: 9, fill: isDark ? '#94a3b8' : '#71717a' }} interval={6} tickLine={false} axisLine={false} />
              <Tooltip cursor={{ fill: 'rgba(124,58,237,0.08)' }} formatter={(_v: any, _n: any, item: any) => [item?.payload?.expected ? `${item.payload.taken}/${item.payload.expected}` : '—', '']} />
              <Bar dataKey="shown" radius={[4, 4, 0, 0]} isAnimationActive={false}>
                {a.daily.map((x, i) => <Cell key={i} fill={x.expected === 0 ? (isDark ? '#334155' : '#e2e8f0') : x.rate === 100 ? '#34d399' : x.rate! > 0 ? '#fbbf24' : '#f87171'} />)}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2.5">
          <div className="rounded-2xl bg-white/60 dark:bg-white/5 p-3">
            <p className="text-[11px] font-black text-zinc-500 flex items-center gap-1"><Clock className="w-3.5 h-3.5" />{tt('careWorstTime')}</p>
            {a.punct.worstTime
              ? <p className="mt-0.5 font-black text-[17px]">{a.punct.worstTime} <span className="text-[12px] text-amber-600">+{a.punct.worstDelay} {tt('careMin')}</span></p>
              : <p className="mt-1 text-[13px] font-bold text-zinc-500">{tt('careWorstNone')}</p>}
          </div>
          <div className="rounded-2xl bg-white/60 dark:bg-white/5 p-3">
            <p className="text-[11px] font-black text-zinc-500">{tt('careAvgDelay')}</p>
            <p className="mt-0.5 font-black text-[17px]">{a.punct.total ? `${a.punct.avgDelay} ${tt('careMin')}` : '—'}</p>
          </div>
        </div>
      </section>

      {/* same card as the patient's, worded for the relative ("the patient's medicines") */}
      <RefillCard meds={d.meds} now={zonedNow()} t={(k: string) => tt(k === 'refillSubtitle' ? 'careRefillSubtitle' : k)} />

      <button onClick={() => setReport(true)} className="w-full h-14 rounded-2xl bg-gradient-to-r from-blue-600 to-cyan-500 text-white font-black flex items-center justify-center gap-2 shadow-lg shadow-cyan-500/20">
        <FileText className="w-5 h-5" />{tt('careFullReport')}
      </button>

      <p className="text-[12px] text-zinc-500 font-medium flex gap-1.5"><ShieldCheck className="w-4 h-4 shrink-0 text-emerald-600" />{tt('carePrivacyCaregiver')}</p>
      <p className="text-center text-[12px] text-zinc-500 font-medium">{tt('careAutoUpdate')}</p>
      <button onClick={stop} className="w-full h-12 rounded-2xl bg-red-500/10 text-red-600 dark:text-red-400 font-bold flex items-center justify-center gap-2"><UserMinus className="w-4 h-4" />{tt('careStopFollow')}</button>

      {flash && (
        <div role="status" className={cn('fixed left-1/2 -translate-x-1/2 bottom-6 z-[90] px-5 py-3 rounded-2xl shadow-2xl font-bold text-white max-w-[90vw]', flash.ok ? 'bg-emerald-600' : 'bg-red-600')}>{flash.text}</div>
      )}
      {confirmGive && (
        <div className="fixed inset-0 z-[85] flex items-end sm:items-center justify-center p-0 sm:p-4" role="dialog" aria-modal="true" aria-labelledby="give-title">
          <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={() => !busy && setConfirmGive(null)} />
          <div className="relative w-full sm:max-w-sm bg-white dark:bg-[#12151C] rounded-t-[28px] sm:rounded-[28px] p-6 shadow-2xl" data-testid="care-give-confirm">
            <div className="w-14 h-14 rounded-2xl bg-violet-500/15 flex items-center justify-center text-[28px]">👪</div>
            <h3 id="give-title" className="mt-4 text-[20px] font-black leading-snug">{tt('careGaveConfirm').replace('{med}', confirmGive.medName).replace('{time}', confirmGive.time)}</h3>
            <p className="mt-2 text-[14px] text-zinc-600 dark:text-zinc-300 font-medium leading-relaxed">{tt('careGaveNote')}</p>
            <div className="mt-5 grid grid-cols-2 gap-2">
              <button onClick={() => setConfirmGive(null)} disabled={busy} className="h-12 rounded-2xl bg-zinc-100 dark:bg-white/10 font-bold">{tt('careCancel')}</button>
              <button onClick={give} disabled={busy} className="h-12 rounded-2xl bg-violet-600 hover:bg-violet-700 text-white font-black flex items-center justify-center">
                {busy ? <span className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" /> : tt('careGaveYes')}
              </button>
            </div>
          </div>
        </div>
      )}
      {report && <DoctorReport user={{ fullName: p.fullName, birthDate: p.birthDate }} meds={d.meds} reports={[]} t={tt} language={language} now={zonedNow()} onClose={() => setReport(false)} />}
    </div>
  );
}

function Kpi({ icon, label, value }: { icon: React.ReactNode; label: string; value: number | null }) {
  const tone = value === null ? 'text-zinc-400' : value >= 80 ? 'text-emerald-600 dark:text-emerald-400' : value >= 60 ? 'text-amber-600 dark:text-amber-400' : 'text-red-600 dark:text-red-400';
  return (
    <div className="glass-panel rounded-[22px] p-3.5 border-white/60 dark:border-white/10">
      <p className="text-[11px] font-black text-zinc-500 flex items-center gap-1 leading-tight">{icon}{label}</p>
      <p className={cn('mt-1 text-[26px] font-black', tone)}>{value === null ? '—' : `${value}%`}</p>
    </div>
  );
}
