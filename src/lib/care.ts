// "Yaqinlar nazorati": what a relative sees at a glance — each of today's doses with its
// state, and one traffic-light status per patient. Built only on top of adherence.ts
// (the single source of schedule math) so the server and the page always agree.
import { pillsPerDay, dayIndexFor, takenOn, skippedAtStart } from './adherence';

export const RELATIONS = ['daughter', 'son', 'spouse', 'other'] as const;
export type Relation = typeof RELATIONS[number];

// A dose not marked this long after its time counts as missed (and the relative is warned).
export const MISSED_AFTER_MIN = 60;

export type DoseMethod = 'camera' | 'manual' | 'caregiver' | 'voice' | 'chat';
export const DOSE_METHODS: DoseMethod[] = ['camera', 'manual', 'caregiver', 'voice', 'chat'];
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
        method: ev && DOSE_METHODS.includes(ev.method) ? ev.method : null,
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

// ---- the patient's time zone ----
// Everything a relative sees is in the PATIENT's time ("mother in Samarkand, son in Moscow"):
// the server computes today's doses and statistics in Asia/Tashkent; the browser formats times
// and builds the printable report with these helpers instead of its own clock.
export const PATIENT_TZ = 'Asia/Tashkent';

// A Date whose LOCAL fields (getHours, getDate...) show the wall-clock time in `tz` at moment `at`.
// Lets the existing local-time schedule math (adherence.ts) run "as if" the browser were in Tashkent.
export function zonedNow(tz: string = PATIENT_TZ, at: Date = new Date()): Date {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(at);
  const n = (type: string) => Number(parts.find(p => p.type === type)?.value);
  return new Date(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second'));
}

// "08:04" — a moment shown in the patient's time.
export function fmtTimeTz(ms: number, tz: string = PATIENT_TZ): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ms));
}

// "2026-12-15" — the patient's calendar day of a moment.
export function dayKeyTz(ms: number, tz: string = PATIENT_TZ): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
}

// ---- alerts for relatives (Yaqinlar nazorati) ----
export type AlertKind = 'missed' | 'daily' | 'refill';
export interface CareAlert {
  id: number; kind: AlertKind; createdAt: number; unread: boolean; resolved?: boolean;
  data: { med?: string; dosage?: string; time?: string; taken?: number; total?: number; missed?: number; days?: number; next?: string | null };
}

// Uzbek patronymics tell mother from father: "...ovna / ...evna / ... qizi" vs "...ovich / ... o'g'li".
export function genderFromPatronymic(fatherName: string): 'f' | 'm' | null {
  const s = String(fatherName || '').trim().toLowerCase().replace(/[‘’ʻʼ`]/g, "'");
  if (/(ovna|evna|qizi|кизи|қизи|овна|евна)$/.test(s)) return 'f';
  if (/(ovich|evich|o'g'li|ўғли|угли|ugli|ович|евич)$/.test(s)) return 'm';
  return null;
}

// How the alert names the patient for this relative. The WORD is chosen by the relation; the
// patronymic only says which form of it ("...ovna" -> mother / wife, "...ovich" -> father / husband):
//   daughter / son -> "Onangiz" / "Otangiz" (first name if the patronymic doesn't tell)
//   spouse         -> "Turmush o'rtog'ingiz" (ru/en: "Ваша жена" / "Your husband" when known)
//   other          -> the patient's first name
// "Onangiz / Otangiz" is never used for a spouse or another relative, whatever the patronymic says.
export function whoForRelative(p: { firstName: string; fatherName: string }, relation: string, t: (k: string) => string): string {
  const g = genderFromPatronymic(p.fatherName);
  if (relation === 'daughter' || relation === 'son') return g ? t(g === 'f' ? 'careWho_mother' : 'careWho_father') : p.firstName;
  if (relation === 'spouse') return t(g === 'f' ? 'careWho_wife' : g === 'm' ? 'careWho_husband' : 'careWho_spouse');
  return p.firstName;
}

// The warm, short text of an alert (same wording in the app and in Telegram).
// The daily summary counts only doses whose time has passed ("bugungi 2 dozaning 2 tasini ichdi")
// and names the next one ("· keyingisi 22:00 da"), so a dose not yet due never reads as missed.
export function alertText(a: Pick<CareAlert, 'kind' | 'data'>, who: string, t: (k: string) => string): string {
  const fill = (k: string) => t(k)
    .replace('{who}', who).replace('{med}', a.data.med || '').replace('{time}', a.data.time || '')
    .replace('{taken}', String(a.data.taken ?? 0)).replace('{total}', String(a.data.total ?? 0))
    .replace('{missed}', String(a.data.missed ?? 0)).replace('{days}', String(a.data.days ?? 0))
    .replace('{next}', a.data.next || '');
  if (a.kind === 'daily') {
    const base = (a.data.total ?? 0) === 0 ? fill('careAlert_dailyNone')
      : fill((a.data.missed ?? 0) > 0 ? 'careAlert_dailyMiss' : 'careAlert_dailyOk');
    return a.data.next && (a.data.total ?? 0) > 0 ? `${base} · ${fill('careAlert_dailyNext')}` : base;
  }
  if (a.kind === 'refill') return fill('careAlert_refill');
  return fill('careAlert_missed');
}

// The 21:00 summary: only doses whose time has already passed count. A dose still inside its
// 60-minute grace or not yet due is neither "taken" nor "missed" here — it becomes "next".
export function dailySummary(slots: DoseSlot[]): { taken: number; total: number; missed: number; next: string | null } {
  const counted = slots.filter(s => s.state !== 'skipped');
  const taken = counted.filter(s => s.state === 'taken').length;
  const missed = counted.filter(s => s.state === 'missed').length;
  const next = counted.find(s => s.state === 'due' || s.state === 'upcoming')?.time ?? null;
  return { taken, total: taken + missed, missed, next };
}

export const DAILY_SUMMARY_AT = '21:00';   // Tashkent time
export const REFILL_WARN_DAYS = 3;

// "Eslatish": at most this many nudges a day from one relative to one patient, and a short gap between them.
export const NUDGES_PER_DAY = 3;
export const NUDGE_GAP_MIN = 2;
