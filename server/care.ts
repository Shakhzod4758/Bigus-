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
import { db, newId, now, tx, medToApi } from './db.ts';
import { hashSecret, verifySecret, createSession, requirePatient, requireCaregiver, MAX_ATTEMPTS, LOCK_MINUTES, audit } from './auth.ts';
import { HttpError, bad, wrap, str, limit, hitLimit, overLimit } from './http.ts';
import { computeAdherenceInRange, computeStreak, dayIndexFor } from '../src/lib/adherence.ts';
import { todaySlots, summarise, normPhone, RELATIONS } from '../src/lib/care.ts';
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

// What the caregiver's home screen shows for one patient.
export function careSummary(p: any, link: any, at = new Date()) {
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
    db.prepare('DELETE FROM care_links WHERE id = ?').run(l.id);
    audit({ name: `Bemor: ${fullName(req.patient)}` }, 'care-unlink', `${l.name} (${l.relation}) — bemor o'chirdi`);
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
  })));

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
    audit({ name: `Nazoratchi: ${c.name}` }, 'care-link', `${fullName(p)} ← ${c.name} (${relation})`);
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
    audit({ name: `Nazoratchi: ${req.caregiver.name}` }, 'care-dose', `${fullName(p)}: ${r.medName} ${r.slotTime} — yaqini berdi (${l.relation})`);
    return { ok: true };
  }));

  app.delete('/api/care/patients/:id', requireCaregiver, wrap((req) => {
    const l = linkOr404(req.caregiver.id, req.params.id);
    const p = db.prepare('SELECT * FROM patients WHERE id = ?').get(l.patient_id) as any;
    db.prepare('DELETE FROM care_links WHERE id = ?').run(l.id);
    audit({ name: `Nazoratchi: ${req.caregiver.name}` }, 'care-unlink', `${p ? fullName(p) : l.patient_id} — nazoratchi o'zi uzdi`);
    return { ok: true };
  }));
}

// Expired codes are useless; keep the table small.
setInterval(() => db.prepare('DELETE FROM care_invites WHERE expires_at < ?').run(now()), 3600_000).unref();
