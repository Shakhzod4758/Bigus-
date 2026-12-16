// npm run voice:check — the real test of BIGUS AI voice + actions, run ON THE SERVER (with the real keys
// in server/.env) against the running demo site. Nothing here needs a key itself: it goes through the
// app's own API exactly like the phone does.
//
// For each phrase, twice:
//   1) WRITTEN: /api/ai/chat                                    -> reply, cards; a proposal is confirmed with the "Ha" button API
//   2) SPOKEN : /api/ai/speak (phrase -> mp3, stands in for a real voice) -> /api/ai/transcribe -> /api/ai/chat {voice}
//               -> "ha" (spoken confirmation path) -> /api/ai/speak (the reply)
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
];

type Row = { phrase: string; mode: 'yozib' | 'gapirib'; heard: string; reply: string; action: string; stt: number | null; ai: number; tts: number | null; total: number; note: string };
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
  rows.push({ phrase, mode: 'yozib', heard: phrase, reply: r.ok ? r.text : `XATO: ${r.reason}`, action, stt: null, ai, tts: null, total: ms(t0), note: '' });
}

async function spoken(phrase: string) {
  const token = await newPatient();
  const voiceIn = await speakApi(token, phrase);                 // stands in for the patient's voice
  if (!voiceIn.audio) { rows.push({ phrase, mode: 'gapirib', heard: '', reply: '', action: '', stt: null, ai: 0, tts: null, total: 0, note: `TTS ishlamadi: ${voiceIn.error}` }); return; }
  const t0 = performance.now();
  const tr = await fetch(`${BASE}/api/ai/transcribe?language=${LANG}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'audio/mpeg' }, body: new Uint8Array(voiceIn.audio) });
  const tj: any = await tr.json();
  const stt = ms(t0);
  if (!tj.ok) { rows.push({ phrase, mode: 'gapirib', heard: '', reply: '', action: '', stt, ai: 0, tts: null, total: stt, note: `STT: ${tj.reason || tr.status}` }); return; }
  const t1 = performance.now();
  const r = await api(token, '/api/ai/chat', { message: tj.text, language: LANG, history: [], voice: true });
  const ai = ms(t1);
  const t2 = performance.now();
  const out = r.ok ? await speakApi(token, r.text) : { audio: null, error: r.reason };
  const tts = ms(t2);
  const total = ms(t0);
  let action = describe(r.cards);
  if ((r.cards || []).some((c: any) => c.type === 'confirm')) {
    const yes = await api(token, '/api/ai/chat', { message: 'ha', language: LANG, history: [], voice: true });   // spoken "ha"
    action += `  →  «ha» ${describe(yes.cards)}`;
  }
  rows.push({ phrase, mode: 'gapirib', heard: tj.text, reply: r.ok ? r.text : `XATO: ${r.reason}`, action, stt, ai, tts, total,
    note: [r.ok && r.text.length > 600 ? `javob ${r.text.length} belgi (>600)` : '', out.audio ? `mp3 ${Math.round(out.audio.length / 1024)} KB` : `TTS: ${out.error}`, total > 5000 ? '⚠️ >5 s' : ''].filter(Boolean).join('; ') });
}

const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s).replace(/\|/g, '/').replace(/\n/g, ' ');
const sec = (v: number | null) => v === null ? '—' : (v / 1000).toFixed(2);

(async () => {
  const cfg = await (await fetch(`${BASE}/api/health`)).json().catch(() => null);
  console.log(`BIGUS voice:check → ${BASE}  (til: ${LANG})  health: ${JSON.stringify(cfg)}`);
  for (const p of PHRASES) {
    process.stdout.write(`• ${p} … `);
    try { await written(p); } catch (e: any) { rows.push({ phrase: p, mode: 'yozib', heard: p, reply: '', action: '', stt: null, ai: 0, tts: null, total: 0, note: String(e.message || e) }); }
    try { await spoken(p); } catch (e: any) { rows.push({ phrase: p, mode: 'gapirib', heard: '', reply: '', action: '', stt: null, ai: 0, tts: null, total: 0, note: String(e.message || e) }); }
    console.log('ok');
  }
  const head = '| Ibora | Usul | Tanilgan matn | AI javobi | Harakat | STT s | AI s | TTS s | Jami s | Izoh |\n|---|---|---|---|---|---|---|---|---|---|';
  const body = rows.map(r => `| ${cut(r.phrase, 34)} | ${r.mode} | ${cut(r.heard, 40)} | ${cut(r.reply, 140)} | ${cut(r.action, 70)} | ${sec(r.stt)} | ${sec(r.ai)} | ${sec(r.tts)} | ${sec(r.total)} | ${cut(r.note, 60)} |`).join('\n');
  const spokenRows = rows.filter(r => r.mode === 'gapirib' && r.total > 0);
  const avg = spokenRows.length ? spokenRows.reduce((a, r) => a + r.total, 0) / spokenRows.length : 0;
  const summary = `\nOvozli zanjir (STT + AI + TTS) o'rtacha: ${sec(avg)} s; eng sekin: ${sec(Math.max(0, ...spokenRows.map(r => r.total)))} s; 5 s dan oshgan: ${spokenRows.filter(r => r.total > 5000).length}/${spokenRows.length}.\n` +
    `Eslatma: «gapirib» rejimida bemor ovozi o'rniga ElevenLabs TTS ishlatildi (toza ovoz) — haqiqiy odam ovozi telefonda alohida sinaladi.\n`;
  const md = `# BIGUS voice:check — ${new Date().toISOString()}\n\nServer: ${BASE}, til: ${LANG}\n\n${head}\n${body}\n${summary}`;
  console.log('\n' + head + '\n' + body + summary);
  const file = `voice-check-${new Date().toISOString().replace(/[:.]/g, '-')}.md`;
  fs.writeFileSync(file, md);
  console.log(`Natija faylga yozildi: ${file}`);
})().catch(e => { console.error(e); process.exit(1); });
