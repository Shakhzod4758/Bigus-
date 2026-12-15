/**
 * Translates an import file's pharmacy names / addresses / hours / descriptions
 * (mostly Russian or Uzbek Cyrillic) into Uzbek (Latin), so the map speaks the
 * same language as the rest of the site.
 *
 *   npx tsx server/translate-pharmacies.ts <in.json> <out.json>
 *
 * Uses ANTHROPIC_API_KEY from server/.env. Every translated item is cached in
 * <in>.translations.json, so running it again only pays for new pharmacies.
 */
import './env.ts';
import fs from 'node:fs';
import Anthropic from '@anthropic-ai/sdk';

const [inFile, outFile] = process.argv.slice(2);
if (!inFile || !outFile) { console.error('Foydalanish: npx tsx server/translate-pharmacies.ts <in.json> <out.json>'); process.exit(1); }
const items: any[] = JSON.parse(fs.readFileSync(inFile, 'utf8'));
const cacheFile = inFile.replace(/\.json$/, '') + '.translations.json';
const cache: Record<string, any> = fs.existsSync(cacheFile) ? JSON.parse(fs.readFileSync(cacheFile, 'utf8')) : {};

const client = new Anthropic();
const MODEL = 'claude-opus-5-5';

const SYSTEM = `You convert pharmacy listings for a map in Tashkent, Uzbekistan into Uzbek (Latin script, modern official orthography: o‘, g‘, sh, ch, ng; use the ‘ character U+2018 in o‘ and g‘, and ’ U+2019 for the tutuq belgisi).
Input: a JSON array of objects {k, name, address, hours, description}. Output: ONLY a JSON array with the same objects and the same "k", every field converted. No commentary.

Rules:
- name: keep brand names that are already in Latin exactly as they are (e.g. "Arzon Apteka №55", "Oxy Med", "Grand Pharm"). Transliterate Cyrillic brand names to Latin (Гранд Фарм → Grand Farm, Окси Мед → Oxy Med, Дорихона → Dorixona). Translate generic words: аптека/апт. → dorixona, сеть аптек → dorixonalar tarmog‘i, филиал → filial, кафе → kafe, супермаркет → supermarket. Drop legal-form tails ООО/OOO/ЧП/ИП/МЧЖ/XK/АК. Keep № numbers. Keep a landmark in brackets but translate it ((ул. Бабура) → (Bobur ko‘chasi)).
- address: Uzbek order and words. Ташкент → Toshkent. District: Чиланзарский район → Chilonzor tumani (Mirzo Ulug‘bek, Olmazor, Bektemir, Mirobod, Sergeli, Uchtepa, Chilonzor, Shayxontohur, Yunusobod, Yakkasaroy, Yashnobod, Yangihayot). ул. X / улица X → X ko‘chasi; пр-т / проспект X → X shoh ko‘chasi; м-в / массив / мкр X → X mavzesi; квартал N → N-kvartal; проезд → tor ko‘chasi; пл. → maydoni; д. 17 / дом-17 → 17-uy; кв./квартира 7 → 7-xonadon; офис 116 → 116-ofis; пересечение улиц → ... ko‘chalari kesishmasi. Use the Uzbek spelling of street names (Навои → Navoiy, Бабура → Bobur, Ахмад Дониша → Ahmad Donish, Фараби → Forobiy, Мирзо-Улугбека → Mirzo Ulug‘bek, Шота Руставели → Shota Rustaveli, Буюк Ипак йули → Buyuk Ipak yo‘li, Катартал → Qatortol, Кара Камыш → Qoraqamish). Remove stray symbols and doubled spaces.
- hours: normalize. "8.00-20.00; без перерыва; вых.: вс." → "08:00–20:00, tanaffussiz, yakshanba dam olish kuni". "круглосуточно" / "(24/7)" → "24/7". "без выходных" → "dam olish kunisiz". OpenStreetMap form "Mo-Su 08:00-23:00" → "Har kuni 08:00–23:00"; "Mo-Sa 08:00-20:00;Su 09:00-20:00" → "Du–Sh 08:00–20:00, Ya 09:00–20:00" (Du, Se, Ch, Pa, Ju, Sh, Ya). Strip brackets. Empty stays empty.
- description: translate into natural, short Uzbek (max ~250 characters). "Ориентир: X" → "Mo‘ljal: X" (translated, e.g. рынок → bozori, напротив → ro‘parasida, рядом с → yonida, роддом → tug‘ruqxona). Remove bureaucratic boilerplate ("Особая специализированная организация системы здравоохранения..." → "Dori vositalari savdosi."). Keep useful facts (payment terminal, delivery, discounts). Empty stays empty.
- Never invent facts that are not in the input.`;

type Item = { k: string; name: string; address: string; hours: string; description: string };
const hasCyr = (s: string) => /[Ѐ-ӿ]/.test(s || '');
const needs = (it: any) => hasCyr(it.name) || hasCyr(it.address) || hasCyr(it.hours) || hasCyr(it.description) || /\b(Mo|Tu|We|Th|Fr|Sa|Su)\b/.test(it.hours || '');

async function translate(batch: Item[]): Promise<Item[]> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await client.messages.create({
        model: MODEL,
        max_tokens: 16000,
        output_config: { effort: 'low' },
        system: SYSTEM,
        messages: [{ role: 'user', content: JSON.stringify(batch) }],
      });
      if (res.stop_reason === 'refusal') throw new Error('refusal');
      const text = res.content.filter(b => b.type === 'text').map(b => (b as any).text).join('');
      const json = JSON.parse(text.slice(text.indexOf('['), text.lastIndexOf(']') + 1));
      if (!Array.isArray(json)) throw new Error('not an array');
      const byK = new Map(json.map((x: any) => [String(x.k), x]));
      const out = batch.map(b => byK.get(b.k)).filter(Boolean) as Item[];
      if (out.length !== batch.length) throw new Error(`got ${out.length}/${batch.length}`);
      return out;
    } catch (e: any) {
      if (e instanceof Anthropic.AuthenticationError) throw e;
      console.warn(`  urinish ${attempt}: ${e?.message || e}`);
      await new Promise(r => setTimeout(r, 3000 * attempt));
    }
  }
  throw new Error('translation failed');
}

// A batch that keeps failing is split in two; a single item that still fails keeps its original text.
async function translateSafe(batch: Item[]): Promise<Item[]> {
  try { return await translate(batch); }
  catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw e;
    if (batch.length === 1) { console.warn(`  o'tkazib yuborildi: ${batch[0].k}`); return []; }
    const mid = Math.ceil(batch.length / 2);
    return [...await translateSafe(batch.slice(0, mid)), ...await translateSafe(batch.slice(mid))];
  }
}

const todo = items.filter(it => needs(it) && !cache[it.externalId]);
console.log(`Tarjima kerak: ${todo.length} ta (keshda: ${Object.keys(cache).length})`);
const SIZE = 30;
for (let i = 0; i < todo.length; i += SIZE) {
  const batch = todo.slice(i, i + SIZE).map(it => ({ k: it.externalId, name: it.name || '', address: it.address || '', hours: it.hours || '', description: it.description || '' }));
  const res = await translateSafe(batch);
  for (const r of res) cache[r.k] = { name: r.name, address: r.address, hours: r.hours, description: r.description };
  fs.writeFileSync(cacheFile, JSON.stringify(cache, null, 1));
  console.log(`${Math.min(i + SIZE, todo.length)}/${todo.length}`);
}

const out = items.map(it => {
  const t = cache[it.externalId];
  if (!t) return it;
  return { ...it, name: t.name || it.name, address: t.address || it.address, hours: t.hours ?? it.hours, description: t.description ?? it.description };
});
const left = out.filter(it => hasCyr(it.name) || hasCyr(it.address)).length;
fs.writeFileSync(outFile, JSON.stringify(out, null, 1));
console.log(`Tayyor: ${outFile} (kirillda qolgan nom/manzil: ${left})`);
