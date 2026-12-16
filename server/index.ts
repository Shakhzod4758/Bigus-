import './env.ts';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { db, newId, now, json, tx, patientToApi, medToApi, videoToApi, pharmacyToApi, drugToApi, DB_PATH, DATA_DIR, isRehearsal, getSetting, setSetting } from './db.ts';
import {
  hashSecret, verifySecret, identityHash, createSession, destroySession, destroySessionsFor,
  requirePatient, requireStaff, requireAdmin, MAX_ATTEMPTS, LOCK_MINUTES, cleanupSessions, audit,
} from './auth.ts';
import { aiConfigured, aiStatus, chat, healthTip } from './ai.ts';
import { patientContext, findMedicine } from './ai-context.ts';
import { proposeMarkDose, proposeMessageDoctor, confirmAction, cancelAction, pendingAction, isYes, isNo, nextDoses, type ChatCard, type AskMethod } from './ai-actions.ts';
import { isEmergency } from './safety.ts';
import { voiceConfigured, transcribe, speak } from './voice.ts';
import { createSpeechTicket, handleSpeechStream } from './speech-stream.ts';
import { translations } from '../src/lib/i18n.ts';
import { startTelegram, telegramConfigured, getBotUsername, linkCodeFor, notifyPatient } from './telegram.ts';
import { pillsPerDay, dayIndexFor, takenOn, computeAdherence, computeAdherenceInRange, computeStreak, todaySummary, localDateStr } from '../src/lib/adherence.ts';
import { SHOP_ITEMS, REWARD_LIMITS } from '../src/lib/shop.ts';
import { normText as norm } from '../src/lib/search.ts';
import { DEMO_ADMIN, DEMO_DOCTOR, DEMO_PATIENT, DEMO_COPY_HOURS } from './demo-config.ts';
import { HttpError, bad, wrap, str, limit } from './http.ts';
import { registerCareRoutes, registerCareAdminRoutes } from './care.ts';
import { recordDose } from './doses.ts';
import { freshenToday } from './demo-today.ts';

// Public demo site (server/demo.ts sets this): one-click sign-in for judges, and
// actions that would spoil the demo for the next visitor are switched off.
const DEMO = process.env.BIGUS_DEMO === '1';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 'loopback'); // nginx on the same machine passes the visitor's IP
app.use(express.json({ limit: '1mb' }));
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// ---------- small helpers (HttpError, wrap, str, limit: server/http.ts) ----------
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); // Telegram HTML
const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(new Date(v).getTime());
const isTime = (v: any) => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
const FREQS = ['onceDaily', 'twiceDaily', 'thriceDaily', 'fourDaily'];
const LANGS = ['uz', 'ru', 'en', 'uz-cyrl'];

function i18nObj(v: any, max: number) {
  const o: Record<string, string> = {};
  for (const l of LANGS) o[l] = str(v?.[l], max);
  return o;
}
const hasText = (o: any) => !!(o && (o.uz || o.ru || o.en || o['uz-cyrl']));

// A quiz question is kept only if it has text, >=2 filled options and a filled correct answer.
function cleanQuiz(quiz: any): any[] {
  if (!Array.isArray(quiz)) return [];
  return quiz.slice(0, 30).map((q: any) => ({
    question: i18nObj(q?.question, 500),
    options: (Array.isArray(q?.options) ? q.options : []).slice(0, 6).map((o: any) => i18nObj(o, 300)),
    correctOptionIndex: Number.isInteger(q?.correctOptionIndex) ? q.correctOptionIndex : 0,
  })).filter(q => hasText(q.question) && q.options.filter(hasText).length >= 2 && hasText(q.options[q.correctOptionIndex]));
}

function youtubeId(input: string): string | null {
  const m = String(input || '').match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
  return m ? m[1] : null;
}

const patientMeds = (patientId: string) =>
  (db.prepare('SELECT * FROM medications WHERE patient_id = ? ORDER BY created_at').all(patientId) as any[]).map(medToApi);

function addReward(patientId: string, kind: string, amount: number, cap: { amount?: number; count?: number }) {
  const day = localDateStr();
  const row = db.prepare('SELECT * FROM daily_rewards WHERE patient_id = ? AND day = ? AND kind = ?').get(patientId, day, kind) as any;
  const usedAmount = row?.amount || 0, usedCount = row?.count || 0;
  if (cap.count !== undefined && usedCount >= cap.count) return 0;
  const granted = cap.amount !== undefined ? Math.max(0, Math.min(amount, cap.amount - usedAmount)) : amount;
  if (granted <= 0) return 0;
  db.prepare(`INSERT INTO daily_rewards(patient_id, day, kind, amount, count) VALUES (?, ?, ?, ?, 1)
              ON CONFLICT(patient_id, day, kind) DO UPDATE SET amount = amount + excluded.amount, count = count + 1`)
    .run(patientId, day, kind, granted);
  db.prepare('UPDATE patients SET h_coins = h_coins + ?, xp = xp + ? WHERE id = ?').run(granted, Math.floor(granted / 5), patientId);
  return granted;
}

function rewardsToday(patientId: string) {
  const rows = db.prepare('SELECT kind, amount, count FROM daily_rewards WHERE patient_id = ? AND day = ?').all(patientId, localDateStr()) as any[];
  const get = (k: string) => rows.find(r => r.kind === k) || { amount: 0, count: 0 };
  return { games: get('game').amount, walkGifts: get('walk-gift').count, walkDone: get('walk-complete').count > 0 };
}

const staffToApi = (s: any) => ({ id: s.id, email: s.email, name: s.name, role: s.role, createdAt: s.created_at });
const getPatient = (id: string) => db.prepare('SELECT * FROM patients WHERE id = ?').get(id) as any;

// =====================================================================
// Public
// =====================================================================
app.get('/api/health', (_req, res) => res.json({ ok: true }));

// Uploaded pharmacy photos (admin uploads them, everyone may view them).
// The demo site shows the real pharmacy photos: BIGUS_UPLOAD_DIR points it at the clinic's folder.
const UPLOAD_DIR = process.env.BIGUS_UPLOAD_DIR || path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '30d', index: false, dotfiles: 'deny' }));
app.use('/uploads', (_req, res) => { res.status(404).end(); });

const yandexKey = () => getSetting('yandex_maps_key') || process.env.YANDEX_MAPS_KEY || '';
app.get('/api/config', wrap(() => ({
  yandexMapsKey: yandexKey(),
  demo: DEMO ? { doctorEmail: DEMO_ADMIN.email, doctorPassword: DEMO_ADMIN.password, patient: { ...DEMO_PATIENT } } : null,
})));

// ---- pharmacies (public: patients browse them on the map) ----
const PHARMACY_LIST_SQL = `SELECT p.*, (SELECT COUNT(*) FROM pharmacy_drugs d WHERE d.pharmacy_id = p.id) AS drug_count,
  (SELECT COUNT(*) FROM pharmacy_drugs d WHERE d.pharmacy_id = p.id AND d.in_stock = 1) AS in_stock_count FROM pharmacies p`;

// The map list stays light (there can be a thousand pharmacies): no description / gallery.
// ?full=1 (admin list) adds phone, source and dates; patients' map gets only what it draws.
app.get('/api/pharmacies', wrap((req) => {
  const full = req.query.full === '1';
  return (db.prepare(`${PHARMACY_LIST_SQL} ORDER BY p.name COLLATE NOCASE`).all() as any[]).map(r => {
    const { description, gallery, ...rest } = pharmacyToApi(r);
    if (full) return rest;
    return { id: rest.id, name: rest.name, address: rest.address, hours: rest.hours, is24h: rest.is24h,
      lat: Math.round(rest.lat * 1e6) / 1e6, lng: Math.round(rest.lng * 1e6) / 1e6, photoUrl: rest.photoUrl, drugCount: rest.drugCount };
  });
}));

// Which pharmacies have a medicine whose name contains the query.
app.get('/api/pharmacies/search', wrap((req) => {
  const q = norm(str(req.query.q, 100));
  if (q.length < 2) return [];
  const byPharmacy = new Map<string, any[]>();
  for (const d of db.prepare('SELECT * FROM pharmacy_drugs ORDER BY in_stock DESC, price').all() as any[]) {
    if (!norm(d.name).includes(q) && !norm(d.form).includes(q)) continue;
    if (!byPharmacy.has(d.pharmacy_id)) byPharmacy.set(d.pharmacy_id, []);
    byPharmacy.get(d.pharmacy_id)!.push(drugToApi(d));
  }
  return [...byPharmacy.entries()].map(([pharmacyId, drugs]) => ({ pharmacyId, drugs: drugs.slice(0, 20) }));
}));

app.get('/api/pharmacies/:id', wrap((req) => {
  const p = db.prepare(`${PHARMACY_LIST_SQL} WHERE p.id = ?`).get(req.params.id) as any;
  if (!p) throw new HttpError(404, 'not-found');
  const drugs = (db.prepare('SELECT * FROM pharmacy_drugs WHERE pharmacy_id = ? ORDER BY name COLLATE NOCASE').all(p.id) as any[]).map(drugToApi);
  return { ...pharmacyToApi(p), drugs };
}));

app.get('/api/videos', wrap(() =>
  (db.prepare('SELECT * FROM videos ORDER BY created_at DESC').all() as any[]).map(videoToApi)));

// =====================================================================
// Patient auth
// =====================================================================
app.post('/api/auth/patient', wrap((req) => {
  const lastName = str(req.body.lastName, 80), firstName = str(req.body.firstName, 80), fatherName = str(req.body.fatherName, 80);
  const birthDate = str(req.body.birthDate, 10), pin = str(req.body.pin, 6), telegramUsername = str(req.body.telegramUsername, 64).replace(/^@/, '');
  if (!lastName || !firstName || !fatherName || !isDate(birthDate)) throw bad('invalid-profile');
  if (!/^\d{6}$/.test(pin)) throw bad('invalid-pin');
  if (new Date(birthDate) > new Date()) throw bad('invalid-profile');

  limit(req, 'patient-login', 60, 15 * 60_000);
  const ih = identityHash(firstName, lastName, fatherName, birthDate);
  let p = db.prepare('SELECT * FROM patients WHERE identity_hash = ?').get(ih) as any;

  // Demo site: typing the demo patient's details also gives the visitor a personal copy.
  if (DEMO && p && p.id === demoBase()?.id) {
    if (pin !== DEMO_PATIENT.pin) throw new HttpError(401, 'wrong-pin');
    return demoPatientSession(req);
  }
  if (!p) {
    limit(req, 'register', 20, 3600_000);
    const id = newId();
    db.prepare(`INSERT INTO patients(id, last_name, first_name, father_name, birth_date, identity_hash, pin_hash, telegram_username, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, lastName, firstName, fatherName, birthDate, ih, hashSecret(pin), telegramUsername, now());
    p = getPatient(id);
  } else {
    if (p.locked_until > now()) throw new HttpError(429, 'locked');
    if (!p.pin_hash) {
      // Migrated from Firebase, or the doctor reset the PIN: the first login sets it.
      db.prepare('UPDATE patients SET pin_hash = ? WHERE id = ?').run(hashSecret(pin), p.id);
    } else if (!verifySecret(pin, p.pin_hash)) {
      const fails = p.failed_pin_count + 1;
      db.prepare('UPDATE patients SET failed_pin_count = ?, locked_until = ? WHERE id = ?')
        .run(fails >= MAX_ATTEMPTS ? 0 : fails, fails >= MAX_ATTEMPTS ? now() + LOCK_MINUTES * 60_000 : 0, p.id);
      throw new HttpError(401, fails >= MAX_ATTEMPTS ? 'locked' : 'wrong-pin');
    }
    db.prepare('UPDATE patients SET failed_pin_count = 0, locked_until = 0, telegram_username = CASE WHEN ? <> \'\' THEN ? ELSE telegram_username END WHERE id = ?')
      .run(telegramUsername, telegramUsername, p.id);
    p = getPatient(p.id);
  }
  return { token: createSession('patient', p.id), user: patientToApi(p) };
}));

// ---- demo site: personal copy of the demo patient, one-click doctor sign-in ----
const demoBase = () => db.prepare('SELECT * FROM patients WHERE identity_hash = ?')
  .get(identityHash(DEMO_PATIENT.firstName, DEMO_PATIENT.lastName, DEMO_PATIENT.fatherName, DEMO_PATIENT.birthDate)) as any;

function insertRow(table: string, row: Record<string, any>) {
  const keys = Object.keys(row);
  db.prepare(`INSERT INTO ${table}(${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(...keys.map(k => row[k]));
}

function demoPatientSession(req: express.Request) {
  limit(req, 'demo', 60, 3600_000);
  const base = demoBase();
  if (!base) throw new HttpError(503, 'demo-missing');
  const id = newId();
  tx(() => {
    insertRow('patients', { ...base, id, identity_hash: `demo-copy-${id}`, demo_copy: 1, telegram_chat_id: null, telegram_link_code: null,
      failed_pin_count: 0, locked_until: 0, last_seen_at: now() });
    const medMap = new Map<string, string>();
    for (const m of db.prepare('SELECT * FROM medications WHERE patient_id = ?').all(base.id) as any[]) {
      const mid = newId(); medMap.set(m.id, mid);
      insertRow('medications', { ...m, id: mid, patient_id: id });
    }
    for (const r of db.prepare('SELECT * FROM reports WHERE patient_id = ?').all(base.id) as any[])
      insertRow('reports', { ...r, id: newId(), patient_id: id, medication_id: r.medication_id ? medMap.get(r.medication_id) ?? null : null });
    for (const r of db.prepare('SELECT * FROM redemptions WHERE patient_id = ?').all(base.id) as any[])
      insertRow('redemptions', { ...r, id: newId(), patient_id: id });
    // a realistic "today" with one dose already missed (server/demo-today.ts)
    freshenToday(id);
  });
  return { token: createSession('patient', id), user: patientToApi(getPatient(id)) };
}

if (DEMO) {
  app.post('/api/demo/patient', wrap((req) => demoPatientSession(req)));
  app.post('/api/demo/staff', wrap((req) => {
    limit(req, 'demo', 60, 3600_000);
    const s = db.prepare('SELECT * FROM staff WHERE email = ?').get(DEMO_ADMIN.email) as any;
    if (!s) throw new HttpError(503, 'demo-missing');
    return { token: createSession('staff', s.id), staff: staffToApi(s) };
  }));
  // Visitors' copies are removed a few hours after their last visit (with their data).
  const dropOldCopies = () => {
    const old = db.prepare('SELECT id FROM patients WHERE demo_copy = 1 AND last_seen_at < ?').all(now() - DEMO_COPY_HOURS * 3600_000) as any[];
    for (const p of old) tx(() => { destroySessionsFor('patient', p.id); db.prepare('DELETE FROM patients WHERE id = ?').run(p.id); });
  };
  dropOldCopies();
  setInterval(dropOldCopies, 600_000);
}

app.post('/api/auth/logout', wrap((req) => {
  const h = req.headers.authorization || '';
  if (h.startsWith('Bearer ')) destroySession(h.slice(7));
  return { ok: true };
}));

// =====================================================================
// Patient
// =====================================================================
app.get('/api/me', requirePatient, wrap((req) => {
  const p = req.patient;
  return {
    user: patientToApi(p),
    meds: patientMeds(p.id),
    redemptions: db.prepare('SELECT id, item_id AS itemId, item_name_key AS itemNameKey, price, status, created_at AS createdAt FROM redemptions WHERE patient_id = ? ORDER BY created_at DESC').all(p.id),
    reports: db.prepare('SELECT id, medication_id AS medicationId, text, severity, status, doctor_reply AS doctorReply, created_at AS createdAt, reviewed_at AS reviewedAt FROM reports WHERE patient_id = ? ORDER BY created_at DESC LIMIT 50').all(p.id),
    rewardsToday: rewardsToday(p.id),
    features: { ai: aiConfigured, voice: voiceConfigured, telegram: telegramConfigured && !!getBotUsername() },
  };
}));

app.patch('/api/me', requirePatient, wrap((req) => {
  const tg = str(req.body.telegramUsername, 64).replace(/^@/, '');
  db.prepare('UPDATE patients SET telegram_username = ? WHERE id = ?').run(tg, req.patient.id);
  return { user: patientToApi(getPatient(req.patient.id)) };
}));

app.post('/api/me/telegram-link', requirePatient, wrap((req) => {
  if (!telegramConfigured || !getBotUsername()) throw bad('telegram-off');
  return { url: `https://t.me/${getBotUsername()}?start=${linkCodeFor(req.patient.id)}` };
}));

app.post('/api/me/telegram-unlink', requirePatient, wrap((req) => {
  db.prepare('UPDATE patients SET telegram_chat_id = NULL WHERE id = ?').run(req.patient.id);
  return { user: patientToApi(getPatient(req.patient.id)) };
}));

// Marking a dose: the server checks it's TODAY's dose of an active course and
// awards the coins itself, so none of this can be faked from the browser.
app.post('/api/doses', requirePatient, wrap((req) => {
  const medId = str(req.body.medId, 64);
  const asked = Number(req.body.dayIndex);
  // How the patient confirmed it: the camera check, or the "confirm manually" button.
  const method = req.body.method === 'camera' ? 'camera' : 'manual';
  const { reward } = recordDose(req.patient.id, medId, method,
    isRehearsal(req.patient.id) && Number.isInteger(asked) ? { dayIndex: asked } : {});
  return { reward, user: patientToApi(getPatient(req.patient.id)), meds: patientMeds(req.patient.id) };
}));

app.post('/api/rewards/game', requirePatient, wrap((req) => {
  const amount = Math.min(50, Math.max(0, Math.floor(Number(req.body.amount) || 0)));
  const granted = tx(() => addReward(req.patient.id, 'game', amount, { amount: REWARD_LIMITS.gamesPerDay }));
  return { granted, rewardsToday: rewardsToday(req.patient.id), user: patientToApi(getPatient(req.patient.id)) };
}));

app.post('/api/rewards/walk-gift', requirePatient, wrap((req) => {
  const amount = Math.min(REWARD_LIMITS.walkGiftMax, Math.max(0, Math.floor(Number(req.body.amount) || 0)));
  const granted = tx(() => addReward(req.patient.id, 'walk-gift', amount, { count: REWARD_LIMITS.walkGiftsPerDay }));
  return { granted, rewardsToday: rewardsToday(req.patient.id), user: patientToApi(getPatient(req.patient.id)) };
}));

app.post('/api/rewards/walk-complete', requirePatient, wrap((req) => {
  const granted = tx(() => addReward(req.patient.id, 'walk-complete', REWARD_LIMITS.walkComplete, { count: 1 }));
  return { granted, rewardsToday: rewardsToday(req.patient.id), user: patientToApi(getPatient(req.patient.id)) };
}));

app.post('/api/videos/:id/quiz', requirePatient, wrap((req) => {
  return tx(() => {
    const v = db.prepare('SELECT * FROM videos WHERE id = ?').get(req.params.id) as any;
    if (!v) throw new HttpError(404, 'not-found');
    const p = getPatient(req.patient.id);
    const done: string[] = json(p.completed_videos, []);
    const quiz = cleanQuiz(json(v.quiz, []));
    if (!quiz.length) throw bad('no-quiz');
    const answers: any[] = Array.isArray(req.body.answers) ? req.body.answers : [];
    const passed = quiz.every((q, i) => answers[i] === q.correctOptionIndex);
    let reward = 0;
    if (passed && !done.includes(v.id)) {
      reward = REWARD_LIMITS.videoQuiz;
      db.prepare('UPDATE patients SET completed_videos = ?, h_coins = h_coins + ?, xp = xp + ? WHERE id = ?')
        .run(JSON.stringify([...done, v.id]), reward, Math.floor(reward / 5), p.id);
    }
    return { passed, reward, user: patientToApi(getPatient(p.id)) };
  });
}));

app.post('/api/shop/redeem', requirePatient, wrap((req) => {
  const item = SHOP_ITEMS.find(i => i.id === str(req.body.itemId, 20));
  if (!item) throw bad('unknown-item');
  return tx(() => {
    const p = getPatient(req.patient.id);
    if (p.h_coins < item.price) throw bad('not-enough-coins');
    db.prepare('UPDATE patients SET h_coins = h_coins - ? WHERE id = ?').run(item.price, p.id);
    db.prepare('INSERT INTO redemptions(id, patient_id, item_id, item_name_key, price, status, created_at) VALUES (?, ?, ?, ?, ?, \'pending\', ?)')
      .run(newId(), p.id, item.id, item.nameKey, item.price, now());
    return { user: patientToApi(getPatient(p.id)) };
  });
}));

// Patient tells the doctor about a side effect / problem (new feature).
app.post('/api/reports', requirePatient, wrap((req) => {
  const text = str(req.body.text, 2000);
  if (text.length < 3) throw bad('empty');
  const severity = ['mild', 'moderate', 'severe'].includes(req.body.severity) ? req.body.severity : 'mild';
  const medId = str(req.body.medicationId, 64);
  const med = medId ? db.prepare('SELECT id FROM medications WHERE id = ? AND patient_id = ?').get(medId, req.patient.id) : null;
  db.prepare('INSERT INTO reports(id, patient_id, medication_id, text, severity, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(newId(), req.patient.id, med ? medId : null, text, severity, now());
  return { ok: true };
}));

// ---- AI (key stays on the server) with a simple per-patient rate limit ----
const aiCalls = new Map<string, number[]>();
// Per IP, per patient and for the whole server per day: protects the paid AI credit.
let aiDay = '', aiToday = 0;
function aiRateLimit(id: string, req: express.Request) {
  limit(req, 'ai', 60, 3600_000);
  const day = localDateStr();
  if (day !== aiDay) { aiDay = day; aiToday = 0; }
  if (aiToday >= Number(process.env.AI_DAILY_LIMIT || 500)) throw new HttpError(429, 'rate-limited');
  aiToday++;
  const t = now();
  const list = (aiCalls.get(id) || []).filter(x => t - x < 3600_000);
  if (list.length >= 40) throw new HttpError(429, 'rate-limited');
  list.push(t);
  aiCalls.set(id, list);
}
const medNamesOf = (id: string) => patientMeds(id).filter(m => m.status === 'active').map(m => m.customName);


// Server-side translation for the few replies the server writes itself (confirmations).
const tr = (language: string, key: string) => (translations as any)[key]?.[language] ?? (translations as any)[key]?.uz ?? key;
const doneText = (card: ChatCard, language: string) => card.type === 'done' && card.kind === 'mark_dose'
  ? tr(language, 'aiActDoneReply').replace('{med}', card.med).replace('{time}', card.time)
  : tr(language, 'aiActMsgDoneReply');

// BIGUS AI chat. Typed or spoken (voice: true -> short answer, method 'voice').
// Answers carry `cards`: proposals waiting for "Ha", results, pharmacies, next dose, and — for
// red-flag symptoms, whatever the model says, even with AI switched off — "call 103".
app.post('/api/ai/chat', requirePatient, wrap(async (req) => {
  const message = str(req.body.message, 4000);
  if (!message) throw bad('empty');
  const language = LANGS.includes(req.body.language) ? req.body.language : 'uz';
  const voice = req.body.voice === true;
  const method: AskMethod = voice ? 'voice' : 'chat';
  // A spoken question gets its spoken answer ready at once (saves one round trip): speakUrl.
  const reply = <T extends { ok?: boolean; text?: string }>(o: T): T & { speakUrl?: string } => {
    if (!voice || !voiceConfigured || !o.text || o.ok === false) return o;
    try { voiceLimit(req, 'tts'); } catch { return o; }   // over the limit: the app asks /speak/start and shows why
    return { ...o, speakUrl: createSpeechTicket(req.patient.id, o.text, language) };
  };
  const cards: ChatCard[] = [];
  if (isEmergency(message)) cards.push({ type: 'emergency' });

  // A plain "ha" / "yo'q" to the waiting question is answered here — the model never writes anything.
  const pending = pendingAction(req.patient.id);
  if (pending && (isYes(message) || isNo(message))) {
    if (isNo(message)) {
      cards.push(cancelAction(req.patient.id, pending.id));
      return reply({ ok: true, text: tr(language, 'aiActCancelledReply'), cards, confirmedId: pending.id });
    }
    try {
      const card = confirmAction(req.patient.id, pending.id);
      cards.push(card);
      return reply({ ok: true, text: doneText(card, language), cards, confirmedId: pending.id });
    } catch (e) {
      if (e instanceof HttpError) return reply({ ok: true, text: tr(language, 'aiActErr_' + e.code), cards, confirmedId: pending.id });
      throw e;
    }
  }

  if (!aiConfigured) return { ok: false, reason: 'not-configured', cards };
  aiRateLimit(req.patient.id, req);
  const history = (Array.isArray(req.body.history) ? req.body.history : [])
    .filter((h: any) => h && (h.role === 'user' || h.role === 'model') && typeof h.text === 'string');
  const pid = req.patient.id;
  const tools = {
    find_medicine: (i: any) => {
      const r: any = findMedicine(i?.name);
      if (r.found) cards.push({
        type: 'pharmacies', query: String(i?.name || '').slice(0, 60), total: r.totalPharmacies,
        items: r.products.slice(0, 3).map((x: any) => ({ name: x.name, priceUZS: x.priceUZS ?? null, inStock: !!x.inStock, where: x.examples[0] || '' })),
      });
      return r;
    },
    mark_dose: (i: any) => { const r = proposeMarkDose(pid, i, method); if (r.card) cards.push(r.card); return r.result; },
    message_doctor: (i: any) => { const r = proposeMessageDoctor(pid, i, method); if (r.card) cards.push(r.card); return r.result; },
    next_dose: () => { const c = nextDoses(pid); cards.push(c); return c; },
  };
  const r = await chat(history, message, language, patientContext(pid), tools, { voice });
  // Only the newest proposal is live (a new one cancels the older); show one card of each other kind.
  const lastConfirm = [...cards].reverse().find(c => c.type === 'confirm');
  const shown = cards.filter((c, k) => c.type === 'confirm' ? c === lastConfirm : cards.findIndex(x => x.type === c.type) === k);
  return reply({ ...r, cards: shown });
}));

// ---- Voice (ElevenLabs, server/voice.ts) — protects the paid credit: per patient per day,
// per IP, and for the whole server per day. Demo copies count like any patient.
const VOICE_PER_DAY = Number(process.env.VOICE_PER_PATIENT_DAY || 30);
const voiceUse = new Map<string, number>();
let voiceDay = '', voiceToday = 0;
function voiceLimit(req: express.Request, kind: 'stt' | 'tts') {
  limit(req, 'voice-' + kind, 60, 3600_000);
  const day = localDateStr();
  if (day !== voiceDay) { voiceDay = day; voiceToday = 0; voiceUse.clear(); }
  const k = `${req.patient.id}|${kind}`;
  const n = voiceUse.get(k) || 0;
  if (n >= VOICE_PER_DAY || voiceToday >= Number(process.env.VOICE_DAILY_LIMIT || 1500)) throw new HttpError(429, 'voice-limit');
  voiceUse.set(k, n + 1);
  voiceToday++;
}

// Audio from the microphone -> text. Raw body (webm / mp4 / ogg), at most ~3 MB (30 s); never stored.
app.post('/api/ai/transcribe', requirePatient, express.raw({ type: () => true, limit: '3mb' }), wrap(async (req) => {
  if (!voiceConfigured) return { ok: false, reason: 'voice-off' };
  voiceLimit(req, 'stt');
  const language = LANGS.includes(String(req.query.language)) ? String(req.query.language) : 'uz';
  const audio = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  return transcribe(audio, String(req.headers['content-type'] || 'audio/webm'), language);
}));

// Text -> speech (audio/mpeg). Used for answers to spoken questions and for the 🔊 button.
app.post('/api/ai/speak', requirePatient, wrap(async (req, res) => {
  if (!voiceConfigured) return { ok: false, reason: 'voice-off' };
  const text = str(req.body.text, 2000);
  if (!text) throw bad('empty');
  voiceLimit(req, 'tts');
  const r = await speak(text, LANGS.includes(req.body.language) ? req.body.language : 'uz');
  if (!r.ok) return r;
  res.setHeader('Content-Type', 'audio/mpeg');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Voice-Ms', String(r.ms));
  res.end(r.audio);
}));

// Streaming text -> speech: a one-off ticket (with the patient's token), then a plain GET that an
// <audio> element can play while the audio is still being generated (server/speech-stream.ts).
app.post('/api/ai/speak/start', requirePatient, wrap((req) => {
  if (!voiceConfigured) return { ok: false, reason: 'voice-off' };
  const text = str(req.body.text, 2000);
  if (!text) throw bad('empty');
  voiceLimit(req, 'tts');
  return { ok: true, url: createSpeechTicket(req.patient.id, text, LANGS.includes(req.body.language) ? req.body.language : 'uz') };
}));
app.get('/api/ai/speak/stream/:id', (req, res) => handleSpeechStream(req, res));

// The "Ha" / "Yo'q" buttons under a proposal.
app.post('/api/ai/actions/:id/confirm', requirePatient, wrap((req) => {
  limit(req, 'ai-action', 60, 3600_000);
  const language = LANGS.includes(req.body?.language) ? req.body.language : 'uz';
  const card = confirmAction(req.patient.id, req.params.id);
  return { card, text: doneText(card, language) };
}));
app.post('/api/ai/actions/:id/cancel', requirePatient, wrap((req) => ({ card: cancelAction(req.patient.id, req.params.id) })));

app.post('/api/ai/tip', requirePatient, wrap(async (req) => {
  if (!aiConfigured) return { tip: null };
  aiRateLimit(req.patient.id, req);
  return { tip: await healthTip(medNamesOf(req.patient.id), LANGS.includes(req.body.language) ? req.body.language : 'uz') };
}));

// =====================================================================
// Staff (doctor / admin)
// =====================================================================
app.post('/api/auth/staff', wrap((req) => {
  const email = str(req.body.email, 200).toLowerCase(), password = typeof req.body.password === 'string' ? req.body.password : '';
  limit(req, 'staff-login', 30, 15 * 60_000);
  const s = db.prepare('SELECT * FROM staff WHERE email = ?').get(email) as any;
  if (!s) { hashSecret('timing-equaliser'); throw new HttpError(401, 'wrong-credentials'); }
  if (s.locked_until > now()) throw new HttpError(429, 'locked');
  if (!verifySecret(password, s.password_hash)) {
    const fails = s.failed_count + 1;
    db.prepare('UPDATE staff SET failed_count = ?, locked_until = ? WHERE id = ?')
      .run(fails >= MAX_ATTEMPTS ? 0 : fails, fails >= MAX_ATTEMPTS ? now() + LOCK_MINUTES * 60_000 : 0, s.id);
    throw new HttpError(401, fails >= MAX_ATTEMPTS ? 'locked' : 'wrong-credentials');
  }
  db.prepare('UPDATE staff SET failed_count = 0, locked_until = 0 WHERE id = ?').run(s.id);
  audit(s, 'login');
  return { token: createSession('staff', s.id), staff: staffToApi(s) };
}));

const A = express.Router();
A.use(requireStaff);
// Demo site: anyone gets a doctor/admin session in one click, so everything SHARED stays read-only —
// staff accounts (no new admins), pharmacies (a copy of the real map; their photos live in the real
// upload folder), uploads, video lessons, settings, password. What a judge should try still works:
// prescribing, viewing, answering patients — each visitor works on their own copy of the demo patient.
const DEMO_SHARED = ['/staff', '/pharmacies', '/upload', '/videos', '/settings', '/password'];
if (DEMO) A.use((req, res, next) => {
  const m = req.method, p = req.path;
  const baseId = demoBase()?.id;
  const blocked = m !== 'GET' && (
    DEMO_SHARED.some(x => p === x || p.startsWith(x + '/'))
    || (baseId && (p === `/patients/${baseId}` && m === 'DELETE' || p === `/patients/${baseId}/reset-pin`)));
  if (blocked) return res.status(403).json({ error: 'demo-readonly' });
  next();
});

A.get('/me', wrap((req) => ({ staff: staffToApi(req.staff) })));

A.post('/password', wrap((req) => {
  const cur = String(req.body.currentPassword || ''), next = String(req.body.newPassword || '');
  if (!verifySecret(cur, req.staff.password_hash)) throw new HttpError(401, 'wrong-credentials');
  if (next.length < 8) throw bad('weak-password');
  db.prepare('UPDATE staff SET password_hash = ? WHERE id = ?').run(hashSecret(next), req.staff.id);
  audit(req.staff, 'password-changed');
  return { ok: true };
}));

function patientSummary(p: any) {
  const meds = patientMeds(p.id);
  const active = meds.filter(m => m.status === 'active');
  const adh = computeAdherence(active.length ? active : meds);
  const today = todaySummary(active);
  const newReports = (db.prepare('SELECT COUNT(*) c FROM reports WHERE patient_id = ? AND status = \'new\'').get(p.id) as any).c;
  const pendingRedemptions = (db.prepare('SELECT COUNT(*) c FROM redemptions WHERE patient_id = ? AND status = \'pending\'').get(p.id) as any).c;
  return {
    ...patientToApi(p, { includePrivate: true }),
    telegramLinked: !!p.telegram_chat_id,
    adherenceRate: adh.rate,
    activeMeds: today.activeCount,
    medsTotal: meds.length,
    todayPending: today.pending,
    newReports, pendingRedemptions,
    caregivers: (db.prepare('SELECT COUNT(*) c FROM care_links WHERE patient_id = ?').get(p.id) as any).c,
  };
}

A.get('/patients', wrap(() =>
  (db.prepare('SELECT * FROM patients ORDER BY created_at DESC').all() as any[]).map(patientSummary)));

A.get('/overview', wrap(() => {
  const patients = (db.prepare('SELECT * FROM patients').all() as any[]).map(patientSummary);
  const withData = patients.filter(p => p.adherenceRate !== null);
  return {
    totalPatients: patients.length,
    activeTreatments: patients.filter(p => p.activeMeds > 0).length,
    avgAdherence: withData.length ? Math.round(withData.reduce((s, p) => s + (p.adherenceRate || 0), 0) / withData.length) : null,
    telegramLinked: patients.filter(p => p.telegramLinked).length,
    newReports: (db.prepare('SELECT COUNT(*) c FROM reports WHERE status = \'new\'').get() as any).c,
    pendingRedemptions: (db.prepare('SELECT COUNT(*) c FROM redemptions WHERE status = \'pending\'').get() as any).c,
    totalPharmacies: (db.prepare('SELECT COUNT(*) c FROM pharmacies').get() as any).c,
    totalVideos: (db.prepare('SELECT COUNT(*) c FROM videos').get() as any).c,
    atRisk: withData.filter(p => p.activeMeds > 0 && (p.adherenceRate as number) < 70)
      .sort((a, b) => (a.adherenceRate as number) - (b.adherenceRate as number)).slice(0, 10),
    recentReports: db.prepare(`SELECT r.id, r.text, r.severity, r.created_at AS createdAt, r.patient_id AS patientId,
        p.last_name || ' ' || p.first_name AS patientName FROM reports r JOIN patients p ON p.id = r.patient_id
        WHERE r.status = 'new' ORDER BY CASE r.severity WHEN 'severe' THEN 0 WHEN 'moderate' THEN 1 ELSE 2 END, r.created_at DESC LIMIT 10`).all(),
    recentPatients: patients.sort((a, b) => b.createdAt - a.createdAt).slice(0, 5),
    trend: adherenceTrend(14),
    verification: doseVerification(14),
  };
}));

// How doses were confirmed in the last `days` days: camera check vs "confirm manually".
// Doses recorded before this was tracked carry no method and are left out.
function doseVerification(days: number) {
  const since = now() - days * 86400_000;
  let camera = 0, manual = 0;
  for (const r of db.prepare('SELECT history FROM medications').all() as any[]) {
    for (const h of json<any[]>(r.history, [])) {
      if (h?.action !== 'taken' || !(h.timestamp >= since)) continue;
      if (h.method === 'camera') camera++; else if (h.method === 'manual') manual++;
    }
  }
  return { days, camera, manual, rate: camera + manual ? Math.round(camera / (camera + manual) * 100) : null };
}

// Clinic-wide adherence for each of the last `days` days (doses taken /
// doses due across all active courses). Days with nothing due are null.
function adherenceTrend(days: number) {
  const meds = (db.prepare("SELECT * FROM medications WHERE status != 'stopped'").all() as any[]).map(medToApi);
  const out: { date: string, rate: number | null, expected: number, taken: number }[] = [];
  for (let back = days - 1; back >= 0; back--) {
    const d = new Date(); d.setDate(d.getDate() - back);
    const r = computeAdherenceInRange(meds, d, d);
    out.push({ date: localDateStr(d), rate: r.rate, expected: r.expected, taken: r.taken });
  }
  return out;
}

A.get('/patients/:id', wrap((req) => {
  const p = getPatient(req.params.id);
  if (!p) throw new HttpError(404, 'not-found');
  return {
    patient: patientSummary(p),
    meds: patientMeds(p.id),
    redemptions: db.prepare('SELECT id, item_id AS itemId, item_name_key AS itemNameKey, price, status, created_at AS createdAt, fulfilled_at AS fulfilledAt FROM redemptions WHERE patient_id = ? ORDER BY created_at DESC').all(p.id),
    reports: db.prepare('SELECT id, medication_id AS medicationId, text, severity, status, doctor_reply AS doctorReply, created_at AS createdAt, reviewed_at AS reviewedAt FROM reports WHERE patient_id = ? ORDER BY created_at DESC').all(p.id),
  };
}));

A.patch('/patients/:id', wrap((req) => {
  const p = getPatient(req.params.id);
  if (!p) throw new HttpError(404, 'not-found');
  db.prepare('UPDATE patients SET doctor_note = ? WHERE id = ?').run(str(req.body.doctorNote, 3000), p.id);
  audit(req.staff, 'patient-note', p.id);
  return { ok: true };
}));

A.post('/patients/:id/reset-pin', wrap((req) => {
  const p = getPatient(req.params.id);
  if (!p) throw new HttpError(404, 'not-found');
  db.prepare('UPDATE patients SET pin_hash = NULL, failed_pin_count = 0, locked_until = 0 WHERE id = ?').run(p.id);
  destroySessionsFor('patient', p.id);
  audit(req.staff, 'reset-pin', `${p.last_name} ${p.first_name}`);
  return { ok: true };
}));

A.delete('/patients/:id', wrap((req) => {
  const p = getPatient(req.params.id);
  if (!p) throw new HttpError(404, 'not-found');
  tx(() => {
    destroySessionsFor('patient', p.id);
    db.prepare('DELETE FROM patients WHERE id = ?').run(p.id); // meds/redemptions/reports cascade
  });
  audit(req.staff, 'delete-patient', `${p.last_name} ${p.first_name} ${p.father_name}`);
  return { ok: true };
}));

function readMedInput(body: any, partial = false) {
  const out: any = {};
  if (!partial || body.name !== undefined) { out.name = str(body.name, 120); if (!out.name) throw bad('name-required'); }
  if (!partial || body.dosage !== undefined) out.dosage = str(body.dosage, 80);
  if (!partial || body.frequencyKey !== undefined) {
    out.frequencyKey = body.frequencyKey === 'fourTimesDaily' ? 'fourDaily' : body.frequencyKey;
    if (!FREQS.includes(out.frequencyKey)) throw bad('bad-frequency');
  }
  if (!partial || body.durationDays !== undefined) {
    out.durationDays = Math.floor(Number(body.durationDays));
    if (!(out.durationDays >= 1 && out.durationDays <= 365)) throw bad('bad-duration');
  }
  if (!partial || body.scheduledTimes !== undefined) {
    const times = Array.isArray(body.scheduledTimes) ? body.scheduledTimes.filter(isTime) : [];
    out.scheduledTimes = [...new Set(times as string[])].sort();
  }
  if (!partial || body.instructions !== undefined) out.instructions = str(body.instructions, 500);
  if (body.startDate !== undefined) { out.startDate = str(body.startDate, 10); if (!isDate(out.startDate)) throw bad('bad-date'); }
  if (body.totalPills !== undefined) out.totalPills = Math.max(1, Math.floor(Number(body.totalPills) || 0));
  return out;
}

A.post('/patients/:id/medications', wrap((req) => {
  const p = getPatient(req.params.id);
  if (!p) throw new HttpError(404, 'not-found');
  const m = readMedInput(req.body);
  const ppd = pillsPerDay({ frequencyKey: m.frequencyKey });
  if (m.scheduledTimes.length !== ppd) throw bad('times-mismatch');
  const id = newId();
  db.prepare(`INSERT INTO medications(id, patient_id, name, dosage, frequency_key, duration_days, start_date, pills_taken, total_pills, scheduled_times, instructions, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, p.id, m.name, m.dosage, m.frequencyKey, m.durationDays, m.startDate || localDateStr(),
      JSON.stringify(new Array(m.durationDays).fill(0)), m.totalPills || m.durationDays * ppd, JSON.stringify(m.scheduledTimes), m.instructions, now());
  audit(req.staff, 'assign-med', `${p.last_name} ${p.first_name}: ${m.name}`);
  notifyPatient(p.id, `💊 <b>Yangi dori tayinlandi</b>: ${esc(m.name)}${m.dosage ? ` (${esc(m.dosage)})` : ''}\n🕒 ${m.scheduledTimes.join(', ')} — ${m.durationDays} kun`);
  return { med: medToApi(db.prepare('SELECT * FROM medications WHERE id = ?').get(id)) };
}));

A.patch('/medications/:id', wrap((req) => {
  const row = db.prepare('SELECT * FROM medications WHERE id = ?').get(req.params.id) as any;
  if (!row) throw new HttpError(404, 'not-found');
  const m = readMedInput(req.body, true);
  const freq = m.frequencyKey ?? row.frequency_key;
  const times = m.scheduledTimes ?? json(row.scheduled_times, []);
  if (times.length !== pillsPerDay({ frequencyKey: freq })) throw bad('times-mismatch');
  const duration = m.durationDays ?? row.duration_days;
  const pills: number[] = json(row.pills_taken, []);
  const resized = pills.slice(0, duration).map(v => Math.min(Number(v) || 0, pillsPerDay({ frequencyKey: freq })));
  while (resized.length < duration) resized.push(0);
  const status = req.body.status === 'stopped' || req.body.status === 'active' ? req.body.status : row.status;
  db.prepare(`UPDATE medications SET name = ?, dosage = ?, frequency_key = ?, duration_days = ?, pills_taken = ?, total_pills = ?,
              scheduled_times = ?, instructions = ?, status = ? WHERE id = ?`)
    .run(m.name ?? row.name, m.dosage ?? row.dosage, freq, duration, JSON.stringify(resized),
      m.totalPills ?? (m.durationDays || m.frequencyKey ? duration * pillsPerDay({ frequencyKey: freq }) : row.total_pills),
      JSON.stringify(times), m.instructions ?? row.instructions, status, row.id);
  audit(req.staff, 'edit-med', `${row.name} (${row.id})`);
  return { med: medToApi(db.prepare('SELECT * FROM medications WHERE id = ?').get(row.id)) };
}));

A.delete('/medications/:id', wrap((req) => {
  const row = db.prepare('SELECT * FROM medications WHERE id = ?').get(req.params.id) as any;
  if (!row) throw new HttpError(404, 'not-found');
  db.prepare('DELETE FROM medications WHERE id = ?').run(row.id);
  audit(req.staff, 'delete-med', row.name);
  return { ok: true };
}));

A.post('/redemptions/:id/fulfill', wrap((req) => {
  const r = db.prepare('SELECT * FROM redemptions WHERE id = ?').get(req.params.id) as any;
  if (!r) throw new HttpError(404, 'not-found');
  if (r.status !== 'pending') throw bad('not-pending');
  db.prepare('UPDATE redemptions SET status = \'fulfilled\', fulfilled_at = ? WHERE id = ?').run(now(), r.id);
  const fp = getPatient(r.patient_id);
  audit(req.staff, 'fulfill-redemption', `${fp ? `${fp.last_name} ${fp.first_name}: ` : ''}${r.item_name_key}`);
  return { ok: true };
}));

A.post('/redemptions/:id/cancel', wrap((req) => {
  const r = db.prepare('SELECT * FROM redemptions WHERE id = ?').get(req.params.id) as any;
  if (!r) throw new HttpError(404, 'not-found');
  if (r.status !== 'pending') throw bad('not-pending');
  tx(() => {
    db.prepare('UPDATE redemptions SET status = \'cancelled\', fulfilled_at = ? WHERE id = ?').run(now(), r.id);
    db.prepare('UPDATE patients SET h_coins = h_coins + ? WHERE id = ?').run(r.price, r.patient_id); // refund
  });
  audit(req.staff, 'cancel-redemption', r.id);
  return { ok: true };
}));

A.get('/reports', wrap((req) => {
  const status = req.query.status === 'reviewed' ? 'reviewed' : req.query.status === 'all' ? null : 'new';
  return db.prepare(`SELECT r.id, r.patient_id AS patientId, r.medication_id AS medicationId, r.text, r.severity, r.status,
      r.doctor_reply AS doctorReply, r.created_at AS createdAt, r.reviewed_at AS reviewedAt,
      p.last_name || ' ' || p.first_name || ' ' || p.father_name AS patientName, m.name AS medicationName
    FROM reports r JOIN patients p ON p.id = r.patient_id LEFT JOIN medications m ON m.id = r.medication_id
    ${status ? 'WHERE r.status = ?' : ''}
    ORDER BY CASE r.severity WHEN 'severe' THEN 0 WHEN 'moderate' THEN 1 ELSE 2 END, r.created_at DESC LIMIT 300`)
    .all(...(status ? [status] : []));
}));

A.get('/redemptions', wrap((req) => {
  const status = req.query.status === 'all' ? null : 'pending';
  return db.prepare(`SELECT r.id, r.patient_id AS patientId, r.item_id AS itemId, r.item_name_key AS itemNameKey, r.price, r.status,
      r.created_at AS createdAt, r.fulfilled_at AS fulfilledAt,
      p.last_name || ' ' || p.first_name || ' ' || p.father_name AS patientName, p.telegram_username AS telegramUsername
    FROM redemptions r JOIN patients p ON p.id = r.patient_id
    ${status ? 'WHERE r.status = ?' : ''} ORDER BY r.created_at DESC LIMIT 300`).all(...(status ? [status] : []));
}));

A.post('/reports/:id/review', wrap((req) => {
  const r = db.prepare('SELECT * FROM reports WHERE id = ?').get(req.params.id) as any;
  if (!r) throw new HttpError(404, 'not-found');
  const reply = str(req.body.reply, 2000);
  db.prepare('UPDATE reports SET status = \'reviewed\', doctor_reply = ?, reviewed_at = ? WHERE id = ?').run(reply, now(), r.id);
  const rp = getPatient(r.patient_id);
  audit(req.staff, 'review-report', rp ? `${rp.last_name} ${rp.first_name}${reply ? ' (javob yozildi)' : ''}` : r.id);
  if (reply) notifyPatient(r.patient_id, `👨‍⚕️ <b>Shifokor javobi</b>:\n${esc(reply)}`);
  return { ok: true };
}));

// ---- videos ----

function readVideo(body: any) {
  const title = i18nObj(body.title, 300), description = i18nObj(body.description, 3000);
  if (!title.uz) throw bad('uz-required');
  for (const l of LANGS) { title[l] ||= title.uz; description[l] ||= description.uz; }
  const videoUrl = str(body.videoUrl, 500);
  const videoId = youtubeId(videoUrl);
  if (!videoId) throw bad('bad-video-url');
  return { title, description, videoUrl, videoId, quiz: cleanQuiz(body.quiz) };
}
A.post('/videos', wrap((req) => {
  const v = readVideo(req.body); const id = newId();
  db.prepare('INSERT INTO videos(id, title, description, video_url, video_id, quiz, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, JSON.stringify(v.title), JSON.stringify(v.description), v.videoUrl, v.videoId, JSON.stringify(v.quiz), now(), now());
  audit(req.staff, 'add-video', v.title.uz);
  return { ok: true };
}));
A.put('/videos/:id', wrap((req) => {
  const v = readVideo(req.body);
  const r = db.prepare('UPDATE videos SET title = ?, description = ?, video_url = ?, video_id = ?, quiz = ?, updated_at = ? WHERE id = ?')
    .run(JSON.stringify(v.title), JSON.stringify(v.description), v.videoUrl, v.videoId, JSON.stringify(v.quiz), now(), req.params.id);
  if (!r.changes) throw new HttpError(404, 'not-found');
  audit(req.staff, 'edit-video', v.title.uz);
  return { ok: true };
}));
A.delete('/videos/:id', wrap((req) => { db.prepare('DELETE FROM videos WHERE id = ?').run(req.params.id); audit(req.staff, 'delete-video', req.params.id); return { ok: true }; }));

// ---- pharmacies ----
const isPhotoUrl = (v: string) => /^\/uploads\/[a-f0-9-]{36}\.(jpg|png|webp)$/.test(v) || /^\/demo\/pharmacies\/p\d+\.jpg$/.test(v) || /^https:\/\/\S+$/i.test(v);
function removeUpload(url: string) {
  const m = /^\/uploads\/([a-f0-9-]{36}\.(?:jpg|png|webp))$/.exec(url || '');
  if (!m) return;
  if ((db.prepare('SELECT COUNT(*) c FROM pharmacies WHERE photo_url = ? OR gallery LIKE ?').get(url, `%${m[1]}%`) as any).c) return; // still used
  fs.rm(path.join(UPLOAD_DIR, m[1]), { force: true }, () => {});
}
function readPharmacy(body: any) {
  const name = str(body.name, 150);
  if (!name) throw bad('name-required');
  const lat = Number(body.lat), lng = Number(body.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) throw bad('bad-location');
  const photoUrl = str(body.photoUrl, 1000);
  if (photoUrl && !isPhotoUrl(photoUrl)) throw bad('bad-image-url');
  const gallery = (Array.isArray(body.gallery) ? body.gallery : []).map((u: any) => str(u, 1000)).filter(Boolean).slice(0, 12);
  if (gallery.some((u: string) => !isPhotoUrl(u))) throw bad('bad-image-url');
  return {
    name, lat, lng, photoUrl, gallery: JSON.stringify(gallery),
    address: str(body.address, 300), phone: str(body.phone, 120), hours: str(body.hours, 150),
    is24h: body.is24h ? 1 : 0, description: str(body.description, 2000),
  };
}
const getPharmacy = (id: string) => db.prepare('SELECT * FROM pharmacies WHERE id = ?').get(id) as any;

A.post('/pharmacies', wrap((req) => {
  const p = readPharmacy(req.body); const id = newId();
  db.prepare('INSERT INTO pharmacies(id, name, address, phone, hours, is_24h, description, lat, lng, photo_url, gallery, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, p.name, p.address, p.phone, p.hours, p.is24h, p.description, p.lat, p.lng, p.photoUrl, p.gallery, now(), now());
  audit(req.staff, 'add-pharmacy', p.name);
  return { id };
}));
A.put('/pharmacies/:id', wrap((req) => {
  const old = getPharmacy(req.params.id);
  if (!old) throw new HttpError(404, 'not-found');
  const p = readPharmacy(req.body);
  db.prepare('UPDATE pharmacies SET name = ?, address = ?, phone = ?, hours = ?, is_24h = ?, description = ?, lat = ?, lng = ?, photo_url = ?, gallery = ?, updated_at = ? WHERE id = ?')
    .run(p.name, p.address, p.phone, p.hours, p.is24h, p.description, p.lat, p.lng, p.photoUrl, p.gallery, now(), old.id);
  const kept = new Set([p.photoUrl, ...json<string[]>(p.gallery, [])]);
  for (const u of [old.photo_url, ...json<string[]>(old.gallery, [])]) if (u && !kept.has(u)) removeUpload(u);
  audit(req.staff, 'edit-pharmacy', p.name);
  return { ok: true };
}));
A.delete('/pharmacies/:id', wrap((req) => {
  const old = getPharmacy(req.params.id);
  if (!old) throw new HttpError(404, 'not-found');
  db.prepare('DELETE FROM pharmacies WHERE id = ?').run(old.id);
  for (const u of [old.photo_url, ...json<string[]>(old.gallery, [])]) removeUpload(u);
  audit(req.staff, 'delete-pharmacy', old.name);
  return { ok: true };
}));

function readDrug(body: any) {
  const name = str(body.name, 150);
  if (!name) throw bad('name-required');
  let price: number | null = null;
  if (body.price !== null && body.price !== undefined && String(body.price).trim() !== '') {
    price = Math.round(Number(String(body.price).replace(/[\s,]/g, '')));
    if (!Number.isFinite(price) || price < 0 || price > 100_000_000) throw bad('bad-price');
  }
  return { name, form: str(body.form, 150), price, inStock: body.inStock === false ? 0 : 1 };
}
const touchPharmacy = (id: string) => db.prepare('UPDATE pharmacies SET updated_at = ? WHERE id = ?').run(now(), id);

A.post('/pharmacies/:id/drugs', wrap((req) => {
  const ph = getPharmacy(req.params.id);
  if (!ph) throw new HttpError(404, 'not-found');
  const d = readDrug(req.body); const id = newId();
  db.prepare('INSERT INTO pharmacy_drugs(id, pharmacy_id, name, form, price, in_stock, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, ph.id, d.name, d.form, d.price, d.inStock, now());
  touchPharmacy(ph.id);
  return { drug: drugToApi(db.prepare('SELECT * FROM pharmacy_drugs WHERE id = ?').get(id)) };
}));
// Many medicines at once, pasted from Excel: one per line, "Name <tab or ;> form <tab or ;> price".
A.post('/pharmacies/:id/drugs/bulk', wrap((req) => {
  const ph = getPharmacy(req.params.id);
  if (!ph) throw new HttpError(404, 'not-found');
  const lines = String(req.body.text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean).slice(0, 2000);
  const ins = db.prepare('INSERT INTO pharmacy_drugs(id, pharmacy_id, name, form, price, in_stock, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?)');
  let added = 0; const skipped: string[] = [];
  tx(() => {
    for (const line of lines) {
      const parts = line.split(/\t|;/).map(x => x.trim());
      const name = parts[0]?.slice(0, 150);
      const priceRaw = (parts[2] ?? '').replace(/[\s,]/g, '').replace(/so'?m|сум|sum/gi, '');
      const price = priceRaw === '' ? null : Math.round(Number(priceRaw));
      if (!name || (price !== null && (!Number.isFinite(price) || price < 0))) { skipped.push(line.slice(0, 80)); continue; }
      ins.run(newId(), ph.id, name, (parts[1] || '').slice(0, 150), price, now());
      added++;
    }
  });
  if (added) { touchPharmacy(ph.id); audit(req.staff, 'import-drugs', `${ph.name}: ${added} ta`); }
  return { added, skipped };
}));
A.put('/pharmacies/:id/drugs/:drugId', wrap((req) => {
  const d = readDrug(req.body);
  const r = db.prepare('UPDATE pharmacy_drugs SET name = ?, form = ?, price = ?, in_stock = ?, updated_at = ? WHERE id = ? AND pharmacy_id = ?')
    .run(d.name, d.form, d.price, d.inStock, now(), req.params.drugId, req.params.id);
  if (!r.changes) throw new HttpError(404, 'not-found');
  touchPharmacy(req.params.id);
  return { drug: drugToApi(db.prepare('SELECT * FROM pharmacy_drugs WHERE id = ?').get(req.params.drugId)) };
}));
A.delete('/pharmacies/:id/drugs/:drugId', wrap((req) => {
  db.prepare('DELETE FROM pharmacy_drugs WHERE id = ? AND pharmacy_id = ?').run(req.params.drugId, req.params.id);
  touchPharmacy(req.params.id);
  return { ok: true };
}));

// Photo upload: the browser shrinks the picture first, so it stays well under 1 MB
// (nginx rejects bigger bodies by default).
const IMAGE_TYPES: Record<string, { ext: string; magic: (b: Buffer) => boolean }> = {
  'image/jpeg': { ext: 'jpg', magic: b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  'image/png': { ext: 'png', magic: b => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  'image/webp': { ext: 'webp', magic: b => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' },
};
A.post('/upload', express.raw({ type: Object.keys(IMAGE_TYPES), limit: '3mb' }), wrap((req) => {
  const t = IMAGE_TYPES[String(req.headers['content-type'] || '').split(';')[0].trim()];
  const buf = req.body;
  if (!t || !Buffer.isBuffer(buf) || buf.length < 100 || !t.magic(buf)) throw bad('bad-image');
  const file = `${crypto.randomUUID()}.${t.ext}`;
  fs.writeFileSync(path.join(UPLOAD_DIR, file), buf);
  return { url: `/uploads/${file}` };
}));

// ---- map key (admin only) ----
A.put('/settings/yandex-key', requireAdmin, wrap((req) => {
  const key = str(req.body.key, 100);
  if (key && !/^[A-Za-z0-9-]{8,100}$/.test(key)) throw bad('bad-key');
  setSetting('yandex_maps_key', key);
  audit(req.staff, 'yandex-key', key ? 'kiritildi' : "o'chirildi");
  return { ok: true };
}));

// ---- export (Excel-friendly CSV) ----
A.get('/export/patients.csv', (req, res) => {
  const rows = (db.prepare('SELECT * FROM patients ORDER BY last_name').all() as any[]).map(patientSummary);
  const cell = (v: any) => {
    let s = v === null || v === undefined ? '' : String(v);
    if (/^[=+\-@]/.test(s)) s = "'" + s; // stop Excel formula injection
    return `"${s.replace(/"/g, '""')}"`;
  };
  const header = ['Familiya', 'Ism', 'Otasining ismi', "Tug'ilgan sana", 'Telegram', 'Telegram ulangan', 'Faol dorilar', 'Aniqlik %', 'Bugun qolgan doza', 'Seriya (kun)', 'H-Coin', "Ro'yxatdan o'tgan", 'Oxirgi faollik'];
  const lines = rows.map(p => [p.lastName, p.firstName, p.fatherName, p.birthDate, p.telegramUsername ? '@' + p.telegramUsername : '',
    p.telegramLinked ? 'ha' : "yo'q", p.activeMeds, p.adherenceRate ?? '', p.todayPending, p.streak, p.hCoins,
    new Date(p.createdAt).toLocaleDateString('uz-UZ'), p.lastSeenAt ? new Date(p.lastSeenAt).toLocaleString('uz-UZ') : ''].map(cell).join(';'));
  audit(req.staff, 'export-patients');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="bigus-bemorlar-${localDateStr()}.csv"`);
  res.send('﻿' + [header.map(cell).join(';'), ...lines].join('\r\n'));
});

// ---- staff accounts (admin only) ----
A.get('/staff', requireAdmin, wrap(() => (db.prepare('SELECT * FROM staff ORDER BY created_at').all() as any[]).map(staffToApi)));
A.post('/staff', requireAdmin, wrap((req) => {
  const email = str(req.body.email, 200).toLowerCase(), name = str(req.body.name, 120);
  const password = String(req.body.password || '');
  const role = req.body.role === 'admin' ? 'admin' : 'doctor';
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !name) throw bad('invalid');
  if (password.length < 8) throw bad('weak-password');
  if (db.prepare('SELECT 1 FROM staff WHERE email = ?').get(email)) throw bad('email-taken');
  db.prepare('INSERT INTO staff(id, email, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(newId(), email, name, hashSecret(password), role, now());
  audit(req.staff, 'add-staff', `${name} <${email}> (${role})`);
  return { ok: true };
}));
A.delete('/staff/:id', requireAdmin, wrap((req) => {
  if (req.params.id === req.staff.id) throw bad('cannot-delete-self');
  const s = db.prepare('SELECT * FROM staff WHERE id = ?').get(req.params.id) as any;
  if (!s) throw new HttpError(404, 'not-found');
  destroySessionsFor('staff', s.id);
  db.prepare('DELETE FROM staff WHERE id = ?').run(s.id);
  audit(req.staff, 'delete-staff', s.email);
  return { ok: true };
}));
A.get('/audit', requireAdmin, wrap(() =>
  db.prepare('SELECT id, staff_name AS staffName, action, details, created_at AS createdAt FROM audit_log ORDER BY id DESC LIMIT 200').all()));

A.get('/system', wrap(() => ({
  ai: aiConfigured,
  aiError: aiStatus.lastError && aiStatus.lastError.at > aiStatus.lastOkAt ? aiStatus.lastError : null,
  telegram: telegramConfigured,
  telegramBot: getBotUsername(),
  yandexKey: !!yandexKey(),
  dbSizeKb: Math.round(fs.statSync(DB_PATH).size / 1024),
})));

// "Yaqinlar nazorati": relatives following a patient (server/care.ts)
registerCareRoutes(app);
registerCareAdminRoutes(A);

app.use('/api/admin', A);
app.use('/api', (_req, res) => res.status(404).json({ error: 'not-found' }));

// ---------- serve the built React app (npm run build) ----------
const DIST = path.join(import.meta.dirname, '..', 'dist');
if (fs.existsSync(DIST)) {
  // index.html must never be cached: after an update it names new file versions. The files
  // in /assets have a content hash in their name, so they can be cached for a long time.
  app.use(express.static(DIST, {
    index: 'index.html',
    setHeaders: (res, file) => res.setHeader('Cache-Control', file.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache'),
  }));
  app.use('/assets', (_req, res) => { res.status(404).end(); }); // an old file name: a clear 404, not the page
  app.get('*', (_req, res) => { res.setHeader('Cache-Control', 'no-cache'); res.sendFile(path.join(DIST, 'index.html')); });
}

// ---------- first start: create the first admin account ----------
if (!(db.prepare('SELECT COUNT(*) c FROM staff').get() as any).c) {
  const email = (process.env.ADMIN_EMAIL || 'admin@bigus.uz').toLowerCase();
  const password = process.env.ADMIN_PASSWORD || crypto.randomBytes(9).toString('base64url');
  db.prepare('INSERT INTO staff(id, email, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, \'admin\', ?)')
    .run(newId(), email, 'Bosh administrator', hashSecret(password), now());
  const note = path.join(path.dirname(DB_PATH), 'BIRINCHI_ADMIN.txt');
  fs.writeFileSync(note, `BIGUS birinchi admin hisobi\nEmail: ${email}\nParol: ${password}\n\nKirgandan keyin Sozlamalar bo'limida parolni almashtiring va bu faylni o'chiring.\n`);
  console.log(`\n[setup] Birinchi admin yaratildi: ${email} — parol: ${note} faylida\n`);
}

setInterval(cleanupSessions, 3600_000);
const PORT = Number(process.env.PORT || 4000);
// On a public server set HOST=127.0.0.1 so only nginx (HTTPS) can reach the app.
const HOST = process.env.HOST || '0.0.0.0';
app.listen(PORT, HOST, () => {
  console.log(`BIGUS server: http://localhost:${PORT}  (baza: ${DB_PATH})`);
  startTelegram();
});
