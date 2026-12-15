/**
 * Builds a separate DEMO database (server/data-demo/bigus.db) for showing
 * BIGUS at presentations: demo patients with ~3 weeks of dose history,
 * messages to the doctor, shop orders, pharmacies and video lessons.
 *
 * The real database (server/data/bigus.db) is never touched.
 *
 *   npm run demo:seed     (re)creates the demo database
 *   npm run demo          starts the demo on http://localhost:4100
 */
import path from 'node:path';
import fs from 'node:fs';

const DEMO_DIR = process.env.DEMO_DATA_DIR || path.join(import.meta.dirname, 'data-demo');
try {
  fs.rmSync(DEMO_DIR, { recursive: true, force: true });
} catch {
  console.error('Demo baza band — demo server allaqachon ishlayapti. Uning oynasini yoping va qayta urinib ko‘ring.');
  process.exit(1);
}
fs.mkdirSync(DEMO_DIR, { recursive: true });
process.env.BIGUS_DATA_DIR = DEMO_DIR;
process.env.TZ = process.env.BIGUS_TZ || 'Asia/Tashkent';

const { db, newId } = await import('./db.ts');
const { hashSecret, identityHash } = await import('./auth.ts');
const { localDateStr, pillsPerDay } = await import('../src/lib/adherence.ts');

// Deterministic randomness so every demo looks the same.
let seed = 20261110;
const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const DAY = 86400000;
const nowMs = Date.now();
const daysAgo = (n: number) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - n); return d; };
const at = (day: Date, hhmm: string, jitterMin = 0) => {
  const [h, m] = hhmm.split(':').map(Number);
  const d = new Date(day); d.setHours(h, m, 0, 0);
  return d.getTime() + Math.round(jitterMin * 60000);
};
const L = (uz: string, ru: string, en: string, cyrl?: string) => ({ uz, ru, en, 'uz-cyrl': cyrl || uz });

// ---------------- staff ----------------
const { DEMO_ADMIN: ADMIN, DEMO_DOCTOR: DOCTOR } = await import('./demo-config.ts');
db.prepare("INSERT INTO staff(id, email, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, 'admin', ?)")
  .run(newId(), ADMIN.email, 'Demo administrator', hashSecret(ADMIN.password), nowMs - 30 * DAY);
const doctorId = newId();
db.prepare("INSERT INTO staff(id, email, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, 'doctor', ?)")
  .run(doctorId, DOCTOR.email, 'Dr. Nodira Rahimova', hashSecret(DOCTOR.password), nowMs - 30 * DAY);

// ---------------- content ----------------
const quiz = (q: string, opts: string[], correct: number) => ({ question: L(q, q, q), options: opts.map(o => L(o, o, o)), correctOptionIndex: correct });

// Demo pharmacies: fictional names at real Tashkent locations, each with photos and a
// medicine list (prices are illustrative). Photos: public/demo/pharmacies (Unsplash License).
const CATALOG: [string, string, number][] = [
  ['Paratsetamol', '500 mg, 10 tabletka', 3500], ['Ibuprofen', '400 mg, 20 tabletka', 12500], ['Nimesil', '100 mg, 30 paket', 98000],
  ['Metformin', '850 mg, 60 tabletka', 32000], ['Metformin', '1000 mg, 60 tabletka', 41000], ['Gliklazid MV', '60 mg, 30 tabletka', 38000],
  ['Insulin glargin', '100 TB/ml, 3 ml shprits-ruchka', 168000], ['Amlodipin', '5 mg, 30 tabletka', 18500], ['Amlodipin', '10 mg, 30 tabletka', 23000],
  ['Lizinopril', '10 mg, 28 tabletka', 24000], ['Losartan', '50 mg, 30 tabletka', 27000], ['Bisoprolol', '5 mg, 30 tabletka', 29500],
  ['Atorvastatin', '20 mg, 30 tabletka', 46000], ['Rozuvastatin', '10 mg, 28 tabletka', 61000], ['Aspirin kardio', '100 mg, 28 tabletka', 27000],
  ['Klopidogrel', '75 mg, 28 tabletka', 52000], ['Omeprazol', '20 mg, 30 kapsula', 21000], ['Pantoprazol', '40 mg, 28 tabletka', 44000],
  ['Amoksitsillin', '500 mg, 16 kapsula', 26000], ['Amoksiklav', '625 mg, 14 tabletka', 68000], ['Azitromitsin', '500 mg, 3 tabletka', 35000],
  ['Tsiprofloksatsin', '500 mg, 10 tabletka', 19000], ['Loratadin', '10 mg, 10 tabletka', 9800], ['Setirizin', '10 mg, 20 tabletka', 16000],
  ['Vitamin D3', '2000 ME, 60 kapsula', 54000], ['Magniy B6', '30 tabletka', 47000], ['Temir (Ferrum Lek)', '100 mg, 30 chaynaladigan tabletka', 58000],
  ['Levotiroksin', '50 mkg, 100 tabletka', 33000], ['Drotaverin', '40 mg, 20 tabletka', 9000], ['Smekta', '3 g, 10 paket', 39000],
  ['Regidron', '18,9 g, 20 paket', 42000], ['Xlorgeksidin', '0,05%, 100 ml', 6500], ['Termometr (elektron)', '1 dona', 35000],
  ['Tonometr (avtomatik)', '1 dona', 420000], ['Glyukometr test-chiziqlari', '50 dona', 165000],
];
const pharmacies: { name: string; address: string; phone: string; hours: string; is24h?: boolean; lat: number; lng: number; photos: number[]; desc: string; n: number }[] = [
  { name: 'Demo Shifo Apteka — Chilonzor', address: 'Toshkent, Chilonzor tumani, Bunyodkor shoh ko‘chasi', phone: '+998 71 200 00 01', hours: '08:00–22:00', lat: 41.2856, lng: 69.2034, photos: [1, 4, 7], desc: 'Retsept bo‘yicha dorilar, tibbiy buyumlar. Naqd va karta orqali to‘lov.', n: 28 },
  { name: 'Demo Dori-Darmon 24/7 — Yunusobod', address: 'Toshkent, Yunusobod tumani, Amir Temur shoh ko‘chasi', phone: '+998 71 200 00 02', hours: '', is24h: true, lat: 41.3647, lng: 69.2880, photos: [2, 5, 8], desc: 'Kecha-kunduz ochiq. Insulin va qandli diabet uchun mahsulotlar doim bor.', n: 32 },
  { name: 'Demo Salomat Farm — Mirzo Ulug‘bek', address: 'Toshkent, Mirzo Ulug‘bek tumani, Buyuk Ipak yo‘li', phone: '+998 71 200 00 03', hours: '09:00–21:00', lat: 41.3260, lng: 69.3340, photos: [3, 6], desc: 'Bepul qon bosimini o‘lchash xizmati mavjud.', n: 20 },
  { name: 'Demo Med Apteka — Yakkasaroy', address: 'Toshkent, Yakkasaroy tumani, Shota Rustaveli ko‘chasi', phone: '+998 71 200 00 04', hours: '08:00–20:00', lat: 41.2925, lng: 69.2660, photos: [9, 1], desc: 'Bolalar uchun dorilar va gigiyena mahsulotlari.', n: 18 },
  { name: 'Demo Vita Plus — Shayxontohur', address: 'Toshkent, Shayxontohur tumani, Navoiy ko‘chasi', phone: '+998 71 200 00 05', hours: '08:00–23:00', lat: 41.3190, lng: 69.2500, photos: [10, 2], desc: 'Yetkazib berish xizmati bor (shahar ichida).', n: 24 },
  { name: 'Demo Sog‘lom Hayot — Olmazor', address: 'Toshkent, Olmazor tumani, Qorasaroy ko‘chasi', phone: '+998 71 200 00 06', hours: '08:00–21:00', lat: 41.3440, lng: 69.2170, photos: [4, 9], desc: 'Vitaminlar va parhez qo‘shimchalari katta tanlovda.', n: 16 },
  { name: 'Demo Oila Apteka — Sergeli', address: 'Toshkent, Sergeli tumani, Yangi Sergeli ko‘chasi', phone: '+998 71 200 00 07', hours: '07:30–22:00', lat: 41.2270, lng: 69.2210, photos: [5, 3], desc: 'Nafaqaxo‘rlar uchun chegirma.', n: 22 },
  { name: 'Demo Darmon 24 — Mirobod', address: 'Toshkent, Mirobod tumani, Taras Shevchenko ko‘chasi', phone: '+998 71 200 00 08', hours: '', is24h: true, lat: 41.2990, lng: 69.2790, photos: [1, 10, 6], desc: 'Kecha-kunduz ochiq. Tibbiy asbob-uskunalar bo‘limi bor.', n: 30 },
  { name: 'Demo Nur Farm — Yashnobod', address: 'Toshkent, Yashnobod tumani, Mahtumquli ko‘chasi', phone: '+998 71 200 00 09', hours: '08:00–20:00', lat: 41.3010, lng: 69.3290, photos: [7, 8], desc: '', n: 15 },
  { name: 'Demo Hayot Apteka — Uchtepa', address: 'Toshkent, Uchtepa tumani, Lutfiy ko‘chasi', phone: '+998 71 200 00 10', hours: '09:00–19:00', lat: 41.2950, lng: 69.1800, photos: [6, 4], desc: 'Mo‘ljal: Uchtepa bozori yonida.', n: 0 },
];
// On the public demo server the real pharmacy map is copied in (pharmacies and their
// medicines only — never patients): DEMO_PHARMACIES_FROM=<path to the clinic's bigus.db>.
const REAL_PHARMACIES = process.env.DEMO_PHARMACIES_FROM || '';
if (REAL_PHARMACIES) {
  if (!fs.existsSync(REAL_PHARMACIES)) { console.error('DEMO_PHARMACIES_FROM topilmadi:', REAL_PHARMACIES); process.exit(1); }
  const cols = (t: string) => (db.prepare(`PRAGMA table_info(${t})`).all() as any[]).map(c => c.name).join(', ');
  db.exec(`ATTACH DATABASE '${REAL_PHARMACIES.replace(/'/g, "''")}' AS realdb`);
  db.exec(`INSERT INTO pharmacies(${cols('pharmacies')}) SELECT ${cols('pharmacies')} FROM realdb.pharmacies`);
  db.exec(`INSERT INTO pharmacy_drugs(${cols('pharmacy_drugs')}) SELECT ${cols('pharmacy_drugs')} FROM realdb.pharmacy_drugs`);
  db.exec('DETACH DATABASE realdb');
  const realUploads = path.join(path.dirname(REAL_PHARMACIES), 'uploads');
  if (fs.existsSync(realUploads)) fs.cpSync(realUploads, path.join(DEMO_DIR, 'uploads'), { recursive: true });
}
if (!REAL_PHARMACIES) pharmacies.forEach((p, i) => {
  const id = newId();
  const [main, ...rest] = p.photos.map(n => `/demo/pharmacies/p${n}.jpg`);
  db.prepare("INSERT INTO pharmacies(id, name, address, phone, hours, is_24h, description, lat, lng, photo_url, gallery, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'demo', ?, ?)")
    .run(id, p.name, p.address, p.phone, p.hours, p.is24h ? 1 : 0, p.desc, p.lat, p.lng, main, JSON.stringify(rest), nowMs - (i + 5) * DAY, nowMs - (i % 3) * DAY);
  // A different, stable subset of the catalogue for each pharmacy, prices ±12%.
  const picked = CATALOG.map((c, k) => ({ c, r: rnd(), k })).sort((a, b) => a.r - b.r).slice(0, p.n);
  for (const { c: [name, form, base] } of picked) {
    const price = Math.round(base * (0.88 + rnd() * 0.24) / 100) * 100;
    db.prepare('INSERT INTO pharmacy_drugs(id, pharmacy_id, name, form, price, in_stock, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(newId(), id, name, form, price, rnd() < 0.88 ? 1 : 0, nowMs - (i % 3) * DAY);
  }
});

// Real, publicly available YouTube videos (checked to exist).
const videos = [
  {
    videoId: '3PmVJQUCm4E', author: 'World Health Organization (WHO)',
    title: L("Qo'lni to'g'ri yuvish (JSST)", "Как правильно мыть руки (ВОЗ)", "How to handwash (WHO)"),
    description: L("Jahon sog'liqni saqlash tashkilotining qo'lni sovun bilan to'g'ri yuvish bo'yicha qisqa videosi.", "Короткое видео ВОЗ о правильном мытье рук с мылом.", "A short WHO video on washing hands properly with soap and water."),
    quiz: [
      quiz("Qo'lni yuvish kamida qancha davom etishi kerak?", ["5 soniya", "20–30 soniya", "5 daqiqa"], 1),
      quiz("Qo'l yuvishda nimaga ko'proq e'tibor beriladi?", ["Faqat kaftga", "Barmoqlar orasi va tirnoqlarga ham", "Faqat suvga"], 1),
    ],
  },
  {
    videoId: 'egBmUw0Y0IE', author: 'World Hypertension League',
    title: L("Qon bosimini to'g'ri o'lchash", "Как правильно измерять давление", "How to best measure blood pressure"),
    description: L("Butunjahon gipertenziya ligasi: qon bosimini aniq o'lchash qoidalari.", "Всемирная лига гипертензии: правила точного измерения давления.", "World Hypertension League: how to measure blood pressure accurately."),
    quiz: [
      quiz("O'lchash vaqtida gapirish mumkinmi?", ["Ha", "Yo'q", "Faqat shivirlab"], 1),
      quiz("Oyoqlar qanday turishi kerak?", ["Chalishtirilgan", "Polda, chalishtirilmagan", "Stul ustida"], 1),
    ],
  },
];
videos.forEach((v, i) => {
  db.prepare('INSERT INTO videos(id, title, description, video_url, video_id, quiz, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(`demo-video-${i + 1}`, JSON.stringify(v.title), JSON.stringify(v.description), `https://www.youtube.com/watch?v=${v.videoId}`, v.videoId, JSON.stringify(v.quiz), nowMs - (10 - i) * DAY);
});

// ---------------- patients ----------------
type MedSpec = { name: string, dosage: string, freq: string, times: string[], days: number, startedAgo: number, instructions?: string };
type PSpec = { last: string, first: string, father: string, birth: string, adherence: number, meds: MedSpec[], note?: string, coins?: number, videos?: number, perfectLast?: number };

const COMMON = {
  metformin: { name: 'Metformin', dosage: '500 mg', freq: 'twiceDaily', times: ['08:00', '20:00'], instructions: 'Ovqat bilan birga iching' },
  lizinopril: { name: 'Lizinopril', dosage: '10 mg', freq: 'onceDaily', times: ['09:00'], instructions: 'Har kuni bir vaqtda' },
  amoks: { name: 'Amoksitsillin', dosage: '500 mg', freq: 'thriceDaily', times: ['08:00', '14:00', '20:00'], instructions: "Kursni oxirigacha iching, o'zboshimchalik bilan to'xtatmang" },
  atorva: { name: 'Atorvastatin', dosage: '20 mg', freq: 'onceDaily', times: ['21:00'], instructions: 'Kechqurun' },
  omepraz: { name: 'Omeprazol', dosage: '20 mg', freq: 'onceDaily', times: ['07:30'], instructions: 'Nonushtadan 30 daqiqa oldin' },
  amlo: { name: 'Amlodipin', dosage: '5 mg', freq: 'onceDaily', times: ['08:30'] },
};
const med = (k: keyof typeof COMMON, days: number, startedAgo: number): MedSpec => ({ ...COMMON[k], days, startedAgo });

const patients: PSpec[] = [
  // The patient used for the live demo (log in with these details, PIN 123456).
  { last: 'Karimov', first: 'Aziz', father: 'Botirovich', birth: '1980-01-15', adherence: 0.9, perfectLast: 7, meds: [med('metformin', 30, 20), med('lizinopril', 30, 20)], note: "2-tur qandli diabet, gipertenziya. Allergiya yo'q.", coins: 2650, videos: 1 },
  { last: 'Yusupova', first: 'Dilnoza', father: 'Akmalovna', birth: '1992-06-03', adherence: 0.97, meds: [med('omepraz', 28, 14)] },
  { last: 'Toshmatov', first: 'Bekzod', father: 'Rustamovich', birth: '1975-11-21', adherence: 0.55, meds: [med('amlo', 60, 18), med('atorva', 60, 18)], note: 'Tez-tez dozani unutadi — Telegram eslatmasini yoqish tavsiya etildi.' },
  { last: 'Abdullayeva', first: 'Malika', father: 'Shavkatovna', birth: '1988-02-14', adherence: 0.88, meds: [med('amoks', 10, 6)] },
  { last: 'Rahimov', first: 'Jasur', father: "Olimjonovich", birth: '1969-09-09', adherence: 0.62, meds: [med('metformin', 90, 21), med('atorva', 90, 21)] },
  { last: 'Ergasheva', first: 'Nilufar', father: 'Baxtiyorovna', birth: '1995-04-30', adherence: 0.91, meds: [med('lizinopril', 30, 12)] },
  { last: "Qodirov", first: 'Sardor', father: 'Ilhomovich', birth: '1983-12-01', adherence: 0.79, meds: [med('omepraz', 14, 9), med('amoks', 7, 3)] },
  { last: 'Nazarova', first: 'Gulnora', father: 'Erkinovna', birth: '1958-07-19', adherence: 0.84, meds: [med('amlo', 90, 19), med('metformin', 90, 19)] },
  { last: 'Islomov', first: 'Otabek', father: 'Farhodovich', birth: '1990-03-08', adherence: 0.48, meds: [med('atorva', 30, 15)], note: "Nojo'ya ta'sirdan shikoyat qilgan — dozani qayta ko'rib chiqish kerak." },
  { last: 'Mirzayeva', first: 'Kamola', father: 'Davronovna', birth: '1979-10-25', adherence: 0.99, meds: [med('lizinopril', 60, 20)] },
  { last: 'Saidov', first: 'Ulugbek', father: 'Anvarovich', birth: '1986-05-17', adherence: 0.73, meds: [med('metformin', 30, 10)] },
  { last: 'Xolmatova', first: 'Sevara', father: 'Nodirovna', birth: '2001-08-11', adherence: 0.0, meds: [] },
];

const ids: Record<string, string> = {};
const medIds: Record<string, string[]> = {};

for (const ps of patients) {
  const pid = newId();
  ids[ps.last] = pid;
  medIds[ps.last] = [];
  let coins = 0, takenTotal = 0, streakBroken = false, streak = 0;
  const created = daysAgo(Math.max(...ps.meds.map(m => m.startedAgo), 2) + 1).getTime() + 10 * 3600000;

  db.prepare(`INSERT INTO patients(id, last_name, first_name, father_name, birth_date, identity_hash, pin_hash, doctor_note, last_seen_at, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(pid, ps.last, ps.first, ps.father, ps.birth, identityHash(ps.first, ps.last, ps.father, ps.birth), hashSecret('123456'),
      ps.note || '', ps.meds.length ? nowMs - Math.round(rnd() * 20) * 3600000 : null, created);

  for (const m of ps.meds) {
    const ppd = pillsPerDay({ frequencyKey: m.freq });
    const start = daysAgo(m.startedAgo);
    const pills = new Array(m.days).fill(0);
    const history: any[] = [];
    for (let i = 0; i <= m.startedAgo && i < m.days; i++) {
      const day = new Date(start); day.setDate(day.getDate() + i);
      const isToday = i === m.startedAgo;
      m.times.forEach(time => {
        const due = at(day, time);
        if (isToday && due > nowMs) return;        // not due yet today
        const forced = ps.perfectLast !== undefined && i >= m.startedAgo - ps.perfectLast;
        if (forced || rnd() < ps.adherence) {
          const ts = Math.min(nowMs - 60000, due + (rnd() * 40 - 10) * 60000);
          pills[i] += 1;
          history.push({ dayIndex: i, timestamp: ts, action: 'taken', method: rnd() < 0.82 ? 'camera' : 'manual' });
          coins += Math.round(50 / ppd);
          takenTotal++;
        }
      });
    }
    const mid = newId();
    medIds[ps.last].push(mid);
    db.prepare(`INSERT INTO medications(id, patient_id, name, dosage, frequency_key, duration_days, start_date, pills_taken, total_pills, scheduled_times, history, instructions, status, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`)
      .run(mid, pid, m.name, m.dosage, m.freq, m.days, localDateStr(start), JSON.stringify(pills), m.days * ppd,
        JSON.stringify(m.times), JSON.stringify(history), m.instructions || '', start.getTime() + 7 * 3600000);
  }

  // Streak: consecutive fully-taken days counting back from yesterday.
  for (let back = 1; back < 60 && !streakBroken; back++) {
    let exp = 0, got = 0;
    for (const [k, m] of ps.meds.entries()) {
      const idx = m.startedAgo - back;
      if (idx < 0 || idx >= m.days) continue;
      const row = db.prepare('SELECT pills_taken FROM medications WHERE id = ?').get(medIds[ps.last][k]) as any;
      exp += m.times.length; got += JSON.parse(row.pills_taken)[idx];
    }
    if (exp === 0) break;
    if (got >= exp) streak++; else streakBroken = true;
  }

  const completedVideos = (ps.videos ? videos.slice(0, ps.videos).map((_, i) => `demo-video-${i + 1}`) : []);
  const balance = ps.coins ?? Math.round(coins * 0.6);
  db.prepare('UPDATE patients SET h_coins = ?, xp = ?, streak = ?, completed_videos = ? WHERE id = ?')
    .run(balance, takenTotal * 10 + completedVideos.length * 10, streak, JSON.stringify(completedVideos), pid);
}

// ---------------- messages to the doctor ----------------
const report = (last: string, medIdx: number | null, text: string, severity: string, hoursAgo: number, reply?: string) =>
  db.prepare(`INSERT INTO reports(id, patient_id, medication_id, text, severity, status, doctor_reply, created_at, reviewed_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(newId(), ids[last], medIdx === null ? null : medIds[last][medIdx], text, severity, reply ? 'reviewed' : 'new', reply || '',
      nowMs - hoursAgo * 3600000, reply ? nowMs - (hoursAgo - 2) * 3600000 : null);

report('Islomov', 0, "Atorvastatin ichgandan keyin 3 kundan beri oyoq mushaklarim og'riyapti, zinadan chiqish qiyin.", 'severe', 3);
report('Toshmatov', 0, "Ertalab bosh aylanishi bo'lyapti, ayniqsa o'rnimdan turganda.", 'moderate', 9);
report('Qodirov', 1, "Antibiotikdan keyin oshqozonim biroz bezovta.", 'mild', 20);
report('Karimov', 0, "Metformindan keyin ko'ngil aynishi bo'ldi.", 'mild', 72, "Metforminni ovqat paytida iching — bu ko'ngil aynishini kamaytiradi. 1 haftada o'tmasa, qabulga keling.");

// ---------------- shop orders ----------------
const order = (last: string, itemId: string, nameKey: string, price: number, status: string, daysBack: number) =>
  db.prepare('INSERT INTO redemptions(id, patient_id, item_id, item_name_key, price, status, created_at, fulfilled_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(newId(), ids[last], itemId, nameKey, price, status, nowMs - daysBack * DAY, status === 'pending' ? null : nowMs - (daysBack - 1) * DAY);
order('Mirzayeva', '2', 'notebook', 2500, 'pending', 1);
order('Yusupova', '2', 'notebook', 2500, 'fulfilled', 5);
order('Nazarova', '3', 'cap', 5000, 'pending', 2);

db.prepare("INSERT INTO audit_log(staff_id, staff_name, action, details, created_at) VALUES (?, 'Dr. Nodira Rahimova', 'review-report', 'Karimov Aziz: javob yuborildi', ?)")
  .run(doctorId, nowMs - 70 * 3600000);

console.log(`
Demo baza tayyor: ${path.join(DEMO_DIR, 'bigus.db')}
  Admin:     ${ADMIN.email} / ${ADMIN.password}
  Shifokor:  ${DOCTOR.email} / ${DOCTOR.password}
  Bemor:     Karimov Aziz Botirovich, 15.01.1980, PIN 123456
  (barcha demo bemorlar PIN'i: 123456)
`);
