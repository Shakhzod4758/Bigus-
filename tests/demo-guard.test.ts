// Demo site (BIGUS_DEMO=1): a one-click doctor/admin must not be able to change SHARED data —
// no new staff / admins, no pharmacy edits or deletes, no uploads, no video edits, no settings.
// Working with a patient (what a judge should try) still works.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, client, ADMIN, type TestServer } from './helpers.ts';

let demo: TestServer, normal: TestServer;
let callDemo: ReturnType<typeof client>, callNormal: ReturnType<typeof client>;
let tDemo: string, tNormal: string;

before(async () => {
  [demo, normal] = await Promise.all([startServer({ BIGUS_DEMO: '1' }), startServer()]);
  callDemo = client(demo.base); callNormal = client(normal.base);
  tDemo = (await callDemo('POST', '/api/auth/staff', null, ADMIN)).body.token;
  tNormal = (await callNormal('POST', '/api/auth/staff', null, ADMIN)).body.token;
  assert.ok(tDemo && tNormal);
});
after(async () => { await demo?.stop(); await normal?.stop(); });

const STAFF = { email: 'yangi@evil.uz', name: 'Yangi Admin', password: 'parol12345', role: 'admin' };
const PHARMACY = { name: 'Test apteka', address: 'Toshkent', lat: 41.3, lng: 69.2 };

test('demo: shared data is read-only for the one-click admin', async () => {
  const tries: [string, string, any][] = [
    ['POST', '/api/admin/staff', STAFF],
    ['DELETE', '/api/admin/staff/any-id', undefined],
    ['POST', '/api/admin/pharmacies', PHARMACY],
    ['PUT', '/api/admin/pharmacies/any-id', PHARMACY],
    ['DELETE', '/api/admin/pharmacies/any-id', undefined],
    ['POST', '/api/admin/pharmacies/any-id/drugs', { name: 'X', price: 1 }],
    ['DELETE', '/api/admin/pharmacies/any-id/drugs/d1', undefined],
    ['POST', '/api/admin/upload', {}],
    ['POST', '/api/admin/videos', { title: 'x', url: 'https://example.com' }],
    ['DELETE', '/api/admin/videos/any-id', undefined],
    ['PUT', '/api/admin/settings/yandex-key', { key: 'x' }],
    ['POST', '/api/admin/password', { currentPassword: ADMIN.password, newPassword: 'boshqa12345' }],
  ];
  for (const [m, url, body] of tries) {
    const r = await callDemo(m, url, tDemo, body);
    assert.equal(r.status, 403, `${m} ${url} -> ${r.status} ${r.text}`);
    assert.equal(r.body.error, 'demo-readonly');
  }
  // reading still works
  assert.equal((await callDemo('GET', '/api/admin/staff', tDemo)).status, 200);
  assert.equal((await callDemo('GET', '/api/pharmacies', null)).status, 200);
  // nobody was created
  assert.ok(!(await callDemo('GET', '/api/admin/staff', tDemo)).text.includes(STAFF.email));
});

test('demo: working with a patient still works (prescribe, edit, view)', async () => {
  const p = await callDemo('POST', '/api/auth/patient', null, { lastName: 'Demo', firstName: 'Hakam', fatherName: 'Botirovich', birthDate: '1960-01-01', pin: '123456' });
  assert.equal(p.status, 200, p.text);
  const id = p.body.user.id;
  const med = await callDemo('POST', `/api/admin/patients/${id}/medications`, tDemo, { name: 'Amlodipin', dosage: '5 mg', frequencyKey: 'onceDaily', durationDays: 7, scheduledTimes: ['09:00'] });
  assert.equal(med.status, 200, med.text);
  assert.equal((await callDemo('PATCH', `/api/admin/patients/${id}`, tDemo, { doctorNote: 'Demo eslatma' })).status, 200);
  assert.equal((await callDemo('GET', `/api/admin/patients/${id}`, tDemo)).status, 200);
});

test('outside the demo the admin still manages staff as before', async () => {
  const r = await callNormal('POST', '/api/admin/staff', tNormal, STAFF);
  assert.equal(r.status, 200, r.text);
});
