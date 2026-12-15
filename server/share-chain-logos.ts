/**
 * Branches of a pharmacy chain without a photo get the chain's logo.
 *
 * A picture counts as the chain's logo only when at least two branches of the same chain
 * already carry exactly the same image (compared by content) (a storefront photo is never shared), so a
 * photo of one branch is never shown for another.
 *
 *   npx tsx server/share-chain-logos.ts           (add --dry to only report)
 */
import './env.ts';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { db, DATA_DIR } from './db.ts';
import { normText } from '../src/lib/search.ts';

const dry = process.argv.includes('--dry');
// "Dori-Darmon AK (filial 25)", "GrandPharm №63", "Oxy-Med (Karakamish-4)" → "dori darmon", "grandpharm", "oxy med"
const chainKey = (name: string) => normText(name)
  .replace(/\(.*?\)/g, ' ')
  .replace(/№\s*\d+|\bfilial\b.*$|\d+/g, ' ')
  .replace(/\b(dorixonasi|dorixonalari|dorixona|apteka|tarmog'i|mchj|ooo|ak|xk)\b/g, ' ')
  .replace(/[^a-z0-9' ]+/g, ' ')
  .replace(/\s+/g, '')
  .trim();

const rows = db.prepare('SELECT id, name, photo_url FROM pharmacies').all() as any[];
const groups = new Map<string, any[]>();
for (const r of rows) {
  const k = chainKey(r.name);
  if (k.length < 3) continue;
  if (!groups.has(k)) groups.set(k, []);
  groups.get(k)!.push(r);
}
// Same picture = same bytes (every branch's copy was downloaded separately, under its own name).
const hashCache = new Map<string, string>();
const hashOf = (url: string) => {
  if (!hashCache.has(url)) {
    let h = url;
    const m = /^\/uploads\/(.+)$/.exec(url);
    if (m) { try { h = crypto.createHash('sha1').update(fs.readFileSync(path.join(DATA_DIR, 'uploads', m[1]))).digest('hex'); } catch { /* missing file */ } }
    hashCache.set(url, h);
  }
  return hashCache.get(url)!;
};
const upd = db.prepare("UPDATE pharmacies SET photo_url = ? WHERE id = ? AND photo_url = ''");
let total = 0;
for (const [k, list] of groups) {
  if (list.length < 3) continue;
  const counts = new Map<string, { n: number; url: string }>();
  for (const r of list) if (r.photo_url) {
    const h = hashOf(r.photo_url);
    const c = counts.get(h) || { n: 0, url: r.photo_url };
    c.n++; counts.set(h, c);
  }
  const best = [...counts.values()].sort((a, b) => b.n - a.n)[0];
  const [logo, n] = best ? [best.url, best.n] : ['', 0];
  if (!logo || n < 2) continue;
  const missing = list.filter(r => !r.photo_url);
  if (!missing.length) continue;
  if (!dry) for (const r of missing) upd.run(logo, r.id);
  total += missing.length;
  console.log(`${k}: ${list.length} filial, logotip ${n} tasida bor → ${missing.length} tasiga qo'yildi`);
}
console.log(`${dry ? '(sinov) ' : ''}Jami: ${total} ta aptekaga tarmoq logotipi.`);
