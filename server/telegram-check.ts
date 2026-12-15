// Telegram check for the real bot (token only in server/.env, never printed):
//
//   npx tsx server/telegram-check.ts                    bot works? webhook? who is linked?
//   npx tsx server/telegram-check.ts --send 901234567   test messages to ONE relative (by phone):
//                                                       60-min warning, 21:00 summary, "running out",
//                                                       and how "Eslatish" looks to the patient
//   npx tsx server/telegram-check.ts --delete-webhook   only if the check says a webhook is set
//
// The test messages are marked "SINOV" and go only to the phone you name; nothing is saved.
import './env.ts';

const { telegramConfigured, telegramApi, sendMessage } = await import('./telegram.ts');
const { db } = await import('./db.ts');
const { careTelegramText, nudgeTelegramText } = await import('./care.ts');
const { normPhone, fmtPhone } = await import('../src/lib/care.ts');

const args = process.argv.slice(2);
const fail = (s: string) => { console.log(s); process.exit(1); };

if (!telegramConfigured) fail("Token yo'q: server/.env faylida TELEGRAM_BOT_TOKEN=... qatorini to'ldiring.");

let me: any;
try { me = await telegramApi('getMe'); }
catch (e: any) { fail(/401|Unauthorized/i.test(String(e)) ? "Token noto'g'ri yoki BotFather'da bekor qilingan." : `Telegram'ga ulanib bo'lmadi: ${String(e).slice(0, 200)}`); }
console.log(`Bot ishlayapti ✓  @${me.username}`);

const hook = await telegramApi('getWebhookInfo').catch(() => null);
if (hook?.url) {
  if (args.includes('--delete-webhook')) { await telegramApi('deleteWebhook'); console.log("Webhook o'chirildi ✓  Endi serverni qayta ishga tushiring."); }
  else console.log("Diqqat: botda webhook o'rnatilgan, /start xabarlari serverga kelmaydi. O'chirish: --delete-webhook");
} else console.log("Webhook yo'q ✓  (server xabarlarni o'zi o'qiydi)");

const cg = db.prepare('SELECT COUNT(*) n, SUM(telegram_chat_id IS NOT NULL) tg FROM caregivers').get() as any;
const pt = db.prepare('SELECT SUM(telegram_chat_id IS NOT NULL) tg FROM patients').get() as any;
console.log(`Nazoratchilar: ${cg.n || 0}, Telegram ulangan: ${cg.tg || 0}. Bemorlar Telegram bilan: ${pt.tg || 0}.`);

const i = args.indexOf('--send');
if (i >= 0) {
  const phone = normPhone(args[i + 1] || '');
  if (!phone) fail('Telefon raqamini yozing: --send 901234567');
  const c = db.prepare('SELECT * FROM caregivers WHERE phone = ?').get(phone) as any;
  if (!c) fail(`${fmtPhone(phone)} raqamli nazoratchi topilmadi.`);
  if (!c.telegram_chat_id) fail(`${c.name}: Telegram hali ulanmagan. Ilovada «Telegramni ulash» tugmasini bosing, botda Start.`);
  const l = db.prepare(`SELECT l.relation, p.first_name, p.father_name FROM care_links l JOIN patients p ON p.id = l.patient_id
    WHERE l.caregiver_id = ? ORDER BY l.created_at LIMIT 1`).get(c.id) as any;
  if (!l) fail(`${c.name}: hali hech bir bemorga ulanmagan (bemor kodi bilan ulaning).`);
  const med = 'Amlodipin';
  const msgs = [
    careTelegramText(l, l.relation, 'missed', { med, dosage: '5 mg', time: '08:00' }),
    careTelegramText(l, l.relation, 'daily', { taken: 2, total: 2, missed: 0, next: '22:00' }),
    careTelegramText(l, l.relation, 'refill', { med, days: 2 }),
    `<i>Bemorga «Eslatish» shunday boradi:</i>\n${nudgeTelegramText(l.relation, c.name, med, '20:00')}`,
  ];
  let ok = 0;
  for (const m of msgs) if (await sendMessage(c.telegram_chat_id, `🧪 <b>SINOV</b>\n${m}`)) ok++;
  console.log(ok === msgs.length ? `${c.name} ga ${ok} ta sinov xabari yuborildi ✓  Telefonda tekshiring.` : `Yuborildi: ${ok}/${msgs.length}. Xatoni yuqorida ko'ring.`);
}
process.exit(0);
