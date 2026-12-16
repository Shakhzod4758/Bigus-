// BIGUS AI actions — the model can only PROPOSE; the server writes only after the patient confirms.
//
//   mark_dose      → "Lizinopril 09:00 dozasini belgilaymanmi?"  → recordDose(…, 'voice' | 'chat')
//   message_doctor → "Shifokorga yuboraymi: «…»?"                → a row in reports (as POST /api/reports)
//   next_dose / find_medicine → read-only, shown as cards
//
// A proposal is a row in ai_actions (pending, 10 minutes). It is carried out ONLY by
//   - POST /api/ai/actions/:id/confirm (the "Ha" button), or
//   - the patient's next chat message being a plain "ha / да / yes" (checked here, without the model).
// The dose rules are recordDose's own (only today, active course, not over the day's count).
import { db, newId, now, medToApi } from './db.ts';
import { recordDose } from './doses.ts';
import { HttpError } from './http.ts';
import { pillsPerDay, dayIndexFor, takenOn } from '../src/lib/adherence.ts';
import { todaySlots } from '../src/lib/care.ts';
import { normText as norm } from '../src/lib/search.ts';

export const ACTION_TTL_MS = 10 * 60_000;
export type AskMethod = 'voice' | 'chat';

// What the chat shows under a reply (rendered by src/components/ai/ChatCards.tsx).
export type ChatCard =
  | { type: 'confirm'; actionId: string; kind: 'mark_dose'; med: string; dosage: string; time: string; expiresAt: number }
  | { type: 'confirm'; actionId: string; kind: 'message_doctor'; text: string; severity: string; expiresAt: number }
  | { type: 'done'; kind: 'mark_dose'; med: string; time: string; method: AskMethod }
  | { type: 'done'; kind: 'message_doctor'; text: string }
  | { type: 'cancelled' }
  | { type: 'pharmacies'; query: string; total: number; items: { name: string; priceUZS: number | null; inStock: boolean; where: string }[] }
  | { type: 'next_dose'; items: { med: string; dosage: string; time: string; day: 'today' | 'tomorrow'; late: boolean }[] }
  | { type: 'emergency' };

const medsOf = (patientId: string) =>
  (db.prepare('SELECT * FROM medications WHERE patient_id = ? ORDER BY created_at').all(patientId) as any[]).map(medToApi);

// The patient's medicine the model means: by id (from PATIENT DATA), else by name.
function resolveMed(patientId: string, input: any): { med?: any; error?: string; candidates?: string[] } {
  const meds = medsOf(patientId);
  const id = typeof input?.medication_id === 'string' ? input.medication_id : '';
  if (id) {
    const m = meds.find(x => x.id === id);
    if (m) return { med: m };
  }
  const q = norm(String(input?.medicine || '').slice(0, 80));
  if (q.length < 2) return { error: 'which-medicine', candidates: meds.filter(m => m.status === 'active').map(m => m.customName) };
  const hits = meds.filter(m => { const n = norm(m.customName); return n.includes(q) || q.includes(n); });
  const active = hits.filter(m => m.status === 'active');
  if (active.length === 1) return { med: active[0] };
  if (active.length > 1) return { error: 'ambiguous', candidates: active.map(m => m.customName) };
  if (hits.length) return { med: hits[0] };   // stopped course: recordDose's check explains it
  return { error: 'not-found', candidates: meds.filter(m => m.status === 'active').map(m => m.customName) };
}

// recordDose's rules, checked BEFORE proposing (so the patient is never asked about an impossible dose).
function doseProblem(med: any): string | null {
  if (med.status !== 'active') return 'course-stopped';
  const idx = dayIndexFor(med);
  if (idx < 0 || idx >= med.durationDays) return 'not-today';
  if (takenOn(med, idx) >= pillsPerDay(med)) return 'already-taken';
  return null;
}
const nextOpenSlot = (med: any) => todaySlots([med]).find(s => s.state !== 'taken' && s.state !== 'skipped')?.time ?? '';

function newPending(patientId: string, kind: string, payload: any, method: AskMethod) {
  // one question at a time: a new proposal replaces an unanswered one
  db.prepare("UPDATE ai_actions SET status = 'cancelled' WHERE patient_id = ? AND status = 'pending'").run(patientId);
  const id = newId(), exp = now() + ACTION_TTL_MS;
  db.prepare('INSERT INTO ai_actions(id, patient_id, kind, payload, method, status, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, patientId, kind, JSON.stringify(payload), method, 'pending', now(), exp);
  return { id, exp };
}

const AWAIT = 'Shown to the patient with "Ha" / "Yo\'q" buttons. Ask them to confirm (they can also answer "ha"). It is NOT done yet — never say it is done.';

export function proposeMarkDose(patientId: string, input: any, method: AskMethod): { result: unknown; card?: ChatCard } {
  const r = resolveMed(patientId, input);
  if (!r.med) return { result: { error: r.error, patientMedicines: r.candidates, hint: 'Ask which medicine.' } };
  const problem = doseProblem(r.med);
  if (problem) return { result: { error: problem, medicine: r.med.customName, hint: problem === 'already-taken' ? "All of today's doses of this medicine are already marked." : problem === 'not-today' ? 'This course has no dose today.' : 'The doctor stopped this course.' } };
  const time = nextOpenSlot(r.med);
  const { id, exp } = newPending(patientId, 'mark_dose', { medId: r.med.id, med: r.med.customName, dosage: r.med.dosage || '', time }, method);
  return {
    result: { status: 'awaiting_confirmation', question: `${r.med.customName} ${time}`, note: AWAIT },
    card: { type: 'confirm', actionId: id, kind: 'mark_dose', med: r.med.customName, dosage: r.med.dosage || '', time, expiresAt: exp },
  };
}

export function proposeMessageDoctor(patientId: string, input: any, method: AskMethod): { result: unknown; card?: ChatCard } {
  const text = String(input?.text || '').trim().slice(0, 1000);
  if (text.length < 3) return { result: { error: 'empty', hint: 'Ask what to tell the doctor.' } };
  const severity = ['mild', 'moderate', 'severe'].includes(input?.severity) ? input.severity : 'mild';
  const { id, exp } = newPending(patientId, 'message_doctor', { text, severity }, method);
  return {
    result: { status: 'awaiting_confirmation', message: text, severity, note: AWAIT },
    card: { type: 'confirm', actionId: id, kind: 'message_doctor', text, severity, expiresAt: exp },
  };
}

export function pendingAction(patientId: string) {
  return db.prepare("SELECT * FROM ai_actions WHERE patient_id = ? AND status = 'pending' AND expires_at > ? ORDER BY created_at DESC LIMIT 1")
    .get(patientId, now()) as any;
}

// Carry out a confirmed proposal. Only the owner can, only once, only while it is fresh.
export function confirmAction(patientId: string, id: string): ChatCard {
  const a = db.prepare('SELECT * FROM ai_actions WHERE id = ? AND patient_id = ?').get(id, patientId) as any;
  if (!a) throw new HttpError(404, 'not-found');
  if (a.status !== 'pending') throw new HttpError(409, a.status === 'done' ? 'already-done' : 'not-pending');
  if (a.expires_at <= now()) {
    db.prepare("UPDATE ai_actions SET status = 'cancelled' WHERE id = ?").run(id);
    throw new HttpError(410, 'expired');
  }
  const p = JSON.parse(a.payload);
  // claim it first, so a double tap can't write twice
  const claimed = db.prepare("UPDATE ai_actions SET status = 'done' WHERE id = ? AND status = 'pending'").run(id);
  if (!claimed.changes) throw new HttpError(409, 'already-done');
  try {
    if (a.kind === 'mark_dose') {
      const r = recordDose(patientId, p.medId, a.method as AskMethod);   // all of recordDose's rules apply again
      const card: ChatCard = { type: 'done', kind: 'mark_dose', med: p.med, time: r.slotTime || p.time, method: a.method };
      db.prepare('UPDATE ai_actions SET result = ? WHERE id = ?').run(JSON.stringify(card), id);
      return card;
    }
    db.prepare('INSERT INTO reports(id, patient_id, medication_id, text, severity, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(newId(), patientId, null, p.text, p.severity, now());
    const card: ChatCard = { type: 'done', kind: 'message_doctor', text: p.text };
    db.prepare('UPDATE ai_actions SET result = ? WHERE id = ?').run(JSON.stringify(card), id);
    return card;
  } catch (e) {
    db.prepare("UPDATE ai_actions SET status = 'failed', result = ? WHERE id = ?").run(String((e as any)?.code || (e as any)?.message || e), id);
    throw e;
  }
}

export function cancelAction(patientId: string, id: string): ChatCard {
  const r = db.prepare("UPDATE ai_actions SET status = 'cancelled' WHERE id = ? AND patient_id = ? AND status = 'pending'").run(id, patientId);
  if (!r.changes && !db.prepare('SELECT 1 FROM ai_actions WHERE id = ? AND patient_id = ?').get(id, patientId)) throw new HttpError(404, 'not-found');
  return { type: 'cancelled' };
}

// A plain yes / no to the pending question, typed or spoken. Short messages only: "ha, lekin
// boshim aylanyapti" is a new question for the model, not a confirmation.
const clean = (s: string) => String(s || '').toLowerCase().replace(/[‘’ʻʼ`]/g, "'").replace(/[.,!?;:«»"()]/g, ' ').replace(/\s+/g, ' ').trim();
const YES = /^(ha+|xa+|ҳа|ха|ha ha|ha albatta|albatta|mayli|bo'pti|boʻpti|bopti|tasdiqlayman|ha belgila|belgila|ha yubor|yubor|ha to'g'ri|to'g'ri|да|да да|ага|конечно|подтверждаю|yes|yep|yeah|sure|ok|okay|ок)( (ha|iltimos|please|пожалуйста|rahmat))?$/;
const NO = /^(yo'q|yoq|йўқ|йук|kerak emas|bekor|bekor qil|нет|не надо|отмена|no|nope|cancel)( (rahmat|спасибо|thanks))?$/;
export const isYes = (s: string) => YES.test(clean(s));
export const isNo = (s: string) => NO.test(clean(s));

// next_dose: today's next doses (Tashkent time), or tomorrow's first ones.
export function nextDoses(patientId: string): ChatCard & { type: 'next_dose' } {
  const meds = medsOf(patientId).filter(m => m.status === 'active');
  const open = todaySlots(meds).filter(s => s.state === 'upcoming' || s.state === 'due' || s.state === 'missed');
  const items: { med: string; dosage: string; time: string; day: 'today' | 'tomorrow'; late: boolean }[] = [];
  const firstUp = open.find(s => s.state === 'upcoming');
  for (const s of open) if (s.state !== 'upcoming' || s === firstUp) items.push({ med: s.medName, dosage: s.dosage, time: s.time, day: 'today', late: s.state !== 'upcoming' });
  if (!firstUp) {
    const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1); tomorrow.setHours(0, 1, 0, 0);
    const t = todaySlots(meds, tomorrow).filter(s => s.state === 'upcoming').sort((a, b) => a.time.localeCompare(b.time));
    for (const s of t.filter(x => x.time === t[0]?.time)) items.push({ med: s.medName, dosage: s.dosage, time: s.time, day: 'tomorrow', late: false });
  }
  return { type: 'next_dose', items: items.slice(0, 4) };
}
