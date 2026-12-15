// Quick check that the AI key in server/.env works (and has credit):  npx tsx server/ai-check.ts
import './env.ts';
import Anthropic from '@anthropic-ai/sdk';

const model = process.env.AI_MODEL || 'claude-haiku-5-5';
if (!process.env.ANTHROPIC_API_KEY) { console.log("Kalit yo'q: server/.env da ANTHROPIC_API_KEY ni kiriting."); process.exit(1); }
try {
  const r = await new Anthropic().messages.create({ model, max_tokens: 16, messages: [{ role: 'user', content: 'Reply with: OK' }] });
  console.log(`Ishlayapti ✓  model: ${r.model}`);
} catch (e: any) {
  const msg = String(e?.message || e);
  console.log(/credit balance/i.test(msg) ? "Ishlamayapti: hisobda kredit tugagan (console.anthropic.com → Plans & Billing)."
    : e?.status === 401 ? "Ishlamayapti: kalit noto'g'ri yoki bekor qilingan."
    : `Ishlamayapti: ${e?.status || ''} ${msg.slice(0, 200)}`);
  process.exit(1);
}
