// 3-bosqich: the admin "Nazoratchilar" block (server/care.ts → careAdminData) on a throw-away
// database: who is linked, 7-day counts, the per-patient journal (new rows by patient_id, old
// rows by the patient's name), and that a revoked link disappears at once.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bigus-care-admin-'));
process.env.BIGUS_DATA_DIR = dir;
process.env.TZ = 'Asia/Tashkent';
process.env.TELEGRAM_BOT_TOKEN = '';

let db: any, careAdminData: (id: string) => any, audit: (...a: any[]) => void, careTelegramText: any, nudgeTelegramText: any;

function addPatient(id: string, first: string) {
  db.prepare(`INSERT INTO patients(id, last_name, first_name, father_name, birth_date, identity_hash, created_at)
    VALUES (?, 'Karimova', ?, 'Botirovna', '1952-05-06', ?, ?)`).run(id, first, 'h-' + id, Date.now());
}
function addCaregiver(id: string, name: string, phone: string) {
  db.prepare(`INSERT INTO caregivers(id, name, phone, password_hash, created_at) VALUES (?, ?, ?, 'x', ?)`).run(id, name, phone, Date.now());
}
function link(id: string, patientId: string, caregiverId: string, relation: string) {
  db.prepare('INSERT INTO care_links(id, patient_id, caregiver_id, relation, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, patientId, caregiverId, relation, Date.now());
}

before(async () => {
  ({ db } = await import('../server/db.ts'));
  ({ careAdminData, careTelegramText, nudgeTelegramText } = await import('../server/care.ts'));
  ({ audit } = await import('../server/auth.ts'));
});
after(() => { try { db.close(); } catch { /* */ } fs.rmSync(dir, { recursive: true, force: true }); });

test('caregivers list: relation, formatted phone, 7-day nudges and doses given', () => {
  addPatient('a1', 'Saodat');
  addCaregiver('c1', 'Dilnoza', '998901234567');
  link('l1', 'a1', 'c1', 'daughter');
  db.prepare(`INSERT INTO care_nudges(id, patient_id, caregiver_id, med_id, med_name, created_at, seen_at) VALUES
    ('n1','a1','c1','m','Amlodipin',?,?), ('n2','a1','c1','m','Amlodipin',?,NULL), ('n3','a1','c1','m','Amlodipin',?,NULL)`)
    .run(Date.now(), Date.now(), Date.now(), Date.now() - 8 * 86400_000);   // n3 is older than a week
  audit(null, 'care-dose', 'Karimova Saodat: Amlodipin', { patientId: 'a1', caregiverId: 'c1' });

  const d = careAdminData('a1');
  assert.equal(d.caregivers.length, 1);
  const c = d.caregivers[0];
  assert.equal(c.relation, 'daughter');
  assert.equal(c.name, 'Dilnoza');
  assert.notEqual(c.phone, '998901234567', 'phone is shown formatted');
  assert.equal(c.telegramLinked, false);
  assert.deepEqual([c.nudges7d, c.nudgesSeen7d, c.gave7d], [2, 1, 1]);
});

test('journal: only this patient — by patient_id, and old rows by name; other patients stay out', () => {
  addPatient('a2', 'Zebo');
  audit(null, 'care-link', 'Karimova Zebo: someone', { patientId: 'a2' });
  audit(null, 'care-link', 'Karimova Saodat: Dilnoza (Qizi)');          // old row, no patient_id
  audit(null, 'care-link', 'Karimova Saodat ← Dilnoza (Qizi)');        // old row, other separator
  audit(null, 'care-link', 'Karimova Saodatxon: boshqa bemor');         // same start, different patient
  audit(null, 'login', 'Karimova Saodat', { patientId: 'a1' });          // not a care action
  const j = careAdminData('a1').journal;
  const details = j.map((r: any) => r.details);
  assert.ok(details.includes('Karimova Saodat: Amlodipin'));
  assert.ok(details.includes('Karimova Saodat: Dilnoza (Qizi)'));
  assert.ok(details.includes('Karimova Saodat ← Dilnoza (Qizi)'));
  assert.ok(!details.some((s: string) => s.includes('Saodatxon')), 'a longer name is another patient');
  assert.ok(!details.some((s: string) => s.includes('Zebo')));
  assert.ok(!j.some((r: any) => r.action === 'login'));
  assert.equal(j[0].id > j[j.length - 1].id, true, 'newest first');
});

test('revoking a link removes the caregiver from the block at once', () => {
  db.prepare('DELETE FROM care_links WHERE id = ?').run('l1');
  assert.equal(careAdminData('a1').caregivers.length, 0);
});

test('unknown patient is a 404', () => {
  assert.throws(() => careAdminData('nope'), (e: any) => e.status === 404 || /not-found/.test(String(e.message ?? e.code)));
});

test('Telegram texts: relation word, 21:00 summary with the next dose, names are escaped', () => {
  const mom = { first_name: 'Saodat', father_name: 'Botirovna' };
  assert.equal(careTelegramText(mom, 'daughter', 'daily', { taken: 2, total: 2, missed: 0, next: '22:00' }),
    '🔔 <b>BIGUS · Yaqinlar nazorati</b>\nOnangiz bugungi 2 dozaning 2 tasini ichdi ✅ · keyingisi 22:00 da');
  assert.match(careTelegramText(mom, 'spouse', 'missed', { med: 'Amlodipin', time: '08:00' }), /Turmush o'rtog'ingiz 08:00 dagi Amlodipin/);
  assert.match(careTelegramText(mom, 'other', 'missed', { med: 'A<b>', time: '08:00' }), /Saodat 08:00 dagi A&lt;b&gt;/);
  assert.equal(nudgeTelegramText('son', 'Jasur <x>', 'Amlodipin', '20:00'),
    "🔔 <b>O'g'lingiz Jasur &lt;x&gt; eslatyapti</b>: Amlodipin ichish vaqti (20:00)");
});
