// "Yaqinlar nazorati", stage 2: what a relative can DO — "Ichirdim", "Eslatish" — and the alerts.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, client, ADMIN, todayStr, type TestServer } from './helpers.ts';
import { zonedNow } from '../src/lib/care.ts';

let srv: TestServer;
let call: ReturnType<typeof client>;
let admin: string;
let patient: { token: string; id: string };
let other: { token: string; id: string };
let care: string;      // linked to `patient`
let stranger: string;  // linked to nobody
let medId: string;

const addDays = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return todayStr(d); };

async function newPatient(first: string) {
  const r = await call('POST', '/api/auth/patient', null, { lastName: 'Karimova', firstName: first, fatherName: 'Botirovna', birthDate: '1952-05-06', pin: '123456' });
  assert.equal(r.status, 200, r.text);
  return { token: r.body.token, id: r.body.user.id };
}
async function assign(patientId: string, extra: any = {}) {
  const r = await call('POST', `/api/admin/patients/${patientId}/medications`, admin,
    { name: 'Amlodipin', dosage: '5 mg', frequencyKey: 'twiceDaily', durationDays: 10, scheduledTimes: ['08:00', '20:00'], ...extra });
  assert.equal(r.status, 200, r.text);
  return r.body.med.id as string;
}
async function register(name: string, phone: string) {
  const r = await call('POST', '/api/care/register', null, { name, phone, password: 'parol123' });
  assert.equal(r.status, 200, r.text);
  return r.body.token as string;
}
const medOf = async (id: string) => (await call('GET', `/api/care/patients/${patient.id}`, care)).body.meds.find((m: any) => m.id === id);

before(async () => {
  srv = await startServer();
  call = client(srv.base);
  admin = (await call('POST', '/api/auth/staff', null, ADMIN)).body.token;
  patient = await newPatient('Saodat');
  other = await newPatient('Zulfiya');
  medId = await assign(patient.id);
  await assign(other.id);
  care = await register('Dilnoza', '901112233');
  stranger = await register('Begona', '901112244');
  const code = (await call('POST', '/api/me/caregivers/invite', patient.token, {})).body.code;
  assert.equal((await call('POST', '/api/care/link', care, { code, relation: 'daughter' })).status, 200);
});
after(async () => { await srv?.stop(); });

// ---------------------------------------------------------------- "Ichirdim"
test('"Ichirdim": recorded as caregiver, counts for adherence, gives no coins, goes to the audit log', async () => {
  const coinsBefore = (await call('GET', '/api/me', patient.token)).body.user.hCoins;
  const r = await call('POST', `/api/care/patients/${patient.id}/doses`, care, { medId });
  assert.equal(r.status, 200, r.text);
  const m = await medOf(medId);
  const last = m.history.at(-1);
  assert.equal(last.method, 'caregiver');
  assert.equal(m.pillsTaken.reduce((a: number, b: number) => a + b, 0), 1);
  assert.equal((await call('GET', '/api/me', patient.token)).body.user.hCoins, coinsBefore, 'no coins for a relative\'s dose');
  const log = (await call('GET', '/api/admin/audit', admin)).body;
  assert.ok(log.some((e: any) => e.action === 'care-dose' && /Amlodipin/.test(e.details) && /Dilnoza/.test(e.staffName)), 'audit entry');
});

test('"Ichirdim": the day cannot be over-filled', async () => {
  assert.equal((await call('POST', `/api/care/patients/${patient.id}/doses`, care, { medId })).status, 200); // 2nd of 2
  const third = await call('POST', `/api/care/patients/${patient.id}/doses`, care, { medId });
  assert.equal(third.status, 400);
  assert.equal(third.body.error, 'already-taken');
});

test('"Ichirdim": only today — a course that starts tomorrow, a stopped course', async () => {
  const future = await assign(patient.id, { name: 'Ertangi', startDate: addDays(1) });
  assert.equal((await call('POST', `/api/care/patients/${patient.id}/doses`, care, { medId: future })).body.error, 'not-today');
  const stopped = await assign(patient.id, { name: "To'xtatilgan" });
  assert.equal((await call('PATCH', `/api/admin/medications/${stopped}`, admin, { status: 'stopped' })).status, 200);
  assert.equal((await call('POST', `/api/care/patients/${patient.id}/doses`, care, { medId: stopped })).body.error, 'course-stopped');
});

test('"Ichirdim": not for a patient you are not linked to, nor for another patient\'s medicine', async () => {
  const otherMed = (await call('GET', '/api/me', other.token)).body.meds[0].id;
  assert.equal((await call('POST', `/api/care/patients/${other.id}/doses`, care, { medId: otherMed })).status, 404);
  assert.equal((await call('POST', `/api/care/patients/${patient.id}/doses`, stranger, { medId })).status, 404);
  // own patient's id + someone else's medicine id
  assert.equal((await call('POST', `/api/care/patients/${patient.id}/doses`, care, { medId: otherMed })).status, 404);
  assert.equal((await call('POST', `/api/care/patients/${patient.id}/doses`, patient.token, { medId })).status, 401);
});

test('the patient\'s own marking still works and still earns coins', async () => {
  const fresh = await assign(patient.id, { name: 'Metformin' });
  const before = (await call('GET', '/api/me', patient.token)).body.user.hCoins;
  const r = await call('POST', '/api/doses', patient.token, { medId: fresh, method: 'camera' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.reward, 25);
  assert.equal(r.body.user.hCoins, before + 25);
});

// ---------------------------------------------------------------- alerts
test('alerts: a dose missed by over an hour shows as unread at once, is read once opened, resolves when taken', async (t) => {
  const z = zonedNow('Asia/Tashkent');                 // the server works in the patient's time
  if (z.getHours() < 2) return t.skip('too early in Tashkent for a dose 2 hours ago');
  const time = `${String(z.getHours() - 2).padStart(2, '0')}:00`;
  const y = new Date(z); y.setDate(y.getDate() - 1);   // started yesterday, so today's dose counts
  const kap = await assign(patient.id, { name: 'Kaptopril', frequencyKey: 'onceDaily', scheduledTimes: [time], startDate: todayStr(y) });

  const me = await call('GET', '/api/care/me', care);
  assert.ok(me.body.patients[0].unread >= 1, 'red badge count');
  const det = await call('GET', `/api/care/patients/${patient.id}`, care);
  const mine = det.body.alerts.filter((a: any) => a.kind === 'missed' && a.data.med === 'Kaptopril');
  assert.equal(mine.length, 1);
  assert.equal(mine[0].unread, true);
  assert.equal(mine[0].data.time, time);
  assert.equal(mine[0].resolved, false);

  // a relative of nobody cannot touch it
  assert.equal((await call('POST', `/api/care/patients/${patient.id}/alerts/read`, stranger, {})).status, 404);
  assert.equal((await call('POST', `/api/care/patients/${patient.id}/alerts/read`, care, {})).status, 200);
  assert.equal((await call('GET', '/api/care/me', care)).body.patients[0].unread, 0);

  // the patient takes it late -> "keyin ichildi"; polling again never duplicates the alert
  assert.equal((await call('POST', '/api/doses', patient.token, { medId: kap, method: 'manual' })).status, 200);
  const again = await call('GET', `/api/care/patients/${patient.id}`, care);
  const after = again.body.alerts.filter((a: any) => a.kind === 'missed' && a.data.med === 'Kaptopril');
  assert.equal(after.length, 1);
  assert.equal(after[0].resolved, true);
  assert.equal(after[0].unread, false);
});

// ---------------------------------------------------------------- "Eslatish"
test('"Eslatish": the patient gets it, seeing it flips "Yuborildi" to "Ko\'rildi", limits, audit', async () => {
  const med = await assign(patient.id, { name: 'Lizinopril', frequencyKey: 'onceDaily', scheduledTimes: ['23:59'] });
  const r = await call('POST', `/api/care/patients/${patient.id}/nudge`, care, { medId: med });
  assert.equal(r.status, 200, r.text);

  const inbox = await call('GET', '/api/me/nudges', patient.token);
  assert.equal(inbox.body.nudges.length, 1);
  assert.equal(inbox.body.watched, true, 'a relative is connected -> the app polls every 2 s');
  const n = inbox.body.nudges[0];
  assert.deepEqual([n.fromName, n.relation, n.medName, n.time], ['Dilnoza', 'daughter', 'Lizinopril', '23:59']);
  const otherInbox = await call('GET', '/api/me/nudges', other.token);
  assert.equal(otherInbox.body.nudges.length, 0, 'another patient does not get it');
  assert.equal(otherInbox.body.watched, false, 'nobody follows them -> slow polling');
  // a code handed out = someone may connect any moment -> fast checks already
  assert.equal((await call('POST', '/api/me/caregivers/invite', other.token, {})).status, 200);
  assert.equal((await call('GET', '/api/me/nudges', other.token)).body.watched, true, 'live code -> fast polling');
  assert.equal((await call('DELETE', '/api/me/caregivers/invite', other.token)).status, 200);
  assert.equal((await call('GET', '/api/me/nudges', other.token)).body.watched, false, 'code cancelled -> slow again');

  let det = await call('GET', `/api/care/patients/${patient.id}`, care);
  assert.equal(det.body.nudges.at(-1).seenAt, null, '"Yuborildi"');
  assert.equal((await call('POST', `/api/me/nudges/${n.id}/seen`, other.token, {})).status, 404, 'not someone else\'s');
  assert.equal((await call('POST', `/api/me/nudges/${n.id}/seen`, patient.token, {})).status, 200);
  det = await call('GET', `/api/care/patients/${patient.id}`, care);
  assert.ok(det.body.nudges.at(-1).seenAt > 0, '"Ko\'rildi ✓"');
  assert.equal((await call('GET', '/api/me/nudges', patient.token)).body.nudges.length, 0);

  // no spam: a short gap, and at most 3 a day
  assert.equal((await call('POST', `/api/care/patients/${patient.id}/nudge`, care, { medId: med })).body.error, 'nudge-wait');
  const back = () => srv.db().prepare('UPDATE care_nudges SET created_at = created_at - 600000').run();
  back(); assert.equal((await call('POST', `/api/care/patients/${patient.id}/nudge`, care, { medId: med })).status, 200);
  back(); assert.equal((await call('POST', `/api/care/patients/${patient.id}/nudge`, care, { medId: med })).status, 200);
  back(); assert.equal((await call('POST', `/api/care/patients/${patient.id}/nudge`, care, { medId: med })).body.error, 'nudge-limit');

  // only for linked patients
  assert.equal((await call('POST', `/api/care/patients/${patient.id}/nudge`, stranger, { medId: med })).status, 404);
  const log = (await call('GET', '/api/admin/audit', admin)).body;
  assert.ok(log.some((e: any) => e.action === 'care-nudge' && /Lizinopril/.test(e.details)), 'audit entry');
});
