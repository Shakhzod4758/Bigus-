// "Yaqinlar nazorati": what a relative sees at a glance — each of today's doses with its
// state, and one traffic-light status per patient. Built only on top of adherence.ts
// (the single source of schedule math) so the server and the page always agree.
import { pillsPerDay, dayIndexFor, takenOn, skippedAtStart } from './adherence';

export const RELATIONS = ['daughter', 'son', 'spouse', 'other'] as const;
export type Relation = typeof RELATIONS[number];

// A dose not marked this long after its time counts as missed (and the relative is warned).
export const MISSED_AFTER_MIN = 60;

export type DoseMethod = 'camera' | 'manual' | 'caregiver';
export type SlotState =
  | 'taken'     // ✅ marked
  | 'upcoming'  // ⏳ its time hasn't come yet
  | 'due'       // ⏳ time has come, still inside the 60-minute grace period
  | 'missed'    // ❌ more than 60 minutes late and not marked
  | 'skipped';  // course was prescribed after this time on its first day — never counted

export interface DoseSlot {
  medId: string;
  medName: string;
  dosage: string;
  time: string;               // "08:00"
  state: SlotState;
  takenAt: number | null;     // when it was marked (ms), if known
  method: DoseMethod | null;  // how it was confirmed, if known (older doses have no method)
}

const toMin = (t: string) => { const [h, m] = String(t).split(':').map(Number); return isNaN(h) ? NaN : h * 60 + (m || 0); };

// Today's doses of every active course, sorted by time.
export function todaySlots(meds: any[], now: Date = new Date()): DoseSlot[] {
  const out: DoseSlot[] = [];
  const nowMin = now.getHours() * 60 + now.getMinutes();
  for (const med of meds) {
    if (med?.status !== 'active') continue;
    const idx = dayIndexFor(med, now);
    if (idx < 0 || idx >= (Number(med.durationDays) || 0)) continue;
    const ppd = pillsPerDay(med);
    const times: string[] = [...(med.scheduledTimes || [])].sort().slice(0, ppd);
    const taken = Math.min(ppd, takenOn(med, idx));
    const events = (med.history || [])
      .filter((h: any) => h?.action === 'taken' && h.dayIndex === idx)
      .sort((a: any, b: any) => (a.timestamp || 0) - (b.timestamp || 0));
    const skip = Math.min(times.length, skippedAtStart(med, idx));
    // Doses taken fill the slots in time order; slots that were impossible on the
    // first day come first and are only used if more doses were marked than remain.
    const order = [...times.keys()].slice(skip).concat([...times.keys()].slice(0, skip));
    const takenSlot = new Map<number, number>(); // slot index -> event index
    order.slice(0, taken).forEach((slot, k) => takenSlot.set(slot, k));
    times.forEach((time, i) => {
      let state: SlotState;
      let ev: any = null;
      if (takenSlot.has(i)) { state = 'taken'; ev = events[takenSlot.get(i)!] || null; }
      else if (i < skip) state = 'skipped';
      else {
        const t = toMin(time);
        state = nowMin < t ? 'upcoming' : nowMin < t + MISSED_AFTER_MIN ? 'due' : 'missed';
      }
      out.push({
        medId: med.id, medName: med.customName ?? med.name ?? '', dosage: med.dosage || '', time, state,
        takenAt: ev?.timestamp ?? null,
        method: ev && ['camera', 'manual', 'caregiver'].includes(ev.method) ? ev.method : null,
      });
    });
  }
  return out.sort((a, b) => a.time.localeCompare(b.time) || a.medName.localeCompare(b.medName));
}

export type CareStatus = 'missed' | 'due' | 'ok' | 'none';

export interface CareSummary {
  status: CareStatus;   // red / yellow / green / grey
  taken: number;        // doses marked today
  total: number;        // doses that count today (skipped ones excluded)
  missed: number;
  due: number;
  next: string | null;  // next upcoming dose time
}

// The traffic light: red if any dose was missed, yellow if one is due right now,
// green if everything due so far is taken, grey if nothing is scheduled today.
export function summarise(slots: DoseSlot[]): CareSummary {
  const counted = slots.filter(s => s.state !== 'skipped');
  const n = (st: SlotState) => counted.filter(s => s.state === st).length;
  const missed = n('missed'), due = n('due');
  return {
    status: counted.length === 0 ? 'none' : missed ? 'missed' : due ? 'due' : 'ok',
    taken: n('taken'), total: counted.length, missed, due,
    next: counted.find(s => s.state === 'upcoming')?.time ?? null,
  };
}

// Phone numbers are stored as digits only. A 9-digit Uzbek number gets the 998 code.
export function normPhone(v: string): string | null {
  const d = String(v || '').replace(/\D/g, '');
  const full = d.length === 9 ? '998' + d : d;
  return /^\d{10,15}$/.test(full) ? full : null;
}

// "+998 90 123 45 67"
export function fmtPhone(d: string): string {
  const m = /^998(\d{2})(\d{3})(\d{2})(\d{2})$/.exec(d || '');
  return m ? `+998 ${m[1]} ${m[2]} ${m[3]} ${m[4]}` : (d ? '+' + d : '');
}
