// server/.env CARE_DAILY_SUMMARY_AT moves the daily summary for a Telegram rehearsal.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { todayStr } from './helpers.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bigus-summary-at-'));
process.env.BIGUS_DATA_DIR = dir;
process.env.TZ = 'Asia/Tashkent';
process.env.TELEGRAM_BOT_TOKEN = '';
process.env.CARE_DAILY_SUMMARY_AT = '15:00';

let db: any, syncCareEvents: (id: string, at?: Date) => number[];
const at = (h: number, m = 0) => { const d = new Date(); d.setHours(h, m, 0, 0); return d; };

before(async () => {
  ({ db } = await import('../server/db.ts'));
  ({ syncCareEvents } = await import('../server/care.ts'));
});
after(() => { try { db.close(); } catch { /* */ } fs.rmSync(dir, { recursive: true, force: true }); });

test('summary comes at the time from server/.env, once a day', () => {
  db.prepare(`INSERT INTO patients(id, last_name, first_name, father_name, birth_date, identity_hash, created_at)
    VALUES ('s1', 'Karimova', 'Saodat', 'Botirovna', '1952-05-06', 'h-s1', ?)`).run(Date.now());
  const start = new Date(); start.setDate(start.getDate() - 2);
  db.prepare(`INSERT INTO medications(id, patient_id, name, dosage, frequency_key, duration_days, start_date, pills_taken, total_pills, scheduled_times, history, created_at)
    VALUES ('sm', 's1', 'Amlodipin', '5 mg', 'twiceDaily', 10, ?, '[2,2,1]', 20, '["08:00","20:00"]', '[]', ?)`).run(todayStr(start), Date.now());
  const daily = () => (db.prepare(`SELECT data FROM care_events WHERE patient_id = 's1' AND kind = 'daily'`).all() as any[]);
  syncCareEvents('s1', at(14, 59));
  assert.equal(daily().length, 0);
  syncCareEvents('s1', at(15, 0));
  syncCareEvents('s1', at(21, 0));
  assert.equal(daily().length, 1);
  const d = JSON.parse(daily()[0].data);
  assert.deepEqual([d.taken, d.total, d.missed, d.next], [1, 1, 0, '20:00']);   // 20:00 not due yet: never "missed"
});
