// A stand-in for the Claude API and ElevenLabs, so tests (and the Playwright demo) run without keys.
// The real server talks to it through ANTHROPIC_BASE_URL and ELEVENLABS_BASE_URL.
//
// Claude (POST /v1/messages) is scripted by the patient's last message:
//   "...ichdim" / "belgila"  -> tool_use mark_dose      "OTHER:<id>" -> mark_dose with that medication_id
//   "shifokorga"             -> tool_use message_doctor  "keyingi"   -> tool_use next_dose
//   "aptekada"               -> tool_use find_medicine   "ko'krag"   -> "Zudlik bilan 103 ga qo'ng'iroq qiling…"
//   after a tool_result      -> a short text answer that quotes the tool result's question
// ElevenLabs: /v1/speech-to-text -> { text: <mode.sttText> }, /v1/text-to-speech/:voice -> fake mp3.
// Test controls: POST /__mode { stt: 'ok'|'fail'|'slow', tts: 'ok'|'fail', sttText }, GET /__log, POST /__reset.
import http from 'node:http';

const SILENT_MP3 = Buffer.from('SUQzBAAAAAAAI1RTU0UAAAAPAAADTGF2ZjYwLjE2LjEwMAAAAAAAAAAAAAAA//NwwAAAAAAAAAAAAEluZm8AAAAPAAAAMAAAFE4ADg4TExgYHR0iIicnLCwyMjc3PDxBQUZGS0tLUVFWVltbYGBlZWpqb291dXp6f3+EhImJiY6Ok5OZmZ6eo6OoqK2tsrK3t729wsLHx8fMzNHR1tbb2+Hh5ubr6/Dw9fX6+v//AAAAAExhdmM2MC4zMQAAAAAAAAAAAAAAACQCZAAAAAAAABROFslTHgAAAAAAAAAAAAAAAAD/80DEAAAAA0gAAAAATEFNRTMuMTAwVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/zQsRbAAADSAAAAABVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/zQMSkAAADSAAAAABVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//NCxKMAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//NAxKQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FMy4xMDBVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/80LEowAAA0gAAAAAVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FMy4xMDBVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/80DEpAAAA0gAAAAAVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/zQsSjAAADSAAAAABVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/zQMSkAAADSAAAAABVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//NCxKMAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//NAxKQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FMy4xMDBVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/80LEowAAA0gAAAAAVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FMy4xMDBVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/80DEpAAAA0gAAAAAVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/zQsSjAAADSAAAAABVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/zQMSkAAADSAAAAABVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//NCxKMAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//NAxKQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FMy4xMDBVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/80LEowAAA0gAAAAAVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FMy4xMDBVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/80DEpAAAA0gAAAAAVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/zQsSjAAADSAAAAABVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/zQMSkAAADSAAAAABVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//NCxKMAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//NAxKQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FMy4xMDBVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/80LEowAAA0gAAAAAVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FMy4xMDBVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/80DEpAAAA0gAAAAAVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/zQsSjAAADSAAAAABVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/zQMSkAAADSAAAAABVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//NCxKMAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//NAxKQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FMy4xMDBVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/80LEowAAA0gAAAAAVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FMy4xMDBVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/80DEpAAAA0gAAAAAVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/zQsSjAAADSAAAAABVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/zQMSkAAADSAAAAABVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//NCxKMAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//NAxKQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FMy4xMDBVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/80LEowAAA0gAAAAAVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FMy4xMDBVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/80DEpAAAA0gAAAAAVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/zQsSjAAADSAAAAABVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/zQMSkAAADSAAAAABVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//NCxKMAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//NAxKQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FMy4xMDBVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/80LEowAAA0gAAAAAVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FMy4xMDBVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/80DEpAAAA0gAAAAAVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/zQsSjAAADSAAAAABVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/zQMSkAAADSAAAAABVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//NCxKMAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//NAxKQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/80LEowAAA0gAAAAAVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVU=', 'base64');

export interface MockLog { claude: any[]; stt: { fields: Record<string, string>; bytes: number; type: string }[]; tts: { voice: string; stream?: boolean; body: any; query: string }[] }

export function startMocks(port = 0): Promise<{ url: string; close: () => Promise<void>; log: MockLog; mode: any }> {
  const log: MockLog = { claude: [], stt: [], tts: [] };
  const mode: any = { stt: 'ok', tts: 'ok', sttText: 'Amlodipin dorimni ichdim' };
  const json = (res: http.ServerResponse, code: number, body: unknown) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
  const read = (req: http.IncomingMessage) => new Promise<Buffer>(r => { const c: Buffer[] = []; req.on('data', d => c.push(d)); req.on('end', () => r(Buffer.concat(c))); });

  const msg = (content: any[], stop: string) => ({
    id: 'msg_mock_' + Math.random().toString(36).slice(2), type: 'message', role: 'assistant', model: 'mock',
    content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10 },
  });
  const tool = (name: string, input: any) => msg([{ type: 'tool_use', id: 'toolu_' + Math.random().toString(36).slice(2), name, input }], 'tool_use');
  const text = (t: string) => msg([{ type: 'text', text: t }], 'end_turn');

  function claude(body: any) {
    // test switches: the next N answers are "all thinking, no text" / cut by max_tokens / a refusal
    if (mode.claudeEmpty > 0) { mode.claudeEmpty--; return msg([{ type: 'thinking', thinking: 'Bemor so‘radi…', signature: 'sig' }], 'max_tokens'); }
    if (mode.claudeCut > 0) { mode.claudeCut--; return msg([{ type: 'text', text: "Ovqatdan keyin ichgan ma'qul. Metforminning nojo'" }], 'max_tokens'); }
    if (mode.claudeRefusal > 0) { mode.claudeRefusal--; return msg([], 'refusal'); }
    const last = body.messages[body.messages.length - 1];
    if (Array.isArray(last.content) && last.content[0]?.type === 'tool_result') {
      const r = JSON.parse(last.content[0].content || '{}');
      if (r.status === 'awaiting_confirmation') return text(r.question ? `${r.question} dozasini belgilaymanmi?` : 'Shifokorga yuboraymi?');
      if (r.type === 'next_dose') return text(r.items?.length ? `Keyingi doza: ${r.items[0].med} ${r.items[0].time}.` : "Bugun doza yo'q.");
      if (r.found !== undefined) return text(r.found ? `${r.totalPharmacies} ta aptekada bor.` : "Topilmadi.");
      return text(`Xato: ${r.error || 'nomaʼlum'}`);
    }
    const m = String(typeof last.content === 'string' ? last.content : last.content?.[0]?.text || '').toLowerCase();
    const other = /other:(\S+)/.exec(m);
    if (other) return tool('mark_dose', { medication_id: other[1] });
    if (/ko'krag/.test(m)) return text("Zudlik bilan 103 ga qo'ng'iroq qiling. Shifokorga ham xabar beraymi?");
    if (/shifokorga/.test(m)) return tool('message_doctor', { text: 'Boshim aylanyapti', severity: 'moderate' });
    // a possible side effect: the model offers to tell the doctor (SYMPTOMS step 4)
    if (/oyog'im shish/.test(m)) return tool('message_doctor', { text: "Oyog'im shishdi — Amlodipinning nojo'ya ta'siri bo'lishi mumkin", severity: 'moderate' });
    if (/^[a-z]{1,4}( [a-z]{1,4}){0,2}$/.test(m) && !/^(ha|yo'q|salom)$/.test(m)) return text('Kechirasiz, yaxshi eshitmadim, yana bir bor aytasizmi?');
    if (/boshim og'ri/.test(m)) return text("Afsuski, boshingiz og'riyapti. Qachondan beri va qanchalik kuchli? Hozircha dam oling va suv iching.");
    if (/keyingi/.test(m)) return tool('next_dose', {});
    if (/aptekada/.test(m)) return tool('find_medicine', { name: 'Amlodipin' });
    const med = /(ertangi|kechagi|tugagan|lizinopril|metformin|amlodipin)/.exec(m)?.[1] || 'amlodipin';
    if (/ichdim|belgila/.test(m)) return tool('mark_dose', { medicine: med });
    return text('Salom! Sizga qanday yordam bera olaman?');
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://x');
    const body = await read(req);
    if (url.pathname === '/__mode') { Object.assign(mode, JSON.parse(body.toString() || '{}')); return json(res, 200, mode); }
    if (url.pathname === '/__log') return json(res, 200, log);
    if (url.pathname === '/__reset') { log.claude.length = 0; log.stt.length = 0; log.tts.length = 0; Object.assign(mode, { stt: 'ok', tts: 'ok', sttText: 'Amlodipin dorimni ichdim', claudeEmpty: 0, claudeCut: 0, claudeRefusal: 0 }); return json(res, 200, { ok: true }); }

    if (url.pathname === '/v1/messages' && req.method === 'POST') {
      const b = JSON.parse(body.toString());
      log.claude.push({ system: b.system, max_tokens: b.max_tokens, tools: (b.tools || []).map((t: any) => t.name), last: b.messages.at(-1) });
      return json(res, 200, claude(b));
    }
    if (url.pathname === '/v1/speech-to-text' && req.method === 'POST') {
      if (req.headers['xi-api-key'] !== 'test-eleven-key') return json(res, 401, { detail: { status: 'invalid_api_key' } });
      // minimal multipart parse: text fields + file size
      const boundary = /boundary=(.+)$/.exec(String(req.headers['content-type']))?.[1] || '';
      const fields: Record<string, string> = {}; let bytes = 0, type = '';
      for (const part of body.toString('latin1').split('--' + boundary)) {
        const name = /name="([^"]+)"/.exec(part)?.[1];
        if (!name) continue;
        const val = part.split('\r\n\r\n').slice(1).join('\r\n\r\n').replace(/\r\n$/, '');
        if (/filename=/.test(part)) { bytes = Buffer.byteLength(val, 'latin1'); type = /Content-Type: (\S+)/i.exec(part)?.[1] || ''; } else fields[name] = val;
      }
      log.stt.push({ fields, bytes, type });
      if (mode.stt === 'fail') return json(res, 402, { detail: { status: 'quota_exceeded', message: 'credits' } });
      if (mode.stt === 'slow') await new Promise(r => setTimeout(r, 16_000));
      return json(res, 200, { language_code: fields.language_code || 'uz', language_probability: 0.98, text: mode.sttText, words: [] });
    }
    const tts = /^\/v1\/text-to-speech\/([^/]+?)(\/stream)?$/.exec(url.pathname);
    if (tts && req.method === 'POST') {
      log.tts.push({ voice: tts[1], stream: !!tts[2], body: JSON.parse(body.toString()), query: url.search });
      if (mode.tts === 'fail') return json(res, 500, { detail: 'boom' });
      if (mode.ttsDelayMs) await new Promise(r => setTimeout(r, mode.ttsDelayMs));
      res.writeHead(200, { 'Content-Type': 'audio/mpeg' });
      if (!tts[2]) return res.end(SILENT_MP3);   // 1.2 s of real, playable silence (so the browser really "speaks")
      // /stream: the same mp3 in 4 pieces, 150 ms apart — like audio arriving while it is generated
      const step = Math.ceil(SILENT_MP3.length / 4);
      for (let i = 0; i < SILENT_MP3.length; i += step) {
        res.write(SILENT_MP3.subarray(i, i + step));
        await new Promise(r => setTimeout(r, mode.ttsChunkMs ?? 150));
      }
      return res.end();
    }
    json(res, 404, { error: 'mock: no route ' + url.pathname });
  });
  return new Promise(resolve => server.listen(port, '127.0.0.1', () => {
    const a = server.address() as any;
    resolve({ url: `http://127.0.0.1:${a.port}`, log, mode, close: () => new Promise<void>(r => server.close(() => r())) });
  }));
}

// `node --import tsx tests/mock-apis.ts 4999` — for running the demo site against the mocks.
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop()!)) {
  startMocks(Number(process.argv[2] || 4999)).then(m => console.log('mock APIs on ' + m.url));
}
