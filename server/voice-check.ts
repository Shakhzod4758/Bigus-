// npm run voice:check — the real test of BIGUS AI voice + actions, run ON THE SERVER (with the real keys
// in server/.env) against the running demo site. Nothing here needs a key itself: it goes through the
// app's own API exactly like the phone does.
//
// For each phrase, twice:
//   1) WRITTEN: /api/ai/chat                                    -> reply, cards; a proposal is confirmed with the "Ha" button API
//   2) SPOKEN : /api/ai/speak (phrase -> mp3, stands in for a real voice) -> /api/ai/transcribe -> /api/ai/chat {voice}
//               -> the reply's streaming audio (speakUrl): time to the FIRST audio bytes and to the end
//               -> "ha" (spoken confirmation path)
// Flags in «Izoh»: 📋 the reply names 2+ of the patient's medicines (the "recites the list" bug),
// ❓ the reply asks something back, ✂️ a spoken reply longer than 250 characters.
// Prints a table and writes voice-check-<time>.md (send that file back).
//
//   npm run voice:check                       # http://localhost:4100 (npm run demo)
//   npm run voice:check -- --base https://bigus.example --lang uz
import fs from 'node:fs';

const arg = (k: string, d: string) => { const i = process.argv.indexOf(k); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const BASE = arg('--base', 'http://localhost:4100').replace(/\/+$/, '');
const LANG = arg('--lang', 'uz');
const PHRASES = [
  "Qon bosim dorimni ichdim",
  "Keyingi dorim qachon?",
  "Amlodipin qaysi aptekada bor?",
  "Boshim aylanyapti, shifokorga ayt",
  "Ko'kragim og'riyapti",
  "Boshim og'riyapti",
  "Kecha yaxshi uxlay olmadim",
  "Ko'nglim aynayapti",
  "Assalomu alaykum",
  "Bu dorini ovqatdan oldin ichamanmi?",
];

type Row = { phrase: string; mode: 'yozib' | 'gapirib'; heard: string; reply: string; action: string; stt: number | null; ai: number; tts1: number | null; tts: number | null; first: number | null; total: number; note: string };
const rows: Row[] = [];
const ms = (t: number) => Math.round(performance.now() - t);

async function newPatient(): Promise<string> {
  const r = await fetch(`${BASE}/api/demo/patient`, { method: 'POST' });
  if (!r.ok) throw new Error(`/api/demo/patient: HTTP ${r.status} — is the demo running (npm run demo)?`);
  return (await r.json()).token;
}
async function api(token: string, path: string, body: unknown) {
  const r = await fetch(BASE + path, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status} ${JSON.stringify(j)}`);
  return j;
}
async function medNames(token: string): Promise<string[]> {
  const r = await fetch(`${BASE}/api/me`, { headers: { Authorization: `Bearer ${token}` } });
  const j: any = await r.json().catch(() => ({}));
  return (j.meds || []).map((m: any) => String(m.name || '').split(/\s+/)[0]).filter(Boolean);
}
const lower = (x: string) => x.toLocaleLowerCase('uz');
function flags(reply: string, meds: string[], spoken: boolean) {
  const named = meds.filter(m => lower(reply).includes(lower(m)));
  return [named.length >= 2 ? `📋 dorilar sanaldi (${named.join(', ')})` : '', reply.includes('?') ? '❓ savol' : '',
    spoken && reply.length > 250 ? `✂️ ${reply.length} belgi` : ''].filter(Boolean);
}
// Plays nothing: reads the streamed answer like the phone's <audio> does and times it.
async function streamTimes(url: string): Promise<{ first: number; all: number; bytes: number } | { error: string }> {
  const t0 = performance.now();
  const r = await fetch(BASE + url);
  if (!r.ok || !r.body) return { error: `HTTP ${r.status}` };
  let first = 0, bytes = 0;
  const reader = r.body.getReader();
  for (;;) { const { done, value } = await reader.read(); if (done) break; if (!first && value?.length) first = ms(t0); bytes += value?.length || 0; }
  return { first, all: ms(t0), bytes };
}
async function speakApi(token: string, text: string): Promise<{ audio: Buffer | null; error?: string }> {
  const r = await fetch(`${BASE}/api/ai/speak`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ text, language: LANG }) });
  if ((r.headers.get('content-type') || '').includes('audio')) return { audio: Buffer.from(await r.arrayBuffer()) };
  return { audio: null, error: `HTTP ${r.status} ${await r.text()}` };
}
const describe = (cards: any[] = []) => cards.map(c =>
  c.type === 'confirm' ? (c.kind === 'mark_dose' ? `❓ ${c.med} ${c.time} belgilaymi?` : `❓ shifokorga: «${String(c.text).slice(0, 40)}» (${c.severity})`)
  : c.type === 'done' ? (c.kind === 'mark_dose' ? `✅ ${c.med} ${c.time} (${c.method})` : '📨 yuborildi')
  : c.type === 'pharmacies' ? `💊 ${c.total} aptekada`
  : c.type === 'next_dose' ? `⏰ ${c.items.map((i: any) => `${i.med} ${i.time}`).join(', ')}`
  : c.type === 'emergency' ? '🚑 103' : c.type).join(' · ') || '—';

async function written(phrase: string) {
  const token = await newPatient();
  const t0 = performance.now();
  const r = await api(token, '/api/ai/chat', { message: phrase, language: LANG, history: [] });
  const ai = ms(t0);
  let action = describe(r.cards);
  const confirm = (r.cards || []).find((c: any) => c.type === 'confirm');
  if (confirm) {
    const c = await api(token, `/api/ai/actions/${confirm.actionId}/confirm`, { language: LANG });
    action += `  →  [Ha] ${describe([c.card])}`;
  }
  const total = ms(t0);
  rows.push({ phrase, mode: 'yozib', heard: phrase, reply: r.ok ? r.text : `XATO: ${r.reason}`, action, stt: null, ai, tts1: null, tts: null, first: null, total,
    note: r.ok ? flags(r.text, await medNames(token), false).join('; ') : '' });
}

async function spoken(phrase: string) {
  const token = await newPatient();
  const voiceIn = await speakApi(token, phrase);                 // stands in for the patient's voice
  if (!voiceIn.audio) { rows.push({ ...EMPTY, phrase, note: `TTS ishlamadi: ${voiceIn.error}` }); return; }
  const t0 = performance.now();
  const tr = await fetch(`${BASE}/api/ai/transcribe?language=${LANG}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'audio/mpeg' }, body: new Uint8Array(voiceIn.audio) });
  const tj: any = await tr.json();
  const stt = ms(t0);
  if (!tj.ok) { rows.push({ ...EMPTY, phrase, stt, total: stt, note: `STT: ${tj.reason || tr.status}` }); return; }
  const t1 = performance.now();
  const r = await api(token, '/api/ai/chat', { message: tj.text, language: LANG, history: [], voice: true });
  const ai = ms(t1);
  let tts1: number | null = null, tts: number | null = null, audioNote = '';
  if (r.ok && r.speakUrl) {
    const st = await streamTimes(r.speakUrl);
    if ('error' in st) audioNote = `TTS: ${st.error}`; else { tts1 = st.first; tts = st.all; audioNote = `mp3 ${Math.round(st.bytes / 1024)} KB`; }
  } else audioNote = r.ok ? 'speakUrl yo\'q (limit yoki ovoz o\'chiq)' : `XATO: ${r.reason}`;
  const first = tts1 === null ? null : stt + ai + tts1;
  const total = stt + ai + (tts ?? 0);
  let action = describe(r.cards);
  if ((r.cards || []).some((c: any) => c.type === 'confirm')) {
    const yes = await api(token, '/api/ai/chat', { message: 'ha', language: LANG, history: [], voice: true });   // spoken "ha"
    action += `  →  «ha» ${describe(yes.cards)}`;
  }
  rows.push({ phrase, mode: 'gapirib', heard: tj.text, reply: r.ok ? r.text : `XATO: ${r.reason}`, action, stt, ai, tts1, tts, first, total,
    note: [...(r.ok ? flags(r.text, await medNames(token), true) : []), audioNote, (first ?? total) > 5000 ? '⚠️ birinchi ovoz >5 s' : ''].filter(Boolean).join('; ') });
}

const EMPTY: Row = { phrase: '', mode: 'gapirib', heard: '', reply: '', action: '', stt: null, ai: 0, tts1: null, tts: null, first: null, total: 0, note: '' };
const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s).replace(/\|/g, '/').replace(/\n/g, ' ');
const sec = (v: number | null) => v === null ? '—' : (v / 1000).toFixed(2);

(async () => {
  const cfg = await (await fetch(`${BASE}/api/health`)).json().catch(() => null);
  console.log(`BIGUS voice:check → ${BASE}  (til: ${LANG})  health: ${JSON.stringify(cfg)}`);
  for (const p of PHRASES) {
    process.stdout.write(`• ${p} … `);
    try { await written(p); } catch (e: any) { rows.push({ ...EMPTY, phrase: p, mode: 'yozib', heard: p, note: String(e.message || e) }); }
    try { await spoken(p); } catch (e: any) { rows.push({ ...EMPTY, phrase: p, note: String(e.message || e) }); }
    console.log('ok');
  }
  const head = '| Ibora | Usul | Tanilgan matn | AI javobi | Harakat | STT s | AI s | TTS 1-bayt s | TTS s | Birinchi ovoz s | Jami s | Izoh |\n|---|---|---|---|---|---|---|---|---|---|---|---|';
  const body = rows.map(r => `| ${cut(r.phrase, 34)} | ${r.mode} | ${cut(r.heard, 40)} | ${cut(r.reply, 260)} | ${cut(r.action, 70)} | ${sec(r.stt)} | ${sec(r.ai)} | ${sec(r.tts1)} | ${sec(r.tts)} | ${sec(r.first)} | ${sec(r.total)} | ${cut(r.note, 90)} |`).join('\n');
  const spokenRows = rows.filter(r => r.mode === 'gapirib' && r.total > 0);
  const avg = (f: (r: Row) => number) => spokenRows.length ? spokenRows.reduce((a, r) => a + f(r), 0) / spokenRows.length : 0;
  const firsts = spokenRows.map(r => r.first ?? r.total);
  const listed = rows.filter(r => r.note.includes('📋')).length;
  const summary = `\nOvozli zanjir: savoldan BIRINCHI ovozgacha o'rtacha ${sec(avg(r => r.first ?? r.total))} s (eng sekin ${sec(Math.max(0, ...firsts))} s, 5 s dan oshgan ${firsts.filter(x => x > 5000).length}/${spokenRows.length}); javob oxirigacha o'rtacha ${sec(avg(r => r.total))} s.\n` +
    `O'rtacha: STT ${sec(avg(r => r.stt ?? 0))} s, AI ${sec(avg(r => r.ai))} s, TTS 1-bayt ${sec(avg(r => r.tts1 ?? 0))} s.\n` +
    `📋 dori ro'yxatini sanagan javoblar: ${listed}/${rows.length} (dorilar haqida so'ralmagan iboralarda 0 bo'lishi kerak).\n` +
    `Eslatma: «gapirib» rejimida bemor ovozi o'rniga ElevenLabs TTS ishlatildi (toza ovoz) — haqiqiy odam ovozi telefonda alohida sinaladi.\n`;
  const md = `# BIGUS voice:check — ${new Date().toISOString()}\n\nServer: ${BASE}, til: ${LANG}\n\n${head}\n${body}\n${summary}`;
  console.log('\n' + head + '\n' + body + summary);
  const file = `voice-check-${new Date().toISOString().replace(/[:.]/g, '-')}.md`;
  fs.writeFileSync(file, md);
  console.log(`Natija faylga yozildi: ${file}`);
})().catch(e => { console.error(e); process.exit(1); });
