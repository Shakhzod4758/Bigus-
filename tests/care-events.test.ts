// Alert detection (server/care.ts → syncCareEvents) run directly at chosen clock times, on a
// throw-away database: missed dose after 60 min, the 21:00 summary, medicine running out.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { todayStr } from './helpers.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bigus-events-'));
process.env.BIGUS_DATA_DIR = dir;          // must be set before the server modules open the database
process.env.TZ = 'Asia/Tashkent';
process.env.TELEGRAM_BOT_TOKEN = '';

let db: any, syncCareEvents: (id: string, at?: Date) => number[];
const at = (h: number, m = 0) => { const d = new Date(); d.setHours(h, m, 0, 0); return d; };
const daysAgo = (n: number) => { const d = new Date(); d.setDate(d.getDate() - n); return d; };

function addPatient(id: string) {
  db.prepare(`INSERT INTO patients(id, last_name, first_name, father_name, birth_date, identity_hash, created_at)
    VALUES (?, 'Karimova', 'Saodat', 'Botirovna', '1952-05-06', ?, ?)`).run(id, 'h-' + id, Date.now());
}
function addMed(id: string, patientId: string, o: { times: string[]; freq: string; taken: number[]; total: number; days?: number }) {
  db.prepare(`INSERT INTO medications(id, patient_id, name, dosage, frequency_key, duration_days, start_date, pills_taken, total_pills, scheduled_times, history, created_at)
    VALUES (?, ?, 'Amlodipin', '5 mg', ?, ?, ?, ?, ?, ?, '[]', ?)`)
    .run(id, patientId, o.freq, o.days ?? 10, todayStr(daysAgo(2)), JSON.stringify(o.taken), o.total, JSON.stringify(o.times), daysAgo(3).getTime());
}
const events = (patientId: string) => db.prepare('SELECT kind, key, data FROM care_events WHERE patient_id = ? ORDER BY id').all(patientId) as any[];

before(async () => {
  ({ db } = await import('../server/db.ts'));
  ({ syncCareEvents } = await import('../server/care.ts'));
});
after(() => { try { db.close(); } catch { /* */ } fs.rmSync(dir, { recursive: true, force: true }); });

test('a dose becomes an alert only after 60 minutes, and only once', () => {
  addPatient('p1');
  addMed('m1', 'p1', { times: ['08:00', '20:00'], freq: 'twiceDaily', taken: [2, 2, 0], total: 20 });
  syncCareEvents('p1', at(8, 59));
  assert.equal(events('p1').filter(e => e.kind === 'missed').length, 0, 'inside the grace period');
  syncCareEvents('p1', at(9, 0));
  syncCareEvents('p1', at(9, 30));
  const missed = events('p1').filter(e => e.kind === 'missed');
  assert.equal(missed.length, 1);
  assert.deepEqual(JSON.parse(missed[0].data).time, '08:00');
});

test('the daily summary appears at 21:00, once, with the right counts', () => {
  syncCareEvents('p1', at(20, 59));
  assert.equal(events('p1').filter(e => e.kind === 'daily').length, 0);
  syncCareEvents('p1', at(21, 0));
  syncCareEvents('p1', at(22, 15));
  const daily = events('p1').filter(e => e.kind === 'daily');
  assert.equal(daily.length, 1);
  const d = JSON.parse(daily[0].data);
  assert.deepEqual([d.taken, d.total, d.missed], [0, 2, 2]); // at 21:00 the 20:00 dose is exactly 60 min late -> missed too
});

test('medicine running out (under 3 days, before the course ends) warns once', () => {
  addPatient('p2');
  addMed('m2', 'p2', { times: ['09:00'], freq: 'onceDaily', taken: [1, 1, 0], total: 4 }); // 2 left, 8 course days left
  syncCareEvents('p2', at(8));
  syncCareEvents('p2', at(8, 30));
  const refill = events('p2').filter(e => e.kind === 'refill');
  assert.equal(refill.length, 1);
  assert.equal(JSON.parse(refill[0].data).days, 2);
  // enough pills for the rest of the course -> no warning
  addPatient('p3');
  addMed('m3', 'p3', { times: ['09:00'], freq: 'onceDaily', taken: [1, 1, 0], total: 10 });
  syncCareEvents('p3', at(8));
  assert.equal(events('p3').filter(e => e.kind === 'refill').length, 0);
});

test('21:00 summary counts only doses already due; the 22:00 dose is "next", not missed', () => {
  addPatient('p4');
  addMed('m4', 'p4', { times: ['08:00', '14:00', '22:00'], freq: 'thriceDaily', taken: [3, 3, 2], total: 30 });
  syncCareEvents('p4', at(21, 0));
  const daily = events('p4').filter(e => e.kind === 'daily');
  assert.equal(daily.length, 1);
  const d = JSON.parse(daily[0].data);
  assert.deepEqual([d.taken, d.total, d.missed, d.next], [2, 2, 0, '22:00']);
});
