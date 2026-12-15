// Pure logic: today's dose slots / traffic light (src/lib/care.ts) and the adherence math it relies on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { todaySlots, summarise, normPhone, fmtPhone, zonedNow, fmtTimeTz, dayKeyTz } from '../src/lib/care.ts';
import { computeAdherence, expectedOnDay, computeStreak, pillsPerDay, skippedAtStart } from '../src/lib/adherence.ts';
import { todayStr } from './helpers.ts';

const at = (h: number, m = 0, base = new Date()) => { const d = new Date(base); d.setHours(h, m, 0, 0); return d; };
const daysAgo = (n: number) => { const d = new Date(); d.setDate(d.getDate() - n); return d; };

// A 3-times-a-day course that started 2 days ago (prescribed the day before, so no "skipped" doses).
function course(takenToday: { at: Date; method: string }[], extra: any = {}) {
  const start = daysAgo(2);
  const pills = [3, 3, takenToday.length];
  return {
    id: 'm1', customName: 'Metformin', dosage: '500 mg', status: 'active', frequencyKey: 'thriceDaily',
    durationDays: 10, startDate: todayStr(start), scheduledTimes: ['08:00', '14:00', '20:00'],
    createdAt: daysAgo(3).getTime(), pillsTaken: pills,
    history: takenToday.map(t => ({ dayIndex: 2, timestamp: t.at.getTime(), action: 'taken', method: t.method })),
    ...extra,
  };
}

test('slots: taken / missed (over 60 min) / upcoming, with how each was confirmed', () => {
  const med = course([{ at: at(8, 5), method: 'camera' }]);
  const slots = todaySlots([med], at(15, 30));
  assert.deepEqual(slots.map(s => [s.time, s.state, s.method]), [
    ['08:00', 'taken', 'camera'], ['14:00', 'missed', null], ['20:00', 'upcoming', null]]);
  const s = summarise(slots);
  assert.equal(s.status, 'missed');
  assert.deepEqual([s.taken, s.total, s.missed, s.next], [1, 3, 1, '20:00']);
});

test('a dose inside the 60-minute grace period is "due" (yellow), not missed', () => {
  const med = course([{ at: at(8, 5), method: 'manual' }]);
  const s = summarise(todaySlots([med], at(14, 59)));
  assert.equal(s.status, 'due');
  assert.equal(summarise(todaySlots([med], at(15, 0))).status, 'missed');
});

test('green when everything due so far is taken; a late dose fills its slot', () => {
  const med = course([{ at: at(8, 0), method: 'camera' }, { at: at(16, 10), method: 'caregiver' }]);
  const slots = todaySlots([med], at(16, 30));
  assert.deepEqual(slots.map(s => s.state), ['taken', 'taken', 'upcoming']);
  assert.equal(slots[1].method, 'caregiver');
  assert.equal(summarise(slots).status, 'ok');
});

test('doses before the doctor prescribed the course on day 1 are skipped, not missed', () => {
  const created = at(10, 0);
  const med = { ...course([]), startDate: todayStr(), createdAt: created.getTime(), pillsTaken: [0] };
  assert.equal(skippedAtStart(med, 0), 1);
  const slots = todaySlots([med], at(12, 0));
  assert.deepEqual(slots.map(s => s.state), ['skipped', 'upcoming', 'upcoming']);
  const s = summarise(slots);
  assert.equal(s.total, 2);
  assert.equal(s.status, 'ok');
});

test('stopped, finished and future courses give no slots (grey)', () => {
  const stopped = course([], { status: 'stopped' });
  const finished = course([], { startDate: todayStr(daysAgo(20)) });
  const future = course([], { startDate: todayStr(daysAgo(-3)) });
  assert.equal(todaySlots([stopped, finished, future], at(12)).length, 0);
  assert.equal(summarise([]).status, 'none');
});

test('adherence: today counts only doses already due', () => {
  const med = course([{ at: at(8, 5), method: 'camera' }]);
  assert.equal(pillsPerDay(med), 3);
  assert.equal(expectedOnDay(med, 2, at(9)), 1);
  assert.equal(expectedOnDay(med, 2, at(21)), 3);
  assert.deepEqual(computeAdherence([med], at(9)), { expected: 7, taken: 7, rate: 100 });
  assert.deepEqual(computeAdherence([med], at(21)), { expected: 9, taken: 7, rate: 78 });
  assert.equal(computeStreak([med], at(21)), 2); // today unfinished does not break the streak
});

test('phone numbers: stored as digits, shown nicely', () => {
  assert.equal(normPhone('90 123 45 67'), '998901234567');
  assert.equal(normPhone('+998 (90) 123-45-67'), '998901234567');
  assert.equal(normPhone('12'), null);
  assert.equal(fmtPhone('998901234567'), '+998 90 123 45 67');
});

test("patient time zone: a moment is shown in Tashkent time, whatever the browser's zone", () => {
  // 20:30 UTC on 15 Dec = 01:30 on 16 Dec in Tashkent (UTC+5): a son in New York (15:30) must see the 16th.
  const moment = new Date('2026-12-15T20:30:00Z');
  const z = zonedNow('Asia/Tashkent', moment);
  assert.deepEqual([z.getFullYear(), z.getMonth() + 1, z.getDate(), z.getHours(), z.getMinutes()], [2026, 12, 16, 1, 30]);
  assert.equal(fmtTimeTz(moment.getTime()), '01:30');
  assert.equal(dayKeyTz(moment.getTime()), '2026-12-16');
  assert.equal(fmtTimeTz(moment.getTime(), 'Europe/Moscow'), '23:30');
});

test('alerts: warm short texts, the patient named as the relative would ("Onangiz")', async () => {
  const { alertText, whoForRelative, genderFromPatronymic } = await import('../src/lib/care.ts');
  const { translations } = await import('../src/lib/i18n.ts');
  const uz = (k: string) => (translations as any)[k].uz;
  assert.equal(genderFromPatronymic('Botirovna'), 'f');
  assert.equal(genderFromPatronymic("Akmal qizi"), 'f');
  assert.equal(genderFromPatronymic('Botirovich'), 'm');
  assert.equal(genderFromPatronymic("Akmal o‘g‘li"), 'm');
  const mum = whoForRelative({ firstName: 'Saodat', fatherName: 'Botirovna' }, 'daughter', uz);
  assert.equal(mum, 'Onangiz');
  assert.equal(whoForRelative({ firstName: 'Aziz', fatherName: 'Botirovich' }, 'son', uz), 'Otangiz');
  assert.equal(whoForRelative({ firstName: 'Aziz', fatherName: 'X' }, 'other', uz), 'Aziz');
  assert.equal(alertText({ kind: 'daily', data: { taken: 3, total: 3, missed: 0 } }, mum, uz), 'Onangiz bugungi 3 dozaning 3 tasini ichdi ✅');
  assert.equal(alertText({ kind: 'daily', data: { taken: 2, total: 2, missed: 0, next: '22:00' } }, mum, uz), 'Onangiz bugungi 2 dozaning 2 tasini ichdi ✅ · keyingisi 22:00 da');
  assert.match(alertText({ kind: 'daily', data: { taken: 2, total: 3, missed: 1 } }, mum, uz), /1 doza o'tkazib yuborildi — qo'ng'iroq qilib ko'ring/);
  assert.equal(alertText({ kind: 'missed', data: { med: 'Amlodipin', time: '08:00' } }, mum, uz), "Onangiz 08:00 dagi Amlodipin dozasini ichmadi — bir soatdan oshdi");
  // every alert key exists in all four languages
  for (const k of ['careAlert_dailyOk', 'careAlert_dailyMiss', 'careAlert_dailyNone', 'careAlert_dailyNext', 'careAlert_missed', 'careAlert_refill',
    'careWho_mother', 'careWho_father', 'careWho_spouse', 'careWho_wife', 'careWho_husband'])
    for (const l of ['uz', 'uz-cyrl', 'ru', 'en']) assert.ok((translations as any)[k][l], `${k}.${l}`);
});

test('who: the word comes from the relation, the patronymic only picks its form', async () => {
  const { whoForRelative } = await import('../src/lib/care.ts');
  const { translations } = await import('../src/lib/i18n.ts');
  const tr = (l: string) => (k: string) => (translations as any)[k][l];
  const uz = tr('uz'), ru = tr('ru');
  const woman = { firstName: 'Saodat', fatherName: 'Botirovna' };
  const man = { firstName: 'Aziz', fatherName: "Akmal o'g'li" };
  const unknown = { firstName: 'Nodira', fatherName: '' };
  // children: mother / father; the name when the patronymic doesn't tell
  assert.equal(whoForRelative(woman, 'daughter', uz), 'Onangiz');
  assert.equal(whoForRelative(woman, 'son', uz), 'Onangiz');
  assert.equal(whoForRelative(man, 'daughter', uz), 'Otangiz');
  assert.equal(whoForRelative(unknown, 'son', uz), 'Nodira');
  // spouse: never "Onangiz / Otangiz"
  assert.equal(whoForRelative(woman, 'spouse', uz), "Turmush o'rtog'ingiz");
  assert.equal(whoForRelative(man, 'spouse', uz), "Turmush o'rtog'ingiz");
  assert.equal(whoForRelative(unknown, 'spouse', uz), "Turmush o'rtog'ingiz");
  assert.equal(whoForRelative(woman, 'spouse', ru), 'Ваша жена');
  assert.equal(whoForRelative(man, 'spouse', ru), 'Ваш муж');
  assert.equal(whoForRelative(unknown, 'spouse', ru), 'Ваш(а) супруг(а)');
  // any other relative: the patient's first name, whatever the patronymic says
  assert.equal(whoForRelative(woman, 'other', uz), 'Saodat');
  assert.equal(whoForRelative(man, 'other', uz), 'Aziz');
  for (const rel of ['spouse', 'other']) for (const p of [woman, man]) {
    assert.notEqual(whoForRelative(p, rel, uz), 'Onangiz');
    assert.notEqual(whoForRelative(p, rel, uz), 'Otangiz');
  }
});

test('21:00 summary: only doses whose time has passed count; a later dose is "next", never missed', async () => {
  const { dailySummary, alertText } = await import('../src/lib/care.ts');
  const { translations } = await import('../src/lib/i18n.ts');
  const uz = (k: string) => (translations as any)[k].uz;
  // 08:00 and 14:00 taken, 22:00 still to come
  const med = { ...course([{ at: at(8, 2), method: 'camera' }, { at: at(14, 1), method: 'manual' }]), scheduledTimes: ['08:00', '14:00', '22:00'] };
  const slots = todaySlots([med], at(21, 0));
  assert.deepEqual(slots.map(s => s.state), ['taken', 'taken', 'upcoming']);
  const sum = dailySummary(slots);
  assert.deepEqual(sum, { taken: 2, total: 2, missed: 0, next: '22:00' });
  assert.equal(alertText({ kind: 'daily', data: sum }, 'Onangiz', uz), 'Onangiz bugungi 2 dozaning 2 tasini ichdi ✅ · keyingisi 22:00 da');
  // a dose still inside its 60-minute grace (20:30 at 21:00) is not missed either
  const late = { ...course([{ at: at(8, 2), method: 'camera' }]), scheduledTimes: ['08:00', '20:30'], frequencyKey: 'twiceDaily' };
  const s2 = dailySummary(todaySlots([late], at(21, 0)));
  assert.deepEqual(s2, { taken: 1, total: 1, missed: 0, next: '20:30' });
  // nothing due yet at all
  const s3 = dailySummary(todaySlots([{ ...course([]), scheduledTimes: ['22:00', '23:00', '23:30'] }], at(21, 0)));
  assert.equal(s3.total, 0);
  assert.equal(alertText({ kind: 'daily', data: s3 }, 'Aziz', uz), 'Aziz: bugungi dozalarning vaqti hali kelmadi · keyingisi 22:00 da');
});
