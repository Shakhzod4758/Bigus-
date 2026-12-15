/**
 * Puts a pharmacy chain's own published catalogue (name, form, price, in stock) on all
 * of that chain's branches on the map.
 *
 *   npx tsx server/import-chain-drugs.ts <items.json> --source gopharm --match "grand\s*-?\s*(pharm|farm)|гранд\s*фарм"
 *
 * items.json: [{ name, form, price, inStock, url, image? }]
 * Package photos are downloaded once into server/data/uploads (shared by all branches).
 * Re-running replaces the earlier rows of the same source; medicines entered by staff
 * (source '') are never touched.
 */
import './env.ts';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { db, newId, now, tx, DATA_DIR } from './db.ts';

const args = process.argv.slice(2);
const file = args[0];
const opt = (k: string) => { const i = args.indexOf(k); return i > 0 ? args[i + 1] : ''; };
const source = opt('--source');
const match = opt('--match');
if (!file || !fs.existsSync(file) || !source || !match) {
  console.error('Foydalanish: npx tsx server/import-chain-drugs.ts <items.json> --source <nom> --match "<regex>"');
  process.exit(1);
}
const items: any[] = JSON.parse(fs.readFileSync(file, 'utf8'));
const re = new RegExp(match, 'i');
const branches = (db.prepare('SELECT id, name FROM pharmacies').all() as any[]).filter(p => re.test(p.name));
const s = (v: any, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : '');

// ---- package photos: one download per image, reused on every branch and on re-runs ----
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
const mapFile = path.join(UPLOAD_DIR, `.${source}-images.json`);
const imageMap: Record<string, string> = fs.existsSync(mapFile) ? JSON.parse(fs.readFileSync(mapFile, 'utf8')) : {};
const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
let downloaded = 0;
for (const it of items) {
  const u = typeof it.image === 'string' ? it.image : '';
  if (!/^https:\/\//.test(u) || /default\.(png|jpg)$/i.test(u)) continue;      // no photo / placeholder
  if (imageMap[u] && fs.existsSync(path.join(UPLOAD_DIR, path.basename(imageMap[u])))) continue;
  try {
    const res = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; pharmacy-map-import/1.0)' } });
    const type = (res.headers.get('content-type') || '').split(';')[0].trim();
    const buf = Buffer.from(await res.arrayBuffer());
    if (res.ok && EXT[type] && buf.length > 500 && buf.length < 5_000_000) {
      const name = `${crypto.randomUUID()}.${EXT[type]}`;
      fs.writeFileSync(path.join(UPLOAD_DIR, name), buf);
      imageMap[u] = `/uploads/${name}`;
      downloaded++;
    }
  } catch { /* keep going without this photo */ }
  await new Promise(r => setTimeout(r, 800)); // be gentle with the source
}
fs.writeFileSync(mapFile, JSON.stringify(imageMap, null, 1));

const del = db.prepare('DELETE FROM pharmacy_drugs WHERE pharmacy_id = ? AND source = ?');
const ins = db.prepare('INSERT INTO pharmacy_drugs(id, pharmacy_id, name, form, price, in_stock, updated_at, source, source_url, image_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
const touch = db.prepare('UPDATE pharmacies SET updated_at = ? WHERE id = ?');
const clean = items.filter(it => s(it.name, 150));
const t = now();
tx(() => {
  for (const b of branches) {
    del.run(b.id, source);
    for (const it of clean) {
      const price = Number(it.price);
      ins.run(newId(), b.id, s(it.name, 150), s(it.form, 150), Number.isFinite(price) && price > 1 ? Math.round(price) : null, it.inStock ? 1 : 0, t, source, s(it.url, 500), imageMap[it.image] || '');
    }
    touch.run(t, b.id);
  }
});
console.log(`Tayyor: ${branches.length} ta filialga ${clean.length} tadan dori yozildi (manba: ${source}); ${downloaded} ta yangi rasm, jami rasmli: ${clean.filter(it => imageMap[it.image]).length}.`);
