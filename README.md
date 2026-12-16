# BIGUS — dori kursini oxirigacha yetkazish

**BIGUS** — bemor shifokor tayinlagan dorini o'z vaqtida va oxirigacha ichishiga yordam beradigan veb-ilova.
Bemor dorini **kamera oldida ichadi, ilovaning o'zi buni tekshiradi**. Shifokor esa har bir bemorining qat'iyatini
real vaqtda ko'rib turadi. Ilova o'zbek (lotin va kirill), rus va ingliz tillarida ishlaydi.

> JSST ma'lumotiga ko'ra, rivojlangan mamlakatlarda surunkali kasalligi bor bemorlarning o'rtacha **atigi 50%**
> davolanishga to'liq amal qiladi, rivojlanayotgan mamlakatlarda bu ko'rsatkich bundan ham past.
> Dori kursini yarmida tashlab qo'yish davolanishni samarasiz qiladi va antibiotiklarga chidamlilikni oshiradi.

## 🔗 Sinab ko'rish (ro'yxatdan o'tmasdan)

| | |
|---|---|
| **Demo sayt** | https://demo-bigus-189-74-99-110.sslip.io |
| Bemor sifatida | Bosh sahifada **«Bemor sifatida kirish»** tugmasi (bir bosishda) |
| Admin panel | **«Admin panel (shifokor / hamshira)»** tugmasi yoki `/#/admin` → `demo@bigus.uz` / `Demo2026` |
| Qo'lda kirish (bemor) | Karimov Aziz Botirovich, 15.01.1980, PIN `123456` |

Demo saytdagi bemorlar va ularning tarixi **namunaviy** (haqiqiy odamlar emas). Aptekalar xaritasi esa **haqiqiy**:
Toshkentdagi 1702 ta apteka. Har bir mehmon demo bemorning **o'z nusxasini** oladi, shuning uchun
bugungi dozani belgilash va kamera tekshiruvini har kim boshidan sinab ko'ra oladi. Asosiy ishchi sayt: https://bigus.uz

## Ilova qanday ishlaydi

1. **Shifokor dori tayinlaydi**: nomi, dozasi, kuniga necha mahal, soatlari, necha kun, maxsus ko'rsatma.
2. **Bemor kiradi**: F.I.O, tug'ilgan sana va 6 xonali PIN. Dori jadvali va bugungi dozalar darhol paydo bo'ladi.
3. **Eslatma**: dori vaqti kelganda ilovada va Telegram botda (ilova yopiq bo'lsa ham) xabar keladi.
   Demo saytda Telegram ataylab o'chirilgan: namunaviy bemorlarga xabar yuborilmasligi uchun.
4. **Kamera bilan tasdiq**: bemor dorini kameraga ko'rsatadi va og'ziga soladi. MediaPipe yuz va qo'l modeli
   **telefonning o'zida** ketma-ketlikni tekshiradi: yuz → dori barmoqlar orasida → qo'l ochiq og'izga → og'iz yopildi.
   Video hech qayerga yuborilmaydi. Kamera ishlamasa, qo'lda tasdiqlash ham bor, lekin shifokor qaysi usul
   ishlatilganini (📷 yoki ✋) ko'radi.
5. **Shifokor kuzatadi**: aniqlik foizi, qat'iyati past «xavfli» bemorlar, 14 kunlik grafik, kamera bilan tasdiqlangan
   dozalar ulushi, CSV eksport. Bemor nojo'ya ta'sir haqida yozsa, shifokor javob beradi.
6. **Motivatsiya**: har bir doza, video dars testi va yurish topshirig'i uchun H-Coin beriladi. Tangani
   do'kondagi sovg'alarga almashtirish mumkin. Barcha mukofotlarni server hisoblaydi va cheklaydi.
7. **Dori tugasa**: «Dori qoldig'i» kartasi necha kunga yetishini ko'rsatadi. «Qayerdan olaman?» tugmasi
   xaritada shu dori bor aptekani topadi.
8. **BIGUS AI** (Claude): bemorning dori jadvali, bugungi dozalari va shifokor ko'rsatmalarini biladi.
   Dorini qaysi aptekada topish mumkinligini ham qidirib beradi. Faqat davolanish va ilovaga oid savollarga javob beradi.
9. **Shifokor uchun hisobot**: bemor qabulga 14 kunlik qat'iyat hisobotini chop etib yoki PDF qilib olib boradi.

## BIGUS AI: ovoz va harakatlar

Bemor xohlasa **yozadi** (javob faqat matn), xohlasa **🎤 ni bosib gapiradi** (gapi matnga aylanadi, javob ovozda o'qiladi).
Har javob yonida 🔊 — istalganini qayta eshitish mumkin.

- **Harakatlar** (yozganda ham, gapirganda ham): dozani belgilash, shifokorga xabar, keyingi doza, dori qaysi aptekada.
  AI faqat **taklif qiladi** — doza yoki xabar faqat bemor «Ha» tugmasini bosgandan yoki «ha» deb javob bergandan keyin
  yoziladi (tasdiq serverda, `server/ai-actions.ts`). Dozalar `recordDose` qoidalari bo'yicha: faqat bugun, faqat o'z dorisi.
  Tarixda 🎤 (`voice`) va 💬 (`chat`) alohida ko'rinadi.
- **Xavfli belgilar** («ko'kragim og'riyapti», «nafas ololmayapman»…): javobdan qat'i nazar «📞 103» kartasi chiqadi.
- **Ovoz** — ElevenLabs, kalit faqat serverda (`server/.env`): `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID`,
  `ELEVENLABS_TTS_MODEL` (standart `eleven_v4_turbo` — o'zbek tilini qo'llaydi), `ELEVENLABS_STT_MODEL` (standart `scribe_v2`).
  Kalit bo'lmasa mikrofon ko'rinmaydi, chat avvalgidek ishlaydi. Bemor boshiga kuniga 30 ta tanish + 30 ta o'qish.
- **Javob qoidasi:** AI avval aynan savolga javob beradi; dori ro'yxati faqat dori haqida so'ralganda. Simptomda — hamdardlik,
  1–2 aniqlashtiruvchi savol, dorisiz umumiy maslahat, kerak bo'lsa «nojo'ya ta'sir bo'lishi mumkin — shifokorga aytaylikmi?».
  Ovozli javob ≤250 belgi; ro'yxatlar faqat kartada.
- **Tezlik:** ovozli javob oqim bilan keladi (ElevenLabs `/stream` → `/api/ai/speak/stream/<bir martalik chipta>`),
  birinchi so'zlar butun audio tayyor bo'lishini kutmasdan eshitiladi. Brauzer oqimni o'ynay olmasa — butun fayl.
- **Mikrofon:** HTTPS kerak; server `Permissions-Policy` sarlavhasida mikrofonni taqiqlamasligi kerak (nginx: `microphone=(self)`).
  Ruxsat berilmasa ilova Android / iPhone / kompyuter uchun aniq yo'riqnoma ko'rsatadi.
- **Haqiqiy sinov (serverda, kalitlar bilan):** `npm run demo` ishlab turganda `npm run voice:check` — 10 ta iborani
  yozib va ovoz orqali sinaydi; jadvalda STT / AI / TTS birinchi bayt / birinchi ovoz vaqti, 📋 (javob dorilarni sanagan),
  ❓ (aniqlashtiruvchi savol) belgilari; `voice-check-*.md` fayl chiqaradi.

## Yaqinlar nazorati (farzandlar / yaqinlar uchun)

Bemorning farzandlari yoki yaqinlari dori o'z vaqtida ichilyaptimi, o'z telefonidan kuzatib boradi.

- **Faqat bemor roziligi bilan.** Bemor «Mening yaqinlarim» → «Yaqinimni qo'shish» tugmasini bosib 6 xonali kod va QR oladi
  (24 soat, bir martalik). Yaqini `/#/care` sahifasida ro'yxatdan o'tib kodni kiritadi. Bemor istalgan payt yaqinini o'chiradi.
- **Nazoratchi ko'radi:** bugungi dozalar (✅ 📷 / ✋ / 👪 · ⏳ · ❌), 7 va 30 kunlik aniqlik, 30 kunlik grafik, eng ko'p
  kechikadigan vaqt, dori qoldig'i, 14 kunlik hisobot. **Ko'rmaydi:** shifokorga yozilgan xabarlar, shifokor eslatmasi, AI suhbatlar.
- **Ogohlantirishlar:** doza vaqtidan 60 daqiqa o'tib ichilmasa; har kuni 21:00 da kunlik xulosa («Onangiz bugun 3 dozadan
  3 tasini ichdi ✅»); dori 3 kundan kam qolsa. Ilova ichida qizil nishon, Telegram bot ulangan bo'lsa u yerga ham.
- **«Eslatish»:** nazoratchi bosadi → bemor ekranida «Qizingiz Dilnoza eslatyapti: Amlodipin ichish vaqti» chiqadi →
  nazoratchida «Yuborildi» → «Ko'rildi ✓». Kuniga 3 ta.
- **«Ichirdim»:** nazoratchi bugungi dozani tasdiq bilan belgilaydi (👪). Aniqlikka kiradi, tanga berilmaydi, shifokor alohida
  ko'radi. Ulanish, uzish, «Ichirdim» va «Eslatish» harakatlar jurnaliga yoziladi.
- Bugungi holat va statistika har doim **bemor vaqti** (Asia/Tashkent) bo'yicha: farzand Moskvada bo'lsa ham kunlar bir xil.
- Har bir nazoratchi so'rovida server bemorga ulanganini tekshiradi (`server/care.ts`); kod taxminiga qarshi IP, hisob va
  server bo'yicha cheklov bor.

**Cheklov:** nazoratchining telefon raqami hozircha SMS orqali tasdiqlanmaydi — u faqat login sifatida ishlatiladi.
Kelajakda SMS tasdiq qo'shiladi.

## Texnologiyalar

| Qism | Texnologiya |
|---|---|
| Frontend | React 19, TypeScript, Vite 6, Tailwind CSS 4, Motion, Recharts |
| Kompyuter ko'rishi | Google MediaPipe Tasks Vision: Face Landmarker + Hand Landmarker (brauzerda, WebAssembly/GPU) |
| Backend | Node.js 22, Express 4, o'rnatilgan SQLite (`node:sqlite`) |
| Sun'iy intellekt | Anthropic Claude (Haiku 5.5), tool use: `find_medicine`, bemor konteksti |
| Xarita | Yandex Maps JS API 2.1 (klasterlar), Leaflet (yurish topshirig'i, GPS) |
| Bildirishnomalar | Telegram Bot API (server orqali) |
| Ma'lumot manbalari | apteka.uz ochiq sahifalari va OpenStreetMap (aptekalar), gopharm.uz schema.org (dori narxlari) |
| Xavfsizlik | scrypt (parol/PIN), tasodifiy sessiya tokenlari (bazada faqat hash), 5 xato urinishdan keyin blok, IP bo'yicha cheklovlar |
| Server | Ubuntu VPS, nginx + Let's Encrypt HTTPS, systemd, har kecha bazaning zaxira nusxasi |

## Loyiha tuzilishi

```
src/
  components/          bemor ilovasi (Dashboard, CameraCheck, Pharmacies, Insights, Games, Shop, ...)
  components/admin/    shifokor paneli (Overview, Patients, Inbox, Pharmacies, Content, Settings)
  lib/adherence.ts     doza / aniqlik / seriya hisobi (frontend va server bir xil kodni ishlatadi)
  lib/intakeCheck.ts   kamera tekshiruvi mantig'i (yuz + qo'l nuqtalari → «dori ichildi»)
server/
  index.ts             REST API
  db.ts, auth.ts       SQLite sxema, sessiyalar, parol hash
  ai.ts, ai-context.ts Claude: bemor konteksti va find_medicine vositasi
  telegram.ts          eslatmalar boti
  seed-demo.ts         demo baza (namunaviy bemorlar), demo.ts — demo server
  import-*.ts          aptekalar va dorilarni ochiq manbalardan import qilish
```

## Ishga tushirish (lokal)

Node.js 22+ kerak.

```bash
npm install
cp server/.env.example server/.env      # ANTHROPIC_API_KEY, TELEGRAM_BOT_TOKEN ixtiyoriy
npm start                               # build + server → http://localhost:4000 (shifokor: /#/admin)

# Demo (alohida baza, namunaviy bemorlar):
npm run demo:seed && npm run demo       # → http://localhost:4100

# Testlar (vaqtinchalik bazada, server/data ga tegmaydi):
npm test
```

Birinchi ishga tushishda admin hisobi yaratiladi, paroli `server/data/BIRINCHI_ADMIN.txt` faylida bo'ladi.
Ishlab chiqish rejimi: `npm run server` (API, 4000) va `npm run dev` (sayt, 3000).

## Maxfiylik

- Kamera tasviri faqat qurilmada qayta ishlanadi, serverga **rasm ham, video ham yuborilmaydi**.
- AI kaliti va Telegram tokeni faqat serverda turadi, brauzerga berilmaydi.

### Telegram botni sinash (Yaqinlar nazorati)

Token faqat `server/.env` da (`TELEGRAM_BOT_TOKEN=`). Bu fayl `.gitignore` da, git'ga tushmaydi.
Bitta token bilan faqat bitta server ishlasin, aks holda bot `/start` xabarlarini yo'qotadi (409).

```
npx tsx server/telegram-check.ts                    # bot ishlayaptimi, webhook, kim ulangan
npx tsx server/telegram-check.ts --send 901234567   # shu nazoratchiga 4 ta SINOV xabari
```

Haqiqiy oqim: nazoratchi ilovasida «Telegramni ulash» → botda Start; bemor dozasi 60 daqiqadan
oshsa ogohlantirish (bir daqiqa ichida); kunlik xulosa 21:00 da (sinov uchun `CARE_DAILY_SUMMARY_AT`);
«Eslatish» bemorning Telegram'iga boradi (bemor o'z Telegram'ini ulagan bo'lsa).
- Bemorlar bazasi repozitoriyda yo'q (`server/data/` `.gitignore` ichida).
