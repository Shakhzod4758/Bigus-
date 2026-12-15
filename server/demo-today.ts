// Demo site only: makes "today" of a visitor's copy of the demo patient look like a real day,
// whatever time the judge opens it (the demo database is re-created at night, when none of
// today's doses could have been taken yet):
//   - doses whose time passed more than an hour ago are taken (mostly with the camera)...
//   - ...except the LATEST of them, which is left missed — so the red alert of
//     Yaqinlar nazorati is on screen at once, without waiting an hour;
//   - doses due within the last hour and later ones stay to be taken.
import { db, medToApi } from './db.ts';
import { dayIndexFor, computeStreak } from '../src/lib/adherence.ts';
import { todaySlots, MISSED_AFTER_MIN } from '../src/lib/care.ts';

const toMin = (t: string) => { const [h, m] = t.split(':').map(Number); return h * 60 + (m || 0); };

export function freshenToday(patientId: string, at = new Date()) {
  const meds = (db.prepare('SELECT * FROM medications WHERE patient_id = ?').all(patientId) as any[]).map(medToApi);
  const nowMin = at.getHours() * 60 + at.getMinutes();
  const slots = todaySlots(meds, at).filter(s => s.state !== 'skipped');
  const past = slots.filter(s => toMin(s.time) + MISSED_AFTER_MIN <= nowMin);
  const victim = past.length ? past[past.length - 1] : null;   // the most recent long-overdue dose
  const day0 = new Date(at); day0.setHours(0, 0, 0, 0);

  for (const m of meds) {
    const idx = dayIndexFor(m, at);
    if (m.status !== 'active' || idx < 0 || idx >= m.durationDays) continue;
    const mine = past.filter(s => s.medId === m.id && s !== victim);
    const pills = [...m.pillsTaken];
    while (pills.length < m.durationDays) pills.push(0);
    pills[idx] = mine.length;
    const history = m.history.filter((h: any) => h.dayIndex !== idx);
    mine.forEach((s, k) => history.push({
      dayIndex: idx, action: 'taken', method: k % 5 === 3 ? 'manual' : 'camera',
      timestamp: day0.getTime() + (toMin(s.time) + 3 + ((k * 7) % 20)) * 60_000,   // a few minutes after the time
    }));
    history.sort((a: any, b: any) => a.timestamp - b.timestamp);
    db.prepare('UPDATE medications SET pills_taken = ?, history = ? WHERE id = ?').run(JSON.stringify(pills), JSON.stringify(history), m.id);
  }
  const fresh = (db.prepare('SELECT * FROM medications WHERE patient_id = ?').all(patientId) as any[]).map(medToApi);
  db.prepare('UPDATE patients SET streak = ? WHERE id = ?').run(computeStreak(fresh.filter(m => m.status !== 'stopped'), at), patientId);
  return victim;
}
