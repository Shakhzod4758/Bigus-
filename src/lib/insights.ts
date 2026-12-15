/**
 * What a patient's dose history says (used by "Tahlillar" and, on the server, by Yaqinlar nazorati):
 * overall / this week / last week, a 30-day daily series, streaks, weekday pattern,
 * punctuality (how late doses are taken vs their scheduled time), per-medicine breakdown.
 * Pure — no React — so the server can run it in the patient's time zone (Asia/Tashkent).
 */
import { pillsPerDay, dayIndexFor, takenOn, computeAdherence, computeAdherenceInRange, computeStreak, courseDate } from './adherence';

const DAY = 86400000;
const startOfDay = (d: Date) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const toMin = (hhmm: string) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };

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

