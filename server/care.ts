// "Yaqinlar nazorati" API: relatives (caregivers) follow a patient's doses.
//
//  Patient side (patient session):
//    POST   /api/me/caregivers/invite   → one-time 6-digit code, valid 24 h (only its hash is stored)
//    DELETE /api/me/caregivers/invite   → cancel the code
//    GET    /api/me/caregivers          → who follows me
//    DELETE /api/me/caregivers/:linkId  → remove a relative (access ends at once)
//
//  Caregiver side (caregiver session):
//    POST   /api/care/register | /api/care/login
//    GET    /api/care/me                → my account + the patients I follow (traffic-light summary)
//    POST   /api/care/link              → connect with the patient's code
//    GET    /api/care/patients/:id      → one patient's medicines and dose history (only if linked)
//    DELETE /api/care/patients/:id      → stop following
//
// Every caregiver request for a patient is checked against care_links on the server.
// A caregiver never receives the doctor's notes, the patient's messages to the doctor or AI chats.
import crypto from 'node:crypto';
import type express from 'express';
import { fmtPhone } from '../src/lib/care.ts';
import { db, newId, now, tx, medToApi } from './db.ts';
import { hashSecret, verifySecret, createSession, requirePatient, requireCaregiver, MAX_ATTEMPTS, LOCK_MINUTES, audit } from './auth.ts';
import { HttpError, bad, wrap, str, limit, hitLimit, overLimit } from './http.ts';
import { computeAdherenceInRange, computeStreak, dayIndexFor, pillsPerDay } from '../src/lib/adherence.ts';
import { todaySlots, summarise, dailySummary, normPhone, RELATIONS, alertText, whoForRelative, DAILY_SUMMARY_AT, REFILL_WARN_DAYS, NUDGES_PER_DAY, NUDGE_GAP_MIN, type CareAlert } from '../src/lib/care.ts';
import { translations } from '../src/lib/i18n.ts';
import { sendMessage, telegramConfigured, getBotUsername, caregiverLinkCode, notifyPatient } from './telegram.ts';
import { analyse } from '../src/lib/insights.ts';
import { recordDose } from './doses.ts';

export const INVITE_HOURS = 24;
const MAX_CAREGIVERS_PER_PATIENT = 10;
const MAX_PATIENTS_PER_CAREGIVER = 20;
const codeHash = (code: string) => crypto.createHash('sha256').update('bigus-care:' + code).digest('hex');

const patientMeds = (patientId: string) =>
  (db.prepare('SELECT * FROM medications WHERE patient_id = ? ORDER BY created_at').all(patientId) as any[]).map(medToApi);
const fullName = (p: any) => `${p.last_name} ${p.first_name}`;

export const caregiverToApi = (c: any) => ({ id: c.id, name: c.name, phone: c.phone, telegramLinked: !!c.telegram_chat_id, createdAt: c.created_at });

// The link row for (caregiver, patient), or a 404 — the same answer whether the patient
// does not exist or simply is not this caregiver's, so ids can't be probed.
function linkOr404(caregiverId: string, patientId: string) {
  const l = db.prepare('SELECT * FROM care_links WHERE caregiver_id = ? AND patient_id = ?').get(caregiverId, patientId) as any;
  if (!l) throw new HttpError(404, 'not-found');
  return l;
}

// =================== alerts ===================
// Events are found by looking at the patient's doses (no separate scheduler state to get out of
// sync): every minute for every followed patient, and again whenever a relative opens the page,
// so a missed dose shows up at once. Each event is stored once (UNIQUE patient/kind/key).
const tUz = (k: string) => (translations as any)[k]?.uz ?? k;
// server/.env CARE_DAILY_SUMMARY_AT=15:00 moves the summary for a rehearsal (default 21:00).
// It is sent once per day, so after a test at 15:00 the real 21:00 one won't come that day.
const SUMMARY_AT = /^([01]\d|2[0-3]):[0-5]\d$/.test(process.env.CARE_DAILY_SUMMARY_AT || '') ? process.env.CARE_DAILY_SUMMARY_AT! : DAILY_SUMMARY_AT;
const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

export function syncCareEvents(patientId: string, at = new Date()): number[] {
  const meds = patientMeds(patientId);
  const day = localDay(at);
  const slots = todaySlots(meds, at);
  const ins = db.prepare('INSERT OR IGNORE INTO care_events(patient_id, kind, key, data, created_at) VALUES (?, ?, ?, ?, ?)');
  const created: number[] = [];
  const add = (kind: string, key: string, data: any) => {
    const r = ins.run(patientId, kind, key, JSON.stringify(data), now());
    if (r.changes) created.push(Number(r.lastInsertRowid));
  };
  // 1) a dose more than 60 minutes late
  for (const sl of slots) if (sl.state === 'missed') add('missed', `${day}|${sl.medId}|${sl.time}`, { med: sl.medName, dosage: sl.dosage, time: sl.time, medId: sl.medId, day });
  // 2) the day's summary at 21:00
  //    Only doses whose time has passed are counted; a later dose (22:00) is named as "next",
  //    never as missed. Nothing scheduled today -> no summary.
  if (hhmm(at) >= SUMMARY_AT && slots.some(s => s.state !== 'skipped')) {
    const sum = dailySummary(slots);
    add('daily', day, { taken: sum.taken, total: sum.total, missed: sum.missed, next: sum.next, day });
  }
  // 3) medicine runs out in under 3 days, before the course ends (once per prescription)
  for (const m of meds) {
    if (m.status !== 'active') continue;
    const idx = dayIndexFor(m, at);
    if (idx < 0 || idx >= m.durationDays) continue;
    const daysLeft = Math.floor((m.remainingPills ?? 0) / Math.max(1, pillsPerDay(m)));
    if (daysLeft < REFILL_WARN_DAYS && daysLeft < m.durationDays - idx) add('refill', `${m.id}|${m.totalPills}`, { med: m.customName, days: daysLeft });
  }
  return created;
}

// New events also go to the relatives' Telegram (only if the clinic bot is configured and the
// relative linked it); without a token this is silently skipped — in-app alerts always work.
function sendToTelegram(patientId: string, eventIds: number[]) {
  if (!telegramConfigured || !eventIds.length) return;
  const p = db.prepare('SELECT * FROM patients WHERE id = ?').get(patientId) as any;
  const rels = db.prepare(`SELECT c.telegram_chat_id AS chat, l.relation FROM care_links l JOIN caregivers c ON c.id = l.caregiver_id
    WHERE l.patient_id = ? AND c.telegram_chat_id IS NOT NULL`).all(patientId) as any[];
  if (!p || !rels.length) return;
  for (const id of eventIds) {
    const ev = db.prepare('SELECT * FROM care_events WHERE id = ?').get(id) as any;
    if (!ev) continue;
    for (const r of rels) sendMessage(r.chat, careTelegramText(p, r.relation, ev.kind, JSON.parse(ev.data)));
  }
}
const esc = (s: string) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// The exact Telegram texts (also used by server/telegram-check.ts for a test message).
// To the relative: a missed dose, the 21:00 summary, medicine running out.
export function careTelegramText(p: { first_name: string; father_name?: string | null }, relation: string, kind: string, data: any) {
  const who = whoForRelative({ firstName: p.first_name, fatherName: p.father_name || '' }, relation, tUz);
  return `🔔 <b>BIGUS · Yaqinlar nazorati</b>\n${esc(alertText({ kind, data } as any, who, tUz))}`;
}
// To the patient: "Eslatish" from a relative.
export function nudgeTelegramText(relation: string, caregiverName: string, medName: string, time?: string | null) {
  return `🔔 <b>${esc(tUz('careRelYour_' + relation))} ${esc(caregiverName)} eslatyapti</b>: ${esc(medName)} ichish vaqti${time ? ` (${time})` : ''}`;
}

export function syncAndNotify(patientId: string) {
  try { sendToTelegram(patientId, syncCareEvents(patientId)); }
  catch (e) { console.error('[care] alerts:', e); }
}

// The relative's alerts for one patient (last 7 days). "Unread" = newer than what this relative
// has already seen and than the moment they connected.
function alertsFor(link: any, slotsNow: ReturnType<typeof todaySlots>): CareAlert[] {
  const read = (db.prepare('SELECT seen_until FROM care_reads WHERE caregiver_id = ? AND patient_id = ?').get(link.caregiver_id, link.patient_id) as any)?.seen_until ?? 0;
  const seen = Math.max(read, link.created_at);
  const today = localDay(new Date());
  const rows = db.prepare('SELECT * FROM care_events WHERE patient_id = ? AND created_at > ? ORDER BY created_at DESC, id DESC LIMIT 30')
    .all(link.patient_id, now() - 7 * 86400_000) as any[];
  return rows.map(r => {
    const data = JSON.parse(r.data || '{}');
    const resolved = r.kind === 'missed' && data.day === today
      ? slotsNow.some(sl => sl.medId === data.medId && sl.time === data.time && sl.state === 'taken') : undefined;
    return { id: r.id, kind: r.kind, createdAt: r.created_at, unread: r.created_at > seen, resolved, data: { med: data.med, dosage: data.dosage, time: data.time, taken: data.taken, total: data.total, missed: data.missed, days: data.days, next: data.next ?? null } };
  });
}

// What the caregiver's home screen shows for one patient.
export function careSummary(p: any, link: any, at = new Date()) {
  syncAndNotify(p.id);
  const meds = patientMeds(p.id);
  const started = meds.filter(m => m.status !== 'stopped' && dayIndexFor(m, at) >= 0);
  const today = new Date(at); today.setHours(0, 0, 0, 0);
  const weekFrom = new Date(today); weekFrom.setDate(weekFrom.getDate() - 6);
  return {
    id: p.id, firstName: p.first_name, lastName: p.last_name, fatherName: p.father_name,
    relation: link.relation, linkedAt: link.created_at, lastSeenAt: p.last_seen_at || null,
    today: summarise(todaySlots(meds, at)),
    week: computeAdherenceInRange(started, weekFrom, today, at).rate,
    streak: computeStreak(meds.filter(m => m.status !== 'stopped'), at),
    unread: alertsFor(link, []).filter(a => a.unread).length,
  };
}

// 7 / 30-day adherence, the 30-day chart and punctuality — worked out HERE, in the patient's
// time zone (server TZ = Asia/Tashkent), so a relative abroad gets the same days and numbers.
export function careStats(meds: any[], at = new Date()) {
  const a = analyse(meds, at);
  const started = meds.filter(m => m.status !== 'stopped' && dayIndexFor(m, at) >= 0);
  const today = new Date(at); today.setHours(0, 0, 0, 0);
  const monthFrom = new Date(today); monthFrom.setDate(monthFrom.getDate() - 29);
  return {
    week: a.week,
    month: computeAdherenceInRange(started, monthFrom, today, at).rate,
    daily: a.daily,
    punct: { total: a.punct.total, avgDelay: a.punct.avgDelay, worstTime: a.punct.worstTime, worstDelay: a.punct.worstDelay },
    camera: a.camera,
    today: localDay(at),
  };
}
const startOfToday = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); };
const localDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function patientsOf(caregiverId: string) {
  const links = db.prepare('SELECT * FROM care_links WHERE caregiver_id = ? ORDER BY created_at').all(caregiverId) as any[];
  return links.map(l => {
    const p = db.prepare('SELECT * FROM patients WHERE id = ?').get(l.patient_id) as any;
    return p ? careSummary(p, l) : null;
  }).filter(Boolean);
}

export function registerCareRoutes(app: express.Express) {
  // =================== patient side ===================
  app.post('/api/me/caregivers/invite', requirePatient, wrap((req) => {
    const p = req.patient;
    hitLimit('care-invite:' + p.id, 20, 3600_000);
    const count = (db.prepare('SELECT COUNT(*) c FROM care_links WHERE patient_id = ?').get(p.id) as any).c;
    if (count >= MAX_CAREGIVERS_PER_PATIENT) throw bad('too-many-caregivers');
    return tx(() => {
      db.prepare('DELETE FROM care_invites WHERE patient_id = ? OR expires_at < ?').run(p.id, now()); // one live code per patient
      let code = '';
      for (let i = 0; i < 20 && !code; i++) {
        const c = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
        if (!db.prepare('SELECT 1 FROM care_invites WHERE code_hash = ?').get(codeHash(c))) code = c;
      }
      if (!code) throw new HttpError(503, 'try-again');
      const expiresAt = now() + INVITE_HOURS * 3600_000;
      db.prepare('INSERT INTO care_invites(code_hash, patient_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(codeHash(code), p.id, now(), expiresAt);
      return { code, expiresAt };
    });
  }));

  app.delete('/api/me/caregivers/invite', requirePatient, wrap((req) => {
    db.prepare('DELETE FROM care_invites WHERE patient_id = ?').run(req.patient.id);
    return { ok: true };
  }));

  app.get('/api/me/caregivers', requirePatient, wrap((req) => {
    const rows = db.prepare(`SELECT l.id AS linkId, l.relation, l.created_at AS createdAt, c.name, c.phone
      FROM care_links l JOIN caregivers c ON c.id = l.caregiver_id WHERE l.patient_id = ? ORDER BY l.created_at`).all(req.patient.id);
    const inv = db.prepare('SELECT expires_at FROM care_invites WHERE patient_id = ? AND expires_at > ?').get(req.patient.id, now()) as any;
    return { caregivers: rows, inviteExpiresAt: inv?.expires_at ?? null };
  }));

  app.delete('/api/me/caregivers/:linkId', requirePatient, wrap((req) => {
    const l = db.prepare(`SELECT l.*, c.name FROM care_links l JOIN caregivers c ON c.id = l.caregiver_id
      WHERE l.id = ? AND l.patient_id = ?`).get(req.params.linkId, req.patient.id) as any;
    if (!l) throw new HttpError(404, 'not-found');
    endLink(l);
    audit({ name: `Bemor: ${fullName(req.patient)}` }, 'care-unlink', `${l.name} (${tUz('careRel_' + l.relation)}) — bemor o'chirdi`, { patientId: req.patient.id, caregiverId: l.caregiver_id });
    return { ok: true };
  }));

  // Nudges from relatives not yet seen (last 12 hours). The patient's app polls this every
  // 2 seconds while it is open AND a relative is connected (`watched`), every 30 s otherwise —
  // so a nudge reaches the patient's screen in under 3 seconds. Two indexed lookups, very cheap.
  app.get('/api/me/nudges', requirePatient, wrap((req) => ({
    // "watched": a relative is connected OR a code is out (someone may connect any moment) — the
    // app then checks every 2 s, so even the first nudge after connecting shows in under 3 s.
    watched: !!db.prepare('SELECT 1 FROM care_links WHERE patient_id = ? LIMIT 1').get(req.patient.id)
      || !!db.prepare('SELECT 1 FROM care_invites WHERE patient_id = ? AND expires_at > ? LIMIT 1').get(req.patient.id, now()),
    nudges: db.prepare(`SELECT n.id, n.med_name AS medName, n.time, n.created_at AS createdAt, c.name AS fromName, l.relation
      FROM care_nudges n JOIN caregivers c ON c.id = n.caregiver_id
      JOIN care_links l ON l.caregiver_id = n.caregiver_id AND l.patient_id = n.patient_id
      WHERE n.patient_id = ? AND n.seen_at IS NULL AND n.created_at > ? ORDER BY n.created_at`).all(req.patient.id, now() - 12 * 3600_000),
  })));

  // The nudge was on the patient's screen -> the relative sees "Ko'rildi ✓".
  app.post('/api/me/nudges/:id/seen', requirePatient, wrap((req) => {
    const r = db.prepare('UPDATE care_nudges SET seen_at = ? WHERE id = ? AND patient_id = ? AND seen_at IS NULL').run(now(), req.params.id, req.patient.id);
    if (!r.changes && !db.prepare('SELECT 1 FROM care_nudges WHERE id = ? AND patient_id = ?').get(req.params.id, req.patient.id)) throw new HttpError(404, 'not-found');
    return { ok: true };
  }));

  // =================== caregiver side ===================
  app.post('/api/care/register', wrap((req) => {
    const name = str(req.body.name, 80), phone = normPhone(str(req.body.phone, 30));
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    if (name.length < 2) throw bad('name-required');
    if (!phone) throw bad('bad-phone');
    if (password.length < 6 || password.length > 200) throw bad('weak-password');
    limit(req, 'care-register', 10, 3600_000);
    if (db.prepare('SELECT 1 FROM caregivers WHERE phone = ?').get(phone)) throw bad('phone-taken');
    const id = newId();
    db.prepare('INSERT INTO caregivers(id, name, phone, password_hash, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, name, phone, hashSecret(password), now(), now());
    const c = db.prepare('SELECT * FROM caregivers WHERE id = ?').get(id);
    return { token: createSession('caregiver', id), caregiver: caregiverToApi(c) };
  }));

  app.post('/api/care/login', wrap((req) => {
    const phone = normPhone(str(req.body.phone, 30));
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    limit(req, 'care-login', 30, 15 * 60_000);
    const c = phone ? db.prepare('SELECT * FROM caregivers WHERE phone = ?').get(phone) as any : null;
    if (!c) { hashSecret('timing-equaliser'); throw new HttpError(401, 'wrong-credentials'); }
    if (c.locked_until > now()) throw new HttpError(429, 'locked');
    if (!verifySecret(password, c.password_hash)) {
      const fails = c.failed_count + 1;
      db.prepare('UPDATE caregivers SET failed_count = ?, locked_until = ? WHERE id = ?')
        .run(fails >= MAX_ATTEMPTS ? 0 : fails, fails >= MAX_ATTEMPTS ? now() + LOCK_MINUTES * 60_000 : 0, c.id);
      throw new HttpError(401, fails >= MAX_ATTEMPTS ? 'locked' : 'wrong-credentials');
    }
    db.prepare('UPDATE caregivers SET failed_count = 0, locked_until = 0, last_seen_at = ? WHERE id = ?').run(now(), c.id);
    return { token: createSession('caregiver', c.id), caregiver: caregiverToApi(c) };
  }));

  app.get('/api/care/me', requireCaregiver, wrap((req) => ({
    caregiver: caregiverToApi(req.caregiver),
    patients: patientsOf(req.caregiver.id),
    features: { telegram: telegramConfigured && !!getBotUsername() },
  })));

  app.post('/api/care/telegram-link', requireCaregiver, wrap((req) => {
    if (!telegramConfigured || !getBotUsername()) throw bad('telegram-off');
    return { url: `https://t.me/${getBotUsername()}?start=c_${caregiverLinkCode(req.caregiver.id)}` };
  }));

  // The relative opened the alerts: everything up to now is read (the red badge goes away).
  app.post('/api/care/patients/:id/alerts/read', requireCaregiver, wrap((req) => {
    const l = linkOr404(req.caregiver.id, req.params.id);
    db.prepare(`INSERT INTO care_reads(caregiver_id, patient_id, seen_until) VALUES (?, ?, ?)
      ON CONFLICT(caregiver_id, patient_id) DO UPDATE SET seen_until = excluded.seen_until`).run(req.caregiver.id, l.patient_id, now());
    return { ok: true };
  }));

  // Connecting with the patient's code. Guessing is limited three ways: per IP, per
  // caregiver account, and a server-wide cap on wrong codes.
  app.post('/api/care/link', requireCaregiver, wrap((req) => {
    const c = req.caregiver;
    const code = str(req.body.code, 12).replace(/\s/g, '');
    const relation = RELATIONS.includes(req.body.relation) ? req.body.relation : null;
    if (!/^\d{6}$/.test(code)) throw bad('bad-code');
    if (!relation) throw bad('bad-relation');
    if (overLimit('care-link-fail', 300, 3600_000)) throw new HttpError(429, 'too-many');
    limit(req, 'care-link', 10, 15 * 60_000);
    hitLimit('care-link-c:' + c.id, 10, 3600_000);
    const inv = db.prepare('SELECT * FROM care_invites WHERE code_hash = ? AND expires_at > ?').get(codeHash(code), now()) as any;
    if (!inv) { try { hitLimit('care-link-fail', 300, 3600_000); } catch { /* counted */ } throw bad('bad-code'); }
    if (db.prepare('SELECT 1 FROM care_links WHERE caregiver_id = ? AND patient_id = ?').get(c.id, inv.patient_id)) throw bad('already-linked');
    if ((db.prepare('SELECT COUNT(*) n FROM care_links WHERE caregiver_id = ?').get(c.id) as any).n >= MAX_PATIENTS_PER_CAREGIVER) throw bad('too-many-patients');
    const p = db.prepare('SELECT * FROM patients WHERE id = ?').get(inv.patient_id) as any;
    if (!p) throw bad('bad-code');
    const id = newId();
    tx(() => {
      db.prepare('DELETE FROM care_invites WHERE code_hash = ?').run(inv.code_hash); // one-time
      db.prepare('INSERT INTO care_links(id, patient_id, caregiver_id, relation, created_at) VALUES (?, ?, ?, ?, ?)').run(id, p.id, c.id, relation, now());
    });
    audit({ name: `Nazoratchi: ${c.name}` }, 'care-link', `${fullName(p)} ← ${c.name} (${tUz('careRel_' + relation)})`, { patientId: p.id, caregiverId: c.id });
    return { patient: careSummary(p, db.prepare('SELECT * FROM care_links WHERE id = ?').get(id)) };
  }));

  app.get('/api/care/patients/:id', requireCaregiver, wrap((req) => {
    const l = linkOr404(req.caregiver.id, req.params.id);
    const p = db.prepare('SELECT * FROM patients WHERE id = ?').get(l.patient_id) as any;
    if (!p) throw new HttpError(404, 'not-found');
    const meds = patientMeds(p.id);
    return {
      patient: { ...careSummary(p, l), fullName: `${p.last_name} ${p.first_name} ${p.father_name}`, birthDate: p.birth_date },
      meds,
      // Today's doses and the statistics are worked out on the server (Tashkent time), so a son
      // working abroad sees the same "missed / due" and the same days as the patient.
      slots: todaySlots(meds),
      stats: careStats(meds),
      alerts: alertsFor(l, todaySlots(meds)),
      nudges: db.prepare(`SELECT id, med_id AS medId, med_name AS medName, time, created_at AS createdAt, seen_at AS seenAt FROM care_nudges
        WHERE caregiver_id = ? AND patient_id = ? AND created_at >= ? ORDER BY created_at`).all(req.caregiver.id, p.id, startOfToday()),
    };
  }));

  // "Dorini o'zim berdim": the relative gave today's dose. Same server rules as the patient's own
  // marking (only today, active course, not over the day's count); recorded as method 'caregiver',
  // counts for adherence but earns no H-Coins, and goes into the audit log.
  app.post('/api/care/patients/:id/doses', requireCaregiver, wrap((req) => {
    const l = linkOr404(req.caregiver.id, req.params.id);
    hitLimit('care-dose:' + req.caregiver.id, 60, 3600_000);
    const r = recordDose(l.patient_id, str(req.body.medId, 64), 'caregiver');
    const p = db.prepare('SELECT * FROM patients WHERE id = ?').get(l.patient_id) as any;
    audit({ name: `Nazoratchi: ${req.caregiver.name}` }, 'care-dose', `${fullName(p)}: ${r.medName} ${r.slotTime} — yaqini berdi (${tUz('careRel_' + l.relation)})`, { patientId: l.patient_id, caregiverId: req.caregiver.id });
    return { ok: true };
  }));

  // "Eslatish": the relative nudges the patient about a dose. A few a day at most (no spam);
  // the patient sees it on screen ("Qizingiz Dilnoza eslatyapti..."), and in Telegram if linked.
  app.post('/api/care/patients/:id/nudge', requireCaregiver, wrap((req) => {
    const l = linkOr404(req.caregiver.id, req.params.id);
    const med = patientMeds(l.patient_id).find(m => m.id === str(req.body.medId, 64));
    if (!med) throw new HttpError(404, 'not-found');
    if (med.status !== 'active') throw bad('course-stopped');
    const today = db.prepare('SELECT created_at FROM care_nudges WHERE caregiver_id = ? AND patient_id = ? AND created_at >= ? ORDER BY created_at DESC')
      .all(req.caregiver.id, l.patient_id, startOfToday()) as any[];
    if (today.length >= NUDGES_PER_DAY) throw bad('nudge-limit');
    if (today[0] && now() - today[0].created_at < NUDGE_GAP_MIN * 60_000) throw bad('nudge-wait');
    const slot = todaySlots([med]).find(sl => sl.state !== 'taken' && sl.state !== 'skipped');
    const id = newId();
    db.prepare('INSERT INTO care_nudges(id, patient_id, caregiver_id, med_id, med_name, time, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, l.patient_id, req.caregiver.id, med.id, med.customName, slot?.time || '', now());
    const p = db.prepare('SELECT * FROM patients WHERE id = ?').get(l.patient_id) as any;
    audit({ name: `Nazoratchi: ${req.caregiver.name}` }, 'care-nudge', `${fullName(p)}: ${med.customName} ${slot?.time || ''} — eslatdi (${tUz('careRel_' + l.relation)})`, { patientId: l.patient_id, caregiverId: req.caregiver.id });
    notifyPatient(l.patient_id, nudgeTelegramText(l.relation, req.caregiver.name, med.customName, slot?.time));
    return { ok: true };
  }));

  app.delete('/api/care/patients/:id', requireCaregiver, wrap((req) => {
    const l = linkOr404(req.caregiver.id, req.params.id);
    const p = db.prepare('SELECT * FROM patients WHERE id = ?').get(l.patient_id) as any;
    endLink(l);
    audit({ name: `Nazoratchi: ${req.caregiver.name}` }, 'care-unlink', `${p ? fullName(p) : l.patient_id} — nazoratchi o'zi uzdi`, { patientId: l.patient_id, caregiverId: req.caregiver.id });
    return { ok: true };
  }));
}

// Ending a link works the same whoever ends it (the patient, the relative or staff): access goes
// at once, and so does the relative's "alerts read up to" mark, so a later re-link starts clean.
function endLink(l: { id: string; caregiver_id: string; patient_id: string }) {
  tx(() => {
    db.prepare('DELETE FROM care_links WHERE id = ?').run(l.id);
    db.prepare('DELETE FROM care_reads WHERE caregiver_id = ? AND patient_id = ?').run(l.caregiver_id, l.patient_id);
  });
}

// =================== admin panel (staff session, mounted under /api/admin) ===================
//   GET    /api/admin/patients/:id/caregivers          → the "Nazoratchilar" block: who follows the
//                                                        patient, their activity, and the journal
//   DELETE /api/admin/patients/:id/caregivers/:linkId  → a doctor / nurse ends a relative's access
// Staff see the relative's name, phone and relation — never their password or sessions.
const CARE_ACTIONS = ['care-link', 'care-unlink', 'care-dose', 'care-nudge'];
const WEEK = 7 * 86400_000;

export function careAdminData(patientId: string) {
  const p = db.prepare('SELECT * FROM patients WHERE id = ?').get(patientId) as any;
  if (!p) throw new HttpError(404, 'not-found');
  const since = now() - WEEK;
  const caregivers = (db.prepare(`SELECT l.id AS linkId, l.relation, l.created_at AS linkedAt, c.id AS caregiverId, c.name, c.phone,
      c.last_seen_at AS lastSeenAt, c.telegram_chat_id IS NOT NULL AS telegramLinked
    FROM care_links l JOIN caregivers c ON c.id = l.caregiver_id WHERE l.patient_id = ? ORDER BY l.created_at`).all(p.id) as any[])
    .map(r => {
      const nudges = db.prepare('SELECT COUNT(*) n, SUM(seen_at IS NOT NULL) seen FROM care_nudges WHERE patient_id = ? AND caregiver_id = ? AND created_at >= ?')
        .get(p.id, r.caregiverId, since) as any;
      const gave = (db.prepare(`SELECT COUNT(*) n FROM audit_log WHERE patient_id = ? AND caregiver_id = ? AND action = 'care-dose' AND created_at >= ?`)
        .get(p.id, r.caregiverId, since) as any).n;
      return { ...r, phone: fmtPhone(r.phone), telegramLinked: !!r.telegramLinked, nudges7d: nudges.n || 0, nudgesSeen7d: nudges.seen || 0, gave7d: gave };
    });
  // Journal: entries recorded with this patient's id, plus older care entries (before the
  // patient_id column existed) that name the patient at the start of their details.
  const ph = CARE_ACTIONS.map(() => '?').join(',');
  const journal = db.prepare(`SELECT id, action, details, staff_name AS who, created_at AS createdAt FROM audit_log
    WHERE action IN (${ph}) AND (patient_id = ? OR (patient_id IS NULL AND (details LIKE ? ESCAPE '\\' OR details LIKE ? ESCAPE '\\' OR details LIKE ? ESCAPE '\\')))
    ORDER BY id DESC LIMIT 100`).all(...CARE_ACTIONS, p.id, ...[': ', ' ← ', ' — '].map(sep => likePrefix(fullName(p) + sep))) as any[];
  const inv = db.prepare('SELECT expires_at FROM care_invites WHERE patient_id = ? AND expires_at > ?').get(p.id, now()) as any;
  return { caregivers, journal, inviteExpiresAt: inv?.expires_at ?? null };
}
const likePrefix = (s: string) => s.replace(/[\\%_]/g, m => '\\' + m) + '%';

export function registerCareAdminRoutes(A: express.Router) {
  A.get('/patients/:id/caregivers', wrap((req) => careAdminData(req.params.id)));

  A.delete('/patients/:id/caregivers/:linkId', wrap((req) => {
    const l = db.prepare(`SELECT l.*, c.name FROM care_links l JOIN caregivers c ON c.id = l.caregiver_id
      WHERE l.id = ? AND l.patient_id = ?`).get(req.params.linkId, req.params.id) as any;
    if (!l) throw new HttpError(404, 'not-found');
    const p = db.prepare('SELECT * FROM patients WHERE id = ?').get(l.patient_id) as any;
    endLink(l);   // access ends at once
    audit(req.staff, 'care-unlink', `${p ? fullName(p) : l.patient_id}: ${l.name} (${tUz('careRel_' + l.relation)}) — xodim uzdi`,
      { patientId: l.patient_id, caregiverId: l.caregiver_id });
    return { ok: true };
  }));
}

// Every minute: look for new alerts of every followed patient (and tell their relatives).
setInterval(() => {
  for (const r of db.prepare('SELECT DISTINCT patient_id FROM care_links').all() as any[]) syncAndNotify(r.patient_id);
  db.prepare('DELETE FROM care_events WHERE created_at < ?').run(now() - 30 * 86400_000);
}, 60_000).unref();

// Expired codes are useless; keep the table small.
setInterval(() => db.prepare('DELETE FROM care_invites WHERE expires_at < ?').run(now()), 3600_000).unref();
