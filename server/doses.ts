// Marking a dose — one rule set for every way a dose gets recorded:
//   'camera' / 'manual' — the patient (POST /api/doses)
//   'caregiver'         — a relative: "Dorini o'zim berdim" (POST /api/care/patients/:id/doses)
//   'voice' / 'chat'    — the patient asked BIGUS AI by voice / in writing, then confirmed (server/ai-actions.ts)
// The server checks it is TODAY's dose of an active course (only rehearsal accounts may pick
// another day) and that the day is not full yet. Coins are only for the patient's own doses:
// a dose a relative gave counts for adherence, but earns no H-Coins.
import { db, now, tx, medToApi } from './db.ts';
import { HttpError, bad } from './http.ts';
import { pillsPerDay, dayIndexFor, takenOn, computeStreak } from '../src/lib/adherence.ts';

export type DoseMethod = 'camera' | 'manual' | 'caregiver' | 'voice' | 'chat';

const medsOf = (patientId: string) =>
  (db.prepare('SELECT * FROM medications WHERE patient_id = ? ORDER BY created_at').all(patientId) as any[]).map(medToApi);

export function recordDose(patientId: string, medId: string, method: DoseMethod, opts: { dayIndex?: number } = {}) {
  return tx(() => {
    const row = db.prepare('SELECT * FROM medications WHERE id = ? AND patient_id = ?').get(medId, patientId) as any;
    if (!row) throw new HttpError(404, 'not-found');
    if (row.status !== 'active') throw bad('course-stopped');
    const med = medToApi(row);
    const idx = opts.dayIndex ?? dayIndexFor(med);
    if (idx < 0 || idx >= med.durationDays) throw bad('not-today');
    const ppd = pillsPerDay(med);
    const current = takenOn(med, idx);
    if (current >= ppd) throw bad('already-taken');
    const pills = [...med.pillsTaken];
    while (pills.length < med.durationDays) pills.push(0);
    pills[idx] = current + 1;
    const history = [...med.history, { dayIndex: idx, timestamp: now(), action: 'taken', method }];
    db.prepare('UPDATE medications SET pills_taken = ?, history = ? WHERE id = ?').run(JSON.stringify(pills), JSON.stringify(history), medId);

    const reward = method === 'caregiver' ? 0 : Math.round(50 / ppd);
    const streak = computeStreak(medsOf(patientId).filter(m => m.status !== 'stopped'));
    db.prepare('UPDATE patients SET h_coins = h_coins + ?, xp = xp + ?, streak = ? WHERE id = ?').run(reward, reward, streak, patientId);
    // which scheduled time this dose filled (doses fill the day's times in order)
    const times = [...med.scheduledTimes].sort();
    return { reward, slotTime: times[Math.min(current, times.length - 1)] || '', medName: med.customName };
  });
}
