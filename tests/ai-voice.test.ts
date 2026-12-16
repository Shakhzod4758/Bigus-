// BIGUS AI actions + voice, against mocked Claude and ElevenLabs (tests/mock-apis.ts).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, client, ADMIN, todayStr, type TestServer } from './helpers.ts';
import { startMocks } from './mock-apis.ts';

let mocks: Awaited<ReturnType<typeof startMocks>>;
let srv: TestServer, off: TestServer;        // with keys / with no keys at all
let call: ReturnType<typeof client>, callOff: ReturnType<typeof client>;
let admin: string;
let A: { token: string; id: string }, B: { token: string; id: string };
let amlo: string, bMed: string;

const addDays = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return todayStr(d); };
async function patient(c: typeof call, first: string) {
  const r = await c('POST', '/api/auth/patient', null, { lastName: 'Ovozov', firstName: first, fatherName: 'Botirovich', birthDate: '1950-01-02', pin: '123456' });
  assert.equal(r.status, 200, r.text);
  return { token: r.body.token, id: r.body.user.id };
}
async function assign(c: typeof call, tok: string, pid: string, extra: any = {}) {
  const r = await c('POST', `/api/admin/patients/${pid}/medications`, tok,
    { name: 'Amlodipin', dosage: '5 mg', frequencyKey: 'twiceDaily', durationDays: 10, scheduledTimes: ['08:00', '20:00'], ...extra });
  assert.equal(r.status, 200, r.text);
  return r.body.med.id as string;
}
const takenToday = async (tok: string, medId: string) => {
  const m = (await call('GET', '/api/me', tok)).body.meds.find((x: any) => x.id === medId);
  return { pills: m.pillsTaken.reduce((a: number, b: number) => a + b, 0), last: m.history.at(-1) };
};
const say = (tok: string, message: string, voice = false) => call('POST', '/api/ai/chat', tok, { message, language: 'uz', history: [], voice });
const audio = (n = 4000) => new Uint8Array(n).fill(7);

before(async () => {
  mocks = await startMocks();
  const keys = {
    ANTHROPIC_API_KEY: 'test-claude-key', ANTHROPIC_BASE_URL: mocks.url,
    ELEVENLABS_API_KEY: 'test-eleven-key', ELEVENLABS_VOICE_ID: 'voice123', ELEVENLABS_BASE_URL: mocks.url,
    VOICE_PER_PATIENT_DAY: '4',
  };
  [srv, off] = await Promise.all([startServer(keys), startServer({ ANTHROPIC_API_KEY: '', ELEVENLABS_API_KEY: '', ELEVENLABS_VOICE_ID: '' })]);
  call = client(srv.base); callOff = client(off.base);
  admin = (await call('POST', '/api/auth/staff', null, ADMIN)).body.token;
  A = await patient(call, 'Anvar');
  B = await patient(call, 'Botir');
  amlo = await assign(call, admin, A.id);
  bMed = await assign(call, admin, B.id);
});
after(async () => { await srv?.stop(); await off?.stop(); await mocks?.close(); });

// ---------------------------------------------------------------- actions
test('mark_dose: proposing writes NOTHING; only the "Ha" button writes (method chat), once', async () => {
  const r = await say(A.token, 'Amlodipin dorimni ichdim');
  assert.equal(r.status, 200, r.text);
  const card = r.body.cards.find((c: any) => c.type === 'confirm');
  assert.ok(card, 'a confirmation card');
  assert.equal(card.kind, 'mark_dose');
  assert.equal(card.med, 'Amlodipin');
  assert.equal((await takenToday(A.token, amlo)).pills, 0, 'nothing written before "Ha"');
  assert.match(r.body.text, /belgilaymanmi/);

  const ok = await call('POST', `/api/ai/actions/${card.actionId}/confirm`, A.token, { language: 'uz' });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.body.card.type, 'done');
  assert.match(ok.body.text, /Belgilandi: Amlodipin/);
  const t = await takenToday(A.token, amlo);
  assert.equal(t.pills, 1);
  assert.equal(t.last.method, 'chat');
  // a double tap cannot write twice
  assert.equal((await call('POST', `/api/ai/actions/${card.actionId}/confirm`, A.token, {})).status, 409);
  assert.equal((await takenToday(A.token, amlo)).pills, 1);
});

test('mark_dose by VOICE, confirmed by saying "ha" (server-side, no model call): method voice', async () => {
  const r = await say(A.token, 'Amlodipin dorimni ichdim', true);
  assert.ok(r.body.cards.some((c: any) => c.type === 'confirm'));
  const calls = mocks.log.claude.length;
  const yes = await say(A.token, 'Ha', true);
  assert.equal(yes.status, 200, yes.text);
  assert.equal(mocks.log.claude.length, calls, '"ha" is handled without the model');
  assert.equal(yes.body.cards[0].type, 'done');
  const t = await takenToday(A.token, amlo);
  assert.equal(t.pills, 2);
  assert.equal(t.last.method, 'voice');
});

test('"yo\'q" cancels; a plain "ha" with nothing pending goes to the model and writes nothing', async () => {
  const med = await assign(call, admin, A.id, { name: 'Metformin' });
  const r = await say(A.token, 'Metformin ichdim');
  assert.ok(r.body.cards.some((c: any) => c.type === 'confirm'));
  const no = await say(A.token, "yo'q");
  assert.equal(no.body.cards[0].type, 'cancelled');
  const yesLater = await say(A.token, 'ha');
  assert.ok(!yesLater.body.cards.some((c: any) => c.type === 'done'));
  assert.equal((await takenToday(A.token, med)).pills, 0);
});

test("mark_dose cannot touch another patient's medicine, nor confirm another patient's proposal", async () => {
  const r = await say(A.token, `OTHER:${bMed}`);
  assert.ok(!r.body.cards.some((c: any) => c.type === 'confirm'), 'no proposal for a foreign medicine');
  assert.equal((await takenToday(B.token, bMed)).pills, 0);
  const own = await say(B.token, 'Amlodipin ichdim');
  const card = own.body.cards.find((c: any) => c.type === 'confirm');
  assert.equal((await call('POST', `/api/ai/actions/${card.actionId}/confirm`, A.token, {})).status, 404);
  assert.equal((await say(A.token, 'ha')).body.cards.some((c: any) => c.type === 'done'), false, "A's 'ha' doesn't confirm B's proposal");
  assert.equal((await takenToday(B.token, bMed)).pills, 0);
});

test("only today's doses: a course starting tomorrow, a finished one (yesterday's), a full day", async () => {
  await assign(call, admin, B.id, { name: 'Ertangi', startDate: addDays(1) });
  await assign(call, admin, B.id, { name: 'Kechagi', startDate: addDays(-12), durationDays: 10 });
  for (const m of ['Ertangi', 'Kechagi']) {
    const r = await say(B.token, `${m} ichdim`);
    assert.ok(!r.body.cards.some((c: any) => c.type === 'confirm'), m);
    assert.match(r.body.text, /not-today/);
  }
  const a = await say(A.token, 'Amlodipin ichdim');           // both of today's Amlodipin doses are taken
  assert.ok(!a.body.cards.some((c: any) => c.type === 'confirm'));
  assert.match(a.body.text, /already-taken/);
});

test('message_doctor: confirmed -> a report the doctor sees; pharmacies and next dose come as cards', async () => {
  const r = await say(A.token, 'Boshim aylanyapti, shifokorga ayt');
  const card = r.body.cards.find((c: any) => c.type === 'confirm');
  assert.equal(card.kind, 'message_doctor');
  const before = (await call('GET', '/api/admin/reports', admin)).body.length;
  assert.equal((await call('POST', `/api/ai/actions/${card.actionId}/confirm`, A.token, {})).body.card.kind, 'message_doctor');
  const reps = (await call('GET', '/api/admin/reports', admin)).body;
  assert.equal(reps.length, before + 1);
  assert.ok(reps.some((x: any) => /Boshim aylanyapti/.test(x.text) && x.severity === 'moderate'));

  const n = await say(A.token, 'Keyingi dorim qachon?');
  assert.ok(n.body.cards.some((c: any) => c.type === 'next_dose'));
  const p = await say(A.token, 'Amlodipin qaysi aptekada bor?');
  assert.equal(p.status, 200);
  assert.ok(Array.isArray(p.body.cards));
});

test('red flags: "Ko\'kragim og\'riyapti" always shows the 103 card — even with AI switched off', async () => {
  const r = await say(A.token, "Ko'kragim og'riyapti");
  assert.ok(r.body.cards.some((c: any) => c.type === 'emergency'));
  const P = await patient(callOff, 'Kalitsiz');
  const offR = await callOff('POST', '/api/ai/chat', P.token, { message: "Ko‘kragim qattiq og‘riyapti", language: 'uz' });
  assert.equal(offR.body.ok, false);
  assert.ok(offR.body.cards.some((c: any) => c.type === 'emergency'));
});

test('the system prompt: rules always; VOICE MODE (short answer) only for spoken questions', async () => {
  await say(A.token, 'Salom');
  const typed = mocks.log.claude.at(-1);
  assert.match(typed.system, /103/);
  assert.match(typed.system, /mark_dose/);
  assert.doesNotMatch(typed.system, /VOICE MODE/);
  assert.equal(typed.max_tokens, 2048);
  assert.deepEqual(typed.tools.sort(), ['find_medicine', 'mark_dose', 'message_doctor', 'next_dose']);
  await say(A.token, 'Salom', true);
  const spoken = mocks.log.claude.at(-1);
  assert.match(spoken.system, /VOICE MODE/);
  assert.match(spoken.system, /at most 250 characters/);
  assert.match(spoken.system, /never guess/);
  assert.equal(spoken.max_tokens, typed.max_tokens, 'voice has the same max_tokens (thinking must not eat the answer)');
  assert.ok(spoken.max_tokens >= 2000);
});

// ---------------------------------------------------------------- voice
test('transcribe: audio goes to ElevenLabs STT (scribe_v2, uz) and the text comes back', async () => {
  const r = await fetch(`${srv.base}/api/ai/transcribe?language=uz`, { method: 'POST', headers: { Authorization: `Bearer ${A.token}`, 'Content-Type': 'audio/webm' }, body: audio() });
  const j = await r.json();
  assert.equal(r.status, 200);
  assert.deepEqual([j.ok, j.text], [true, 'Amlodipin dorimni ichdim']);
  const sent = mocks.log.stt.at(-1)!;
  assert.equal(sent.fields.model_id, 'scribe_v2');
  assert.equal(sent.fields.language_code, 'uz');
  assert.equal(sent.type, 'audio/webm');
  assert.ok(sent.bytes >= 4000);
});

test('speak: TTS with eleven_v4_turbo + uz, emoji stripped, audio/mpeg back', async () => {
  const r = await fetch(`${srv.base}/api/ai/speak`, { method: 'POST', headers: { Authorization: `Bearer ${A.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ text: '✅ Belgilandi: Amlodipin 08:00 💊', language: 'uz' }) });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type') || '', /audio\/mpeg/);
  assert.ok((await r.arrayBuffer()).byteLength > 100);
  const sent = mocks.log.tts.at(-1)!;
  assert.equal(sent.voice, 'voice123');
  assert.equal(sent.body.model_id, 'eleven_v4_turbo');
  assert.equal(sent.body.language_code, 'uz');
  assert.equal(sent.body.text, 'Belgilandi: Amlodipin 08:00');
});

test('ElevenLabs failing (no credit / down): a calm {ok:false}, never a crash; chat keeps working', async () => {
  await fetch(mocks.url + '/__mode', { method: 'POST', body: JSON.stringify({ stt: 'fail', tts: 'fail' }) });
  const t = await fetch(`${srv.base}/api/ai/transcribe?language=uz`, { method: 'POST', headers: { Authorization: `Bearer ${B.token}`, 'Content-Type': 'audio/webm' }, body: audio() });
  assert.equal(t.status, 200);
  assert.deepEqual(await t.json(), { ok: false, reason: 'error' });
  const s = await call('POST', '/api/ai/speak', B.token, { text: 'Salom', language: 'uz' });
  assert.equal(s.status, 200);
  assert.equal(s.body.ok, false);
  assert.equal((await say(B.token, 'Salom')).body.ok, true, 'text chat unaffected');
  await fetch(mocks.url + '/__reset', { method: 'POST' });
});

test('no ElevenLabs key: transcribe / speak answer "voice off" (not an error) and the app hides the mic', async () => {
  const P = await patient(callOff, 'Ovozsiz');
  const t = await fetch(`${off.base}/api/ai/transcribe?language=uz`, { method: 'POST', headers: { Authorization: `Bearer ${P.token}`, 'Content-Type': 'audio/webm' }, body: audio() });
  assert.equal(t.status, 200);
  assert.deepEqual(await t.json(), { ok: false, reason: 'voice-off' });
  const s = await callOff('POST', '/api/ai/speak', P.token, { text: 'Salom' });
  assert.equal(s.status, 200);
  assert.deepEqual(s.body, { ok: false, reason: 'voice-off' });
  assert.equal((await callOff('GET', '/api/me', P.token)).body.features.voice, false);
  assert.equal((await call('GET', '/api/me', A.token)).body.features.voice, true);
});

test('voice only for a signed-in patient; daily limit per patient -> 429', async () => {
  assert.equal((await fetch(`${srv.base}/api/ai/transcribe`, { method: 'POST', body: audio() })).status, 401);
  assert.equal((await fetch(`${srv.base}/api/ai/speak`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"text":"x"}' })).status, 401);
  const P = await patient(call, 'Limitov');            // VOICE_PER_PATIENT_DAY=4 in this test server
  const codes: number[] = [];
  for (let i = 0; i < 5; i++) codes.push((await fetch(`${srv.base}/api/ai/transcribe?language=uz`, { method: 'POST', headers: { Authorization: `Bearer ${P.token}`, 'Content-Type': 'audio/webm' }, body: audio() })).status);
  assert.deepEqual(codes, [200, 200, 200, 200, 429]);
  const sp: number[] = [];
  for (let i = 0; i < 5; i++) sp.push((await call('POST', '/api/ai/speak', P.token, { text: 'Salom' })).status);
  assert.deepEqual(sp, [200, 200, 200, 200, 429]);
});

test('the AI-marked doses show apart in the history (🎤 voice / 💬 chat)', async () => {
  const methods = (await call('GET', '/api/me', A.token)).body.meds.find((m: any) => m.id === amlo).history.map((h: any) => h.method);
  assert.deepEqual(methods, ['chat', 'voice']);
});

// ---------------------------------------------------------------- answering the question (not the medicine list)
// The real model's behaviour is checked on the server by `npm run voice:check` (it flags answers that
// list the medicines); here we check what the server tells the model and how proposals flow.
test('the prompt puts "answer the actual question" first and the patient data only as a reference', async () => {
  await say(A.token, "Boshim og'riyapti");
  const sys: string = mocks.log.claude.at(-1).system;
  const first = sys.indexOf('FIRST RULE'), data = sys.indexOf('<patient_data>');
  assert.ok(first > 0 && first < sys.indexOf('ALLOWED topics'), 'the first rule comes before everything else');
  assert.match(sys, /Do NOT list the patient's medicines/);
  assert.match(sys, /Greetings, "rahmat", "qalaysiz".*No medicine list/s);
  assert.match(sys, /Kechirasiz, yaxshi eshitmadim, yana bir bor aytasizmi\?/);
  assert.match(sys, /SYMPTOMS[\s\S]*clarifying questions[\s\S]*nojo'ya ta'siri[\s\S]*message_doctor/);
  assert.match(sys, /Never suggest a new medicine, a dose change or stopping a medicine/);
  assert.ok(data > first, 'patient data at the end');
  assert.match(sys, /PATIENT DATA — reference only\. Use a fact from it only when the question needs it/);
  assert.match(sys.slice(data), /<\/patient_data>/);
  assert.doesNotMatch(sys, /already due and NOT marked/, 'no alarm wording that pulls every answer to the doses');
});

test('the replies that reach the patient: symptom -> a clarifying question and no medicine list; greeting -> no medicines; unclear -> asks again', async () => {
  const meds = /Amlodipin|Lizinopril|Metformin/i;
  const head = await say(A.token, "Boshim og'riyapti");
  assert.equal(head.status, 200);
  assert.doesNotMatch(head.body.text, meds, 'no medicine list');
  assert.match(head.body.text, /\?/, 'a clarifying question');
  assert.ok(!head.body.cards.some((c: any) => c.type === 'confirm' || c.type === 'next_dose'), 'no proposals, no schedule');
  const hi = await say(A.token, 'Assalomu alaykum', true);
  assert.doesNotMatch(hi.body.text, meds);
  assert.ok(hi.body.text.length <= 250);
  assert.equal(hi.body.cards.length, 0);
  const odd = await say(A.token, 'aa bm qo', true);
  assert.match(odd.body.text, /yaxshi eshitmadim/i);
  assert.equal(odd.body.cards.length, 0);
});

test('a symptom that may be a side effect: the doctor is OFFERED, nothing is sent before "Ha"', async () => {
  const before = (await call('GET', '/api/admin/reports', admin)).body.length;
  const r = await say(B.token, "Oyog'im shishdi");
  const card = r.body.cards.find((c: any) => c.type === 'confirm');
  assert.ok(card && card.kind === 'message_doctor', 'an offer to tell the doctor');
  assert.match(card.text, /Amlodipin/);
  assert.equal((await call('GET', '/api/admin/reports', admin)).body.length, before, 'nothing sent yet');
  assert.ok(!r.body.cards.some((c: any) => c.type === 'emergency'), 'swollen legs alone is not a 103 case');
});

// ---------------------------------------------------------------- streaming the spoken answer
test('spoken question: the answer comes with a ready speakUrl; the audio streams (first bytes before the end)', async () => {
  const P = await patient(call, 'Oqimov');
  const r = await say(P.token, 'Assalomu alaykum', true);
  assert.equal(r.status, 200, r.text);
  assert.match(r.body.speakUrl, /^\/api\/ai\/speak\/stream\/[\w-]{20,}$/);
  assert.equal((await say(P.token, 'Assalomu alaykum')).body.speakUrl, undefined, 'typed questions are not read aloud');

  const n0 = mocks.log.tts.length;
  const t0 = performance.now();
  const res = await fetch(srv.base + r.body.speakUrl);   // no Authorization: an <audio> element can't send it
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'audio/mpeg');
  const reader = res.body!.getReader();
  const parts: Uint8Array[] = []; let firstAt = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; if (!firstAt) firstAt = performance.now() - t0; parts.push(value); }
  const total = performance.now() - t0;
  const bytes = Buffer.concat(parts);
  assert.ok(bytes.length > 1000, 'real audio');
  assert.ok(total - firstAt > 300, `first bytes ${Math.round(firstAt)} ms, all ${Math.round(total)} ms — streamed, not buffered`);
  assert.equal(mocks.log.tts.length, n0 + 1);
  assert.equal(mocks.log.tts.at(-1)!.stream, true);

  // iPhone Safari asks again with a byte range: served from memory, no second generation (no extra credit)
  const rg = await fetch(srv.base + r.body.speakUrl, { headers: { Range: 'bytes=0-1' } });
  assert.equal(rg.status, 206);
  assert.equal(rg.headers.get('content-range'), `bytes 0-1/${bytes.length}`);
  assert.equal(Buffer.from(await rg.arrayBuffer()).length, 2);
  const again = await fetch(srv.base + r.body.speakUrl);
  assert.equal(Buffer.from(await again.arrayBuffer()).length, bytes.length);
  assert.equal(mocks.log.tts.length, n0 + 1, 'still one generation');

  assert.equal((await fetch(srv.base + '/api/ai/speak/stream/not-a-real-ticket-123456')).status, 404);
});

test('🔊 replay: /speak/start gives a ticket (signed-in patient only, counts in the daily limit); ElevenLabs down -> 502, no crash', async () => {
  assert.equal((await fetch(`${srv.base}/api/ai/speak/start`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"text":"x"}' })).status, 401);
  const P = await patient(call, 'Tinglov');
  const s = await call('POST', '/api/ai/speak/start', P.token, { text: 'Salom 😊', language: 'uz' });
  assert.equal(s.body.ok, true);
  await fetch(srv.base + s.body.url).then(r => r.arrayBuffer());
  assert.equal(mocks.log.tts.at(-1)!.body.text, 'Salom');
  await fetch(`${mocks.url}/__mode`, { method: 'POST', body: JSON.stringify({ tts: 'fail' }) });
  try {
    const f = await call('POST', '/api/ai/speak/start', P.token, { text: 'Salom' });
    const res = await fetch(srv.base + f.body.url);
    assert.equal(res.status, 502);
    assert.equal((await call('GET', '/api/health')).status, 200, 'server alive');
  } finally { await fetch(`${mocks.url}/__mode`, { method: 'POST', body: JSON.stringify({ tts: 'ok' }) }); }
  const codes: number[] = [];
  for (let i = 0; i < 3; i++) codes.push((await call('POST', '/api/ai/speak/start', P.token, { text: 'x' })).status);
  assert.deepEqual(codes, [200, 200, 429], 'limit 4 a day in this test server');
  const off1 = await patient(callOff, 'Ovozsiz2');
  assert.deepEqual((await callOff('POST', '/api/ai/speak/start', off1.token, { text: 'x' })).body, { ok: false, reason: 'voice-off' });
});

// ---------------------------------------------------------------- the model gives no usable text
const setMode = (m: any) => fetch(`${mocks.url}/__mode`, { method: 'POST', body: JSON.stringify(m) });

test('max_tokens with NO text (all thinking): retried once, and never an "error" for the patient', async () => {
  const P = await patient(call, 'Bosh');
  const n0 = mocks.log.claude.length;
  await setMode({ claudeEmpty: 1 });                       // first call empty, the retry answers
  const r1 = await say(P.token, 'Bu dorini ovqatdan oldin ichamanmi?', true);
  assert.equal(r1.body.ok, true);
  assert.equal(r1.body.text, 'Salom! Sizga qanday yordam bera olaman?');
  assert.equal(mocks.log.claude.length - n0, 2, 'one retry');
  assert.ok(r1.body.speakUrl, 'and it is read aloud');

  await setMode({ claudeEmpty: 5 });                       // empty twice -> a clear answer, not an error
  try {
    const r2 = await say(P.token, 'Boshim aylanyapti, shifokorga ayt', true);
    assert.equal(r2.status, 200);
    assert.equal(r2.body.ok, true);
    assert.match(r2.body.text, /javob tayyorlay olmadim/);
    assert.notEqual(r2.body.reason, 'error');
  } finally { await setMode({ claudeEmpty: 0 }); }
  assert.match(srv.log(), /\[ai\] chat:.*empty answer, stop_reason=max_tokens, blocks=thinking \(voice=true\)/, 'logged, not lost silently');
});

test('max_tokens WITH text: cut at the last full sentence (no "Metforminning nojo\'"); refusal: a polite answer + log', async () => {
  const P = await patient(call, 'Kesik');
  await setMode({ claudeCut: 1 });
  const r = await say(P.token, 'Bu dorini ovqatdan oldin ichamanmi?', true);
  assert.equal(r.body.text, "Ovqatdan keyin ichgan ma'qul.");
  await setMode({ claudeRefusal: 1 });
  const f = await say(P.token, 'Nimadir', false);
  assert.equal(f.body.ok, true);
  assert.match(f.body.text, /javob bera olmayman/);
  assert.match(srv.log(), /\[ai\] chat:.*refusal \(voice=false\)/);
  await setMode({ claudeRefusal: 0, claudeCut: 0 });
});
