/**
 * Imports pharmacies from a prepared JSON file into the database.
 *
 *   npx tsx server/import-pharmacies.ts <file.json>             real database (server/data)
 *   BIGUS_DATA_DIR=server/data-demo npx tsx server/import-pharmacies.ts <file.json>
 *
 * Each item: { externalId, source, sourceUrl, name, address, phone, hours, is24h,
 *              description, lat, lng, imageUrl?, galleryUrls? }
 * Running it again updates the same pharmacies (matched by externalId) instead of
 * adding duplicates. Medicines and anything staff added by hand are not touched.
 * Photos are downloaded once into server/data/uploads.
 */
import './env.ts';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { db, newId, now, json, DATA_DIR } from './db.ts';

const file = process.argv[2];
if (!file || !fs.existsSync(file)) { console.error('Fayl topilmadi: ' + file); process.exit(1); }
const items: any[] = JSON.parse(fs.readFileSync(file, 'utf8'));
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

async function download(url: string): Promise<string> {
  if (!/^https:\/\//.test(url)) return '';
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; pharmacy-map-import/1.0)' } });
    const type = (res.headers.get('content-type') || '').split(';')[0].trim();
    if (!res.ok || !EXT[type]) return '';
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 500 || buf.length > 8_000_000) return '';
    const name = `${crypto.randomUUID()}.${EXT[type]}`;
    fs.writeFileSync(path.join(UPLOAD_DIR, name), buf);
    return `/uploads/${name}`;
  } catch { return ''; }
  finally { await sleep(700); } // be gentle with the source server
}

const find = db.prepare('SELECT * FROM pharmacies WHERE external_id = ?');
const ins = db.prepare(`INSERT INTO pharmacies(id, name, address, phone, hours, is_24h, description, lat, lng, photo_url, gallery, source, source_url, external_id, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
const upd = db.prepare(`UPDATE pharmacies SET name = ?, address = ?, phone = ?, hours = ?, is_24h = ?, description = ?, lat = ?, lng = ?,
  photo_url = ?, gallery = ?, source = ?, source_url = ?, updated_at = ? WHERE id = ?`);
const s = (v: any, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

let added = 0, updated = 0, photos = 0, skipped = 0;
for (const [i, it] of items.entries()) {
  const lat = Number(it.lat), lng = Number(it.lng);
  if (!it.externalId || !s(it.name, 150) || !Number.isFinite(lat) || !Number.isFinite(lng)) { skipped++; continue; }
  const old = find.get(String(it.externalId)) as any;
  // Photos: keep the ones already downloaded for this pharmacy, fetch only new ones.
  let photo = old?.photo_url || '';
  if (!photo && it.imageUrl) { photo = await download(it.imageUrl); if (photo) photos++; }
  let gallery: string[] = old ? json<string[]>(old.gallery, []) : [];
  if (!gallery.length && Array.isArray(it.galleryUrls)) {
    for (const u of it.galleryUrls.slice(0, 8)) { const g = await download(u); if (g) { gallery.push(g); photos++; } }
  }
  const row = [s(it.name, 150), s(it.address, 300), s(it.phone, 120), s(it.hours, 100), it.is24h ? 1 : 0, s(it.description, 2000), lat, lng,
    photo, JSON.stringify(gallery), s(it.source, 40), s(it.sourceUrl, 500)];
  if (old) { upd.run(...row, now(), old.id); updated++; }
  else { ins.run(newId(), ...row, String(it.externalId), now(), now()); added++; }
  if ((i + 1) % 100 === 0) console.log(`${i + 1}/${items.length}...`);
}
// --sync: pharmacies from the same sources that are no longer in the file (e.g. an
// OpenStreetMap point that turned out to be a duplicate) are removed — unless staff
// already added medicines to them.
let removed = 0;
if (process.argv.includes('--sync')) {
  const keep = new Set(items.map(it => String(it.externalId)));
  const sources = [...new Set(items.map(it => String(it.source || '')).filter(Boolean))];
  for (const src of sources) {
    const rows = db.prepare(`SELECT p.* FROM pharmacies p WHERE p.source = ? AND p.external_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM pharmacy_drugs d WHERE d.pharmacy_id = p.id)`).all(src) as any[];
    for (const r of rows) {
      if (keep.has(r.external_id)) continue;
      db.prepare('DELETE FROM pharmacies WHERE id = ?').run(r.id);
      for (const u of [r.photo_url, ...json<string[]>(r.gallery, [])]) {
        const m = /^\/uploads\/([a-f0-9-]{36}\.(?:jpg|png|webp))$/.exec(u || '');
        if (m) fs.rmSync(path.join(UPLOAD_DIR, m[1]), { force: true });
      }
      removed++;
    }
  }
}
console.log(`Tayyor: ${removed ? `${removed} ta eskisi olib tashlandi, ` : ''}${added} ta qo'shildi, ${updated} ta yangilandi, ${photos} ta rasm yuklandi, ${skipped} ta o'tkazib yuborildi.`);
