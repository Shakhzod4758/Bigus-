// What BIGUS AI knows about a patient, and the pharmacy lookup it can call.
// Kept apart from index.ts so it can be tested without starting the server.
import { db, medToApi } from './db.ts';
import { pillsPerDay, dayIndexFor, takenOn, computeAdherence, localDateStr } from '../src/lib/adherence.ts';
import { normText as norm } from '../src/lib/search.ts';

const patientMeds = (id: string) =>
  (db.prepare('SELECT * FROM medications WHERE patient_id = ? ORDER BY created_at').all(id) as any[]).map(medToApi);
const getPatient = (id: string) => db.prepare('SELECT * FROM patients WHERE id = ?').get(id) as any;

// Everything the assistant needs to answer about THIS patient, read fresh for every question
// (the old prompt only had medicine names, so it guessed schedules, doses and today's status).
const FREQ_UZ: Record<string, string> = { onceDaily: 'once a day', twiceDaily: 'twice a day', thriceDaily: '3 times a day', fourDaily: '4 times a day' };
export function patientContext(patientId: string): string {
  const p = getPatient(patientId);
  const meds = patientMeds(patientId);
  const nowD = new Date();
  const hhmm = nowD.toTimeString().slice(0, 5);
  const lines: string[] = [];
  lines.push(`Now: ${localDateStr()} ${hhmm} (Tashkent time). Patient: ${p.first_name} ${p.last_name}. H-Coins: ${p.h_coins}. Streak: ${p.streak} day(s) in a row with all doses taken.`);
  const active = meds.filter(m => m.status === 'active');
  const adh = computeAdherence(active.length ? active : meds).rate;
  if (adh !== null) lines.push(`Overall adherence (doses taken on time so far): ${adh}%.`);
  if (!meds.length) lines.push('No medicines have been prescribed in BIGUS yet.');
  for (const m of meds) {
    const idx = dayIndexFor(m), ppd = pillsPerDay(m);
    const state = m.status === 'stopped' ? 'STOPPED by the doctor' : idx < 0 ? `starts on ${m.startDate}` : idx >= m.durationDays ? 'course finished' : `day ${idx + 1} of ${m.durationDays}`;
    const parts = [`- ${m.customName}${m.dosage ? ` ${m.dosage}` : ''} [id: ${m.id}]: ${FREQ_UZ[m.frequencyKey] || m.frequencyKey} at ${m.scheduledTimes.join(', ') || '—'}; ${state}`];
    if (m.status === 'active' && idx >= 0 && idx < m.durationDays) {
      const taken = takenOn(m, idx);
      const due = m.scheduledTimes.filter((t: string) => t <= hhmm).length;
      const next = m.scheduledTimes.find((t: string) => t > hhmm);
      parts.push(`today taken ${taken} of ${ppd}${taken < due ? ` (${due - taken} dose(s) already due and NOT marked)` : ''}${next && taken < ppd ? `, next at ${next}` : ''}`);
      const daysLeft = Math.floor(m.remainingPills / Math.max(1, ppd));
      parts.push(`pills left ${m.remainingPills} (~${daysLeft} day(s))`);
      const rate = computeAdherence([m]).rate;
      if (rate !== null) parts.push(`adherence ${rate}%`);
    }
    if (m.instructions) parts.push(`doctor's instructions: "${m.instructions}"`);
    lines.push(parts.join('; ') + '.');
  }
  const reps = db.prepare('SELECT text, doctor_reply, status, created_at FROM reports WHERE patient_id = ? ORDER BY created_at DESC LIMIT 2').all(patientId) as any[];
  for (const r of reps) lines.push(`Message to doctor (${localDateStr(new Date(r.created_at))}): "${String(r.text).slice(0, 200)}"${r.doctor_reply ? ` — doctor replied: "${String(r.doctor_reply).slice(0, 300)}"` : r.status === 'new' ? ' — not answered yet' : ''}.`);
  return lines.join('\n');
}

// Tool for the assistant: which pharmacies in BIGUS list a medicine, at what price.
export function findMedicine(query: string) {
  const q = norm(String(query || '').slice(0, 80));
  if (q.length < 2) return { found: false, note: 'Name too short.' };
  const rows = (db.prepare(`SELECT d.name, d.form, d.price, d.in_stock, d.source, p.name AS pharmacy, p.address, p.phone
      FROM pharmacy_drugs d JOIN pharmacies p ON p.id = d.pharmacy_id`).all() as any[])
    .filter(r => norm(r.name).includes(q));
  if (!rows.length) return { found: false, note: 'No pharmacy in BIGUS lists this medicine yet. Suggest calling a nearby pharmacy (the "Aptekalar" tab has phone numbers).' };
  const products = new Map<string, any>();
  for (const r of rows) {
    const k = `${r.name}|${r.price}`;
    const e = products.get(k) || { name: r.name, form: r.form, priceUZS: r.price, inStock: false, pharmacies: 0, examples: [] as string[], source: r.source };
    e.pharmacies++; e.inStock = e.inStock || !!r.in_stock;
    if (e.examples.length < 3) e.examples.push(`${r.pharmacy} (${r.address}${r.phone ? `, tel ${String(r.phone).split(/[;,]/)[0]}` : ''})`);
    products.set(k, e);
  }
  const list = [...products.values()].sort((a, b) => Number(b.inStock) - Number(a.inStock) || (a.priceUZS ?? 1e12) - (b.priceUZS ?? 1e12)).slice(0, 6);
  return {
    found: true, totalPharmacies: new Set(rows.map(r => r.pharmacy + r.address)).size, products: list,
    note: list.some(p => p.source === 'gopharm') ? 'Prices with source "gopharm" come from the Grand Pharm chain website (online-order price); in a branch it may differ — suggest calling before going.' : 'Prices are entered by the clinic and may change — suggest calling before going.',
  };
}
