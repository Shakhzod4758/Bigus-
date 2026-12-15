// "Yaqinlar nazorati" API: connecting with a code, who can see whom, and the guess limits.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, client, ADMIN, type TestServer } from './helpers.ts';
import { dayKeyTz } from '../src/lib/care.ts';

let srv: TestServer;
let call: ReturnType<typeof client>;
let admin: string;
const pat: Record<'A' | 'B', { token: string; id: string }> = {} as any;
const care: Record<'C1' | 'C2', { token: string; id: string }> = {} as any;

const SECRET_NOTE = 'MAXFIY-SHIFOKOR-ESLATMASI';
const SECRET_MSG = 'MAXFIY-BEMOR-XABARI';

async function newPatient(first: string) {
  const r = await call('POST', '/api/auth/patient', null, { lastName: 'Testov', firstName: first, fatherName: 'Testovich', birthDate: '1950-03-04', pin: '123456' });
  assert.equal(r.status, 200, r.text);
  return { token: r.body.token, id: r.body.user.id };
}

async function assignMed(patientId: string) {
  const r = await call('POST', `/api/admin/patients/${patientId}/medications`, admin,
    { name: 'Amlodipin', dosage: '5 mg', frequencyKey: 'twiceDaily', durationDays: 10, scheduledTimes: ['08:00', '20:00'], instructions: 'Ovqatdan keyin' });
  assert.equal(r.status, 200, r.text);
}

async function invite(patientToken: string) {
  const r = await call('POST', '/api/me/caregivers/invite', patientToken, {});
  assert.equal(r.status, 200, r.text);
  assert.match(r.body.code, /^\d{6}$/);
  return r.body.code as string;
}

before(async () => {
  srv = await startServer();
  call = client(srv.base);
  const a = await call('POST', '/api/auth/staff', null, ADMIN);
  assert.equal(a.status, 200, a.text);
  admin = a.body.token;
  pat.A = await newPatient('Anvar');
  pat.B = await newPatient('Botir');
  await assignMed(pat.A.id);
  await assignMed(pat.B.id);
  // private things a relative must never receive
  assert.equal((await call('PATCH', `/api/admin/patients/${pat.A.id}`, admin, { doctorNote: SECRET_NOTE })).status, 200);
  assert.equal((await call('POST', '/api/reports', pat.A.token, { text: SECRET_MSG, severity: 'mild' })).status, 200);

  const r1 = await call('POST', '/api/care/register', null, { name: 'Dilnoza', phone: '90 123 45 67', password: 'parol123' });
  assert.equal(r1.status, 200, r1.text);
  care.C1 = { token: r1.body.token, id: r1.body.caregiver.id };
  const r2 = await call('POST', '/api/care/register', null, { name: 'Begona', phone: '+998 91 000 00 00', password: 'parol456' });
  assert.equal(r2.status, 200, r2.text);
  care.C2 = { token: r2.body.token, id: r2.body.caregiver.id };
});

after(async () => { await srv?.stop(); });

test('registration: phone is normalised, duplicates and weak passwords are refused', async () => {
  const me = await call('GET', '/api/care/me', care.C1.token);
  assert.equal(me.status, 200);
  assert.equal(me.body.caregiver.phone, '998901234567');
  assert.deepEqual(me.body.patients, []);
  assert.equal((await call('POST', '/api/care/register', null, { name: 'Takror', phone: '+998901234567', password: 'parol999' })).body.error, 'phone-taken');
  assert.equal((await call('POST', '/api/care/register', null, { name: 'Zaif', phone: '933334455', password: '123' })).body.error, 'weak-password');
  assert.equal((await call('POST', '/api/care/register', null, { name: 'Xato', phone: '12', password: 'parol123' })).body.error, 'bad-phone');
});

test('login works with any phone spelling; a wrong password is refused', async () => {
  assert.equal((await call('POST', '/api/care/login', null, { phone: '901234567', password: 'notogri' })).status, 401);
  const ok = await call('POST', '/api/care/login', null, { phone: '+998 (90) 123-45-67', password: 'parol123' });
  assert.equal(ok.status, 200, ok.text);
  assert.ok(ok.body.token);
});

test('connecting with the code: works once, then the code is gone', async () => {
  const code = await invite(pat.A.token);
  const r = await call('POST', '/api/care/link', care.C1.token, { code, relation: 'daughter' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.patient.id, pat.A.id);
  assert.equal(r.body.patient.relation, 'daughter');
  assert.ok(['ok', 'due', 'missed', 'none'].includes(r.body.patient.today.status));
  // one-time: the same code does not work for anybody else
  const again = await call('POST', '/api/care/link', care.C2.token, { code, relation: 'son' });
  assert.equal(again.status, 400);
  assert.equal(again.body.error, 'bad-code');
  // the patient sees the relative in "Mening yaqinlarim"
  const mine = await call('GET', '/api/me/caregivers', pat.A.token);
  assert.equal(mine.body.caregivers.length, 1);
  assert.equal(mine.body.caregivers[0].name, 'Dilnoza');
  assert.equal(mine.body.caregivers[0].relation, 'daughter');
});

test('a relative sees the medicines, but never the doctor note or the messages to the doctor', async () => {
  const r = await call('GET', `/api/care/patients/${pat.A.id}`, care.C1.token);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.meds.length, 1);
  assert.equal(r.body.meds[0].customName, 'Amlodipin');
  assert.equal(r.body.meds[0].instructions, 'Ovqatdan keyin');
  assert.ok(!r.text.includes(SECRET_NOTE), 'doctor note leaked');
  assert.ok(!r.text.includes(SECRET_MSG), 'message to doctor leaked');
  assert.ok(!('doctorNote' in r.body.patient) && !('reports' in r.body));
  const list = await call('GET', '/api/care/me', care.C1.token);
  assert.ok(!list.text.includes(SECRET_NOTE) && !list.text.includes(SECRET_MSG));
});

test('a relative cannot open a patient they are not linked to (id swap)', async () => {
  assert.equal((await call('GET', `/api/care/patients/${pat.B.id}`, care.C1.token)).status, 404);
  assert.equal((await call('GET', `/api/care/patients/${pat.A.id}`, care.C2.token)).status, 404);
  assert.equal((await call('GET', '/api/care/patients/does-not-exist', care.C1.token)).status, 404);
  const me = await call('GET', '/api/care/me', care.C1.token);
  assert.deepEqual(me.body.patients.map((p: any) => p.id), [pat.A.id]);
  assert.ok(!me.text.includes(pat.B.id));
});

test('sessions do not cross: patient token is not a caregiver token and back', async () => {
  assert.equal((await call('GET', '/api/care/me', pat.A.token)).status, 401);
  assert.equal((await call('GET', '/api/me', care.C1.token)).status, 401);
  assert.equal((await call('GET', '/api/admin/patients', care.C1.token)).status, 401);
  assert.equal((await call('GET', '/api/care/me', null)).status, 401);
});

test('an expired code does not work', async () => {
  const code = await invite(pat.B.token);
  srv.db().prepare('UPDATE care_invites SET expires_at = ?').run(Date.now() - 1000);
  const r = await call('POST', '/api/care/link', care.C2.token, { code, relation: 'son' });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'bad-code');
});

test('a new code replaces the previous one', async () => {
  const first = await invite(pat.B.token);
  const second = await invite(pat.B.token);
  if (first !== second) {
    assert.equal((await call('POST', '/api/care/link', care.C2.token, { code: first, relation: 'son' })).body.error, 'bad-code');
  }
  const ok = await call('POST', '/api/care/link', care.C2.token, { code: second, relation: 'son' });
  assert.equal(ok.status, 200, ok.text);
  assert.equal((await call('GET', `/api/care/patients/${pat.B.id}`, care.C2.token)).status, 200);
});

test('after the patient removes the relative, access ends at once', async () => {
  const mine = await call('GET', '/api/me/caregivers', pat.A.token);
  const linkId = mine.body.caregivers[0].linkId;
  // another patient cannot remove it
  assert.equal((await call('DELETE', `/api/me/caregivers/${linkId}`, pat.B.token)).status, 404);
  assert.equal((await call('DELETE', `/api/me/caregivers/${linkId}`, pat.A.token)).status, 200);
  assert.equal((await call('GET', `/api/care/patients/${pat.A.id}`, care.C1.token)).status, 404);
  assert.deepEqual((await call('GET', '/api/care/me', care.C1.token)).body.patients, []);
  assert.deepEqual((await call('GET', '/api/me/caregivers', pat.A.token)).body.caregivers, []);
});

test('the relative can stop following by themselves', async () => {
  assert.equal((await call('DELETE', `/api/care/patients/${pat.B.id}`, care.C2.token)).status, 200);
  assert.equal((await call('GET', `/api/care/patients/${pat.B.id}`, care.C2.token)).status, 404);
});

test('admin «Nazoratchilar»: staff ends a relative\'s access; journal records who did it', async () => {
  // C1 follows A again, and leaves an "alerts read" mark that must go with the link
  const code = await invite(pat.A.token);
  assert.equal((await call('POST', '/api/care/link', care.C1.token, { code, relation: 'daughter' })).status, 200);
  assert.equal((await call('POST', `/api/care/patients/${pat.A.id}/alerts/read`, care.C1.token, {})).status, 200);

  const block = await call('GET', `/api/admin/patients/${pat.A.id}/caregivers`, admin);
  assert.equal(block.status, 200, block.text);
  assert.equal(block.body.caregivers.length, 1);
  const c = block.body.caregivers[0];
  assert.equal(c.name, 'Dilnoza');
  assert.equal(c.relation, 'daughter');
  assert.ok(!('password_hash' in c) && !JSON.stringify(block.body).includes('scrypt$'), 'no password hash leaves the server');

  // only staff may call it, and only for the right patient
  assert.equal((await call('GET', `/api/admin/patients/${pat.A.id}/caregivers`, pat.A.token)).status, 401);
  assert.equal((await call('DELETE', `/api/admin/patients/${pat.A.id}/caregivers/${c.linkId}`, care.C1.token)).status, 401);
  assert.equal((await call('DELETE', `/api/admin/patients/${pat.B.id}/caregivers/${c.linkId}`, admin)).status, 404);
  assert.equal((await call('GET', `/api/care/patients/${pat.A.id}`, care.C1.token)).status, 200, 'still linked');

  assert.equal((await call('DELETE', `/api/admin/patients/${pat.A.id}/caregivers/${c.linkId}`, admin)).status, 200);
  assert.equal((await call('GET', `/api/care/patients/${pat.A.id}`, care.C1.token)).status, 404, 'access ends at once');
  assert.equal((await call('POST', `/api/care/patients/${pat.A.id}/nudge`, care.C1.token, {})).status, 404);
  assert.deepEqual((await call('GET', '/api/me/caregivers', pat.A.token)).body.caregivers, []);
  assert.equal(srv.db().prepare('SELECT COUNT(*) n FROM care_reads WHERE caregiver_id = ? AND patient_id = ?').get(care.C1.id, pat.A.id)!.n, 0);

  const after = await call('GET', `/api/admin/patients/${pat.A.id}/caregivers`, admin);
  assert.equal(after.body.caregivers.length, 0);
  const top = after.body.journal[0];
  assert.equal(top.action, 'care-unlink');
  assert.match(top.details, /Dilnoza .* xodim uzdi$/);
  assert.ok(top.who, 'the staff member is named');
  assert.ok(after.body.journal.some((j: any) => j.action === 'care-link'), 'the earlier connection is in the journal too');
});

test('bad input is refused', async () => {
  const code = await invite(pat.A.token);
  assert.equal((await call('POST', '/api/care/link', care.C1.token, { code, relation: 'boss' })).body.error, 'bad-relation');
  assert.equal((await call('POST', '/api/care/link', care.C1.token, { code: '12ab56', relation: 'son' })).body.error, 'bad-code');
});

// Runs last: it uses up this IP's attempts.
test('guessing codes is cut off', async () => {
  let blocked = false;
  for (let i = 0; i < 12 && !blocked; i++) {
    const r = await call('POST', '/api/care/link', care.C2.token, { code: String(100000 + i), relation: 'son' });
    if (r.status === 429) blocked = true;
    else assert.equal(r.body.error, 'bad-code');
  }
  assert.ok(blocked, 'expected 429 after repeated wrong codes');
});
