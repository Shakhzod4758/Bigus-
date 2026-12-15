// Admin: pharmacies shown to patients on the map, with their photo and the
// medicines they stock (name, form, price, in stock).
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { PlusCircle, Pencil, Trash2, MapPin, Pill, Upload, X, Search, LocateFixed, ClipboardPaste, Check, Store } from 'lucide-react';
import { api, tokens, ApiError } from '../../lib/api';
import { loadYmaps, DEFAULT_CENTER, fmtSum } from '../../lib/ymaps';
import { Card, Btn, Field, inputCls, Empty, Modal, errText, fmtDate } from './ui';
import { cn } from '../../lib/utils';
import { normText } from '../../lib/search';
import type { Pharmacy, Drug } from '../Pharmacies';
import PharmacyCover from '../PharmacyCover';

// Shrink a photo in the browser (max 1600 px, JPEG) so uploads stay small.
async function shrinkImage(file: File): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const scale = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * scale); c.height = Math.round(img.naturalHeight * scale);
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
    for (const q of [0.85, 0.72, 0.6]) {
      const blob = await new Promise<Blob | null>(r => c.toBlob(r, 'image/jpeg', q));
      if (blob && (blob.size < 900_000 || q === 0.6)) return blob;
    }
    throw new Error('encode');
  } finally { URL.revokeObjectURL(url); }
}

async function uploadPhoto(file: File): Promise<string> {
  const blob = await shrinkImage(file);
  const token = tokens.get('staff');
  const res = await fetch('/api/admin/upload', { method: 'POST', headers: { 'Content-Type': 'image/jpeg', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: blob });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data?.error || 'upload-failed');
  return data.url;
}

const parseCoords = (v: string): [number, number] | null => {
  const m = v.match(/(-?\d{1,2}(?:\.\d+)?)\s*[,; ]\s*(-?\d{1,3}(?:\.\d+)?)/);
  if (!m) return null;
  const lat = Number(m[1]), lng = Number(m[2]);
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? [lat, lng] : null;
};

// ---------------------------------------------------------------------------
function LocationPicker({ value, onChange, address }: { value: [number, number] | null; onChange: (c: [number, number]) => void; address: string }) {
  const el = useRef<HTMLDivElement>(null);
  const mapRef = useRef<any>(null);
  const markRef = useRef<any>(null);
  const [ready, setReady] = useState(false);
  const [err, setErr] = useState('');
  const [text, setText] = useState(value ? `${value[0].toFixed(6)}, ${value[1].toFixed(6)}` : '');
  const onChangeRef = useRef(onChange); onChangeRef.current = onChange;

  const setPoint = (c: [number, number], move = false) => {
    onChangeRef.current(c);
    setText(`${c[0].toFixed(6)}, ${c[1].toFixed(6)}`);
    const ymaps = window.ymaps, map = mapRef.current;
    if (!ymaps || !map) return;
    if (!markRef.current) {
      markRef.current = new ymaps.Placemark(c, {}, { preset: 'islands#redMedicalIcon', draggable: true });
      markRef.current.events.add('dragend', () => setPoint(markRef.current.geometry.getCoordinates()));
      map.geoObjects.add(markRef.current);
    } else markRef.current.geometry.setCoordinates(c);
    if (move) map.setCenter(c, Math.max(map.getZoom(), 16), { duration: 300 });
  };

  useEffect(() => {
    let cancelled = false;
    loadYmaps('uz').then(ymaps => {
      if (cancelled || !el.current) return;
      mapRef.current = new ymaps.Map(el.current, { center: value || DEFAULT_CENTER, zoom: value ? 16 : 12, controls: ['zoomControl', 'typeSelector'] }, { suppressMapOpenBlock: true });
      mapRef.current.events.add('click', (e: any) => setPoint(e.get('coords')));
      if (value) setPoint(value);
      setReady(true);
    }).catch(() => !cancelled && setErr("Xarita yuklanmadi — internetni tekshiring. Koordinatani qo'lda kiritishingiz mumkin."));
    return () => { cancelled = true; mapRef.current?.destroy(); mapRef.current = null; markRef.current = null; };
  }, []);

  const findAddress = async () => {
    setErr('');
    if (!address.trim()) return setErr('Avval manzilni yozing.');
    try {
      const r = await window.ymaps.geocode(address, { results: 1 });
      const obj = r.geoObjects.get(0);
      if (!obj) return setErr("Manzil topilmadi. Xaritadan o'zingiz belgilang.");
      setPoint(obj.geometry.getCoordinates(), true);
    } catch {
      setErr("Manzil bo'yicha qidirish uchun Yandex kaliti kerak (Sozlamalar bo'limi). Hozircha xaritadan bosib belgilang.");
    }
  };

  const here = () => navigator.geolocation?.getCurrentPosition(
    p => setPoint([p.coords.latitude, p.coords.longitude], true),
    () => setErr("Joylashuvni aniqlab bo'lmadi."), { enableHighAccuracy: true, timeout: 10000 });

  return (
    <div className="space-y-2">
      <div className="relative h-72 rounded-2xl overflow-hidden border border-white/10 bg-black/30">
        <div ref={el} className="absolute inset-0" />
        {!ready && !err && <div className="absolute inset-0 flex items-center justify-center text-zinc-500 text-sm font-bold">Xarita yuklanmoqda...</div>}
      </div>
      <p className="text-[11px] text-zinc-500">Xaritada aptekaning joyiga bosing (belgini sudrab aniqlashtirish mumkin).</p>
      <div className="flex flex-wrap gap-2">
        <input className={cn(inputCls, 'flex-1 min-w-[200px] py-2.5')} placeholder="41.311081, 69.240562" value={text}
          onChange={e => { setText(e.target.value); const c = parseCoords(e.target.value); if (c) setPoint(c, true); }} />
        <Btn type="button" variant="ghost" onClick={findAddress} disabled={!ready}><Search className="w-4 h-4" /> Manzil bo'yicha</Btn>
        <Btn type="button" variant="ghost" onClick={here} disabled={!ready}><LocateFixed className="w-4 h-4" /> Shu yerdaman</Btn>
      </div>
      {err && <p className="text-xs text-amber-300">{err}</p>}
    </div>
  );
}

// ---------------------------------------------------------------------------
function PharmacyForm({ initial, onSaved, onClose }: { initial?: Pharmacy; onSaved: (id: string) => void; onClose: () => void }) {
  const [f, setF] = useState({
    name: initial?.name || '', address: initial?.address || '', phone: initial?.phone || '', hours: initial?.hours || '',
    is24h: initial?.is24h || false, description: initial?.description || '', photoUrl: initial?.photoUrl || '',
  });
  const [gallery, setGallery] = useState<string[]>([]);
  const [loaded, setLoaded] = useState(!initial);
  // The list endpoint leaves out description and gallery — load the full record for editing.
  useEffect(() => {
    if (!initial) return;
    api<Pharmacy>(`/api/pharmacies/${initial.id}`).then(full => {
      setF(v => ({ ...v, description: full.description || '' }));
      setGallery(full.gallery || []);
    }).catch(() => {}).finally(() => setLoaded(true));
  }, [initial?.id]);
  const galleryRef = useRef<HTMLInputElement>(null);
  const addGallery = async (files: FileList | null) => {
    if (!files?.length) return;
    setUploading(true);
    try {
      for (const file of [...files].slice(0, 12 - gallery.length)) {
        if (!file.type.startsWith('image/')) continue;
        const url = await uploadPhoto(file);
        setGallery(g => [...g, url]);
      }
    } catch (e) { alert(e instanceof ApiError ? errText(e) : "Rasmni o'qib bo'lmadi."); }
    finally { setUploading(false); if (galleryRef.current) galleryRef.current.value = ''; }
  };
  const [coords, setCoords] = useState<[number, number] | null>(initial ? [initial.lat, initial.lng] : null);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const pick = async (file?: File) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) return alert('Faqat rasm fayli tanlang.');
    setUploading(true);
    try { const url = await uploadPhoto(file); setF(v => ({ ...v, photoUrl: url })); }
    catch (e) { alert(e instanceof ApiError ? errText(e) : "Rasmni o'qib bo'lmadi. Boshqa rasm tanlang (JPG yoki PNG)."); }
    finally { setUploading(false); if (fileRef.current) fileRef.current.value = ''; }
  };

  const save = async () => {
    if (!f.name.trim()) return alert('Apteka nomini kiriting.');
    if (!coords) return alert('Xaritadan aptekaning joyini belgilang.');
    setBusy(true);
    try {
      const body = { ...f, gallery, lat: coords[0], lng: coords[1] };
      if (initial) { await api(`/api/admin/pharmacies/${initial.id}`, { method: 'PUT', body }); onSaved(initial.id); }
      else { const r = await api<{ id: string }>('/api/admin/pharmacies', { body }); onSaved(r.id); }
    } catch (e) { alert(errText(e)); } finally { setBusy(false); }
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Field label="Apteka nomi *"><input className={inputCls} value={f.name} onChange={e => setF({ ...f, name: e.target.value })} placeholder="Masalan: Dori-Darmon №12" /></Field>
        <Field label="Telefon"><input className={inputCls} value={f.phone} onChange={e => setF({ ...f, phone: e.target.value })} placeholder="+998 71 123 45 67" /></Field>
        <Field label="Manzil"><input className={inputCls} value={f.address} onChange={e => setF({ ...f, address: e.target.value })} placeholder="Toshkent, Chilonzor tumani, ..." /></Field>
        <Field label="Ish vaqti">
          <div className="flex gap-2 items-center">
            <input className={cn(inputCls, 'flex-1')} value={f.hours} disabled={f.is24h} onChange={e => setF({ ...f, hours: e.target.value })} placeholder="08:00–22:00" />
            <label className="shrink-0 flex items-center gap-2 text-sm font-bold text-zinc-300 cursor-pointer select-none">
              <input type="checkbox" className="w-4 h-4 accent-cyan-500" checked={f.is24h} onChange={e => setF({ ...f, is24h: e.target.checked })} /> 24/7
            </label>
          </div>
        </Field>
      </div>
      <Field label="Qo'shimcha ma'lumot" hint="Masalan: mo'ljal, to'lov turlari, yetkazib berish">
        <textarea className={inputCls} rows={2} value={f.description} onChange={e => setF({ ...f, description: e.target.value })} />
      </Field>

      <Field label="Rasm">
        <div className="flex items-center gap-3">
          <div className="w-28 h-20 rounded-xl overflow-hidden bg-black/40 border border-white/10 flex items-center justify-center shrink-0">
            {f.photoUrl ? <img src={f.photoUrl} alt="" className="w-full h-full object-cover" /> : <Store className="w-7 h-7 text-zinc-600" />}
          </div>
          <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={e => pick(e.target.files?.[0])} />
          <Btn type="button" variant="ghost" disabled={uploading} onClick={() => fileRef.current?.click()}><Upload className="w-4 h-4" /> {uploading ? 'Yuklanmoqda...' : f.photoUrl ? 'Almashtirish' : 'Rasm tanlash'}</Btn>
          {f.photoUrl && <Btn type="button" variant="danger" onClick={() => setF({ ...f, photoUrl: '' })} aria-label="Rasmni olib tashlash"><X className="w-4 h-4" /></Btn>}
        </div>
      </Field>

      <Field label="Qo'shimcha rasmlar" hint="Ichki ko'rinish, peshtaxta, kirish joyi — bemor apteka sahifasida varaqlab ko'radi (12 tagacha)">
        <div className="flex flex-wrap gap-2">
          {gallery.map(u => (
            <div key={u} className="relative w-24 h-20 rounded-xl overflow-hidden border border-white/10">
              <img src={u} alt="" className="w-full h-full object-cover" />
              <button type="button" onClick={() => setGallery(g => g.filter(x => x !== u))} aria-label="Olib tashlash"
                className="absolute top-1 right-1 w-6 h-6 rounded-full bg-black/70 text-white flex items-center justify-center"><X className="w-3.5 h-3.5" /></button>
            </div>
          ))}
          {gallery.length < 12 && (
            <button type="button" disabled={uploading} onClick={() => galleryRef.current?.click()}
              className="w-24 h-20 rounded-xl border border-dashed border-white/20 text-zinc-400 hover:text-white hover:border-cyan-500/50 flex flex-col items-center justify-center gap-1 text-[11px] font-bold disabled:opacity-50">
              <Upload className="w-4 h-4" /> Qo'shish
            </button>
          )}
          <input ref={galleryRef} type="file" accept="image/*" multiple className="hidden" onChange={e => addGallery(e.target.files)} />
        </div>
      </Field>

      <Field label="Xaritadagi joyi *"><LocationPicker value={coords} onChange={setCoords} address={f.address} /></Field>

      <div className="flex gap-3 pt-2">
        <Btn variant="ghost" className="flex-1" onClick={onClose}>Bekor qilish</Btn>
        <Btn className="flex-1" disabled={busy || uploading || !loaded} onClick={save}>{busy ? 'Saqlanmoqda...' : initial ? 'Saqlash' : "Qo'shish va dorilarga o'tish"}</Btn>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
function DrugRow({ d, pharmacyId, onChanged, onDeleted }: { key?: string; d: Drug; pharmacyId: string; onChanged: (d: Drug) => void; onDeleted: () => void }) {
  const [edit, setEdit] = useState(false);
  const [v, setV] = useState({ name: d.name, form: d.form, price: d.price === null ? '' : String(d.price) });
  const put = async (patch: Partial<{ name: string; form: string; price: string | number | null; inStock: boolean }>) => {
    try {
      const r = await api<{ drug: Drug }>(`/api/admin/pharmacies/${pharmacyId}/drugs/${d.id}`, { method: 'PUT', body: { name: d.name, form: d.form, price: d.price, inStock: d.inStock, ...patch } });
      onChanged(r.drug); setEdit(false);
    } catch (e) { alert(errText(e)); }
  };
  if (edit) return (
    <div className="grid grid-cols-12 gap-2 p-2 rounded-xl bg-cyan-500/5 border border-cyan-500/20">
      <input className={cn(inputCls, 'col-span-12 sm:col-span-4 py-2')} value={v.name} onChange={e => setV({ ...v, name: e.target.value })} autoFocus />
      <input className={cn(inputCls, 'col-span-7 sm:col-span-4 py-2')} value={v.form} onChange={e => setV({ ...v, form: e.target.value })} placeholder="Shakli / dozasi" />
      <input className={cn(inputCls, 'col-span-5 sm:col-span-2 py-2')} value={v.price} inputMode="numeric" onChange={e => setV({ ...v, price: e.target.value })} placeholder="Narx" />
      <div className="col-span-12 sm:col-span-2 flex gap-1.5">
        <Btn className="flex-1 px-2" onClick={() => put({ name: v.name, form: v.form, price: v.price })} aria-label="Saqlash"><Check className="w-4 h-4" /></Btn>
        <Btn variant="ghost" className="px-2" onClick={() => setEdit(false)} aria-label="Bekor"><X className="w-4 h-4" /></Btn>
      </div>
    </div>
  );
  return (
    <div className="flex items-center gap-3 p-3 rounded-xl bg-white/5">
      <div className="min-w-0 flex-1">
        <p className="font-bold text-white text-sm break-words">{d.name}</p>
        {d.form && <p className="text-[11px] text-zinc-500 break-words">{d.form}</p>}
      </div>
      <span className="text-sm font-black text-white whitespace-nowrap">{d.price === null ? '—' : `${fmtSum(d.price)} so'm`}</span>
      <button onClick={() => put({ inStock: !d.inStock })} title="Bosib o'zgartiring"
        className={cn('px-2.5 py-1 rounded-full text-[11px] font-black border shrink-0', d.inStock ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' : 'bg-zinc-500/15 text-zinc-400 border-zinc-500/30')}>
        {d.inStock ? 'Bor' : 'Tugagan'}
      </button>
      <button onClick={() => setEdit(true)} className="p-2 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10" aria-label="Tahrirlash"><Pencil className="w-4 h-4" /></button>
      <button onClick={async () => { if (!confirm(`«${d.name}» o'chirilsinmi?`)) return; try { await api(`/api/admin/pharmacies/${pharmacyId}/drugs/${d.id}`, { method: 'DELETE' }); onDeleted(); } catch (e) { alert(errText(e)); } }}
        className="p-2 rounded-lg text-red-400 hover:bg-red-500/10" aria-label="O'chirish"><Trash2 className="w-4 h-4" /></button>
    </div>
  );
}

function DrugsEditor({ pharmacyId }: { pharmacyId: string }) {
  const [drugs, setDrugs] = useState<Drug[] | null>(null);
  const [nd, setNd] = useState({ name: '', form: '', price: '' });
  const [bulk, setBulk] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const load = () => api<any>(`/api/pharmacies/${pharmacyId}`).then(r => setDrugs(r.drugs)).catch(() => setDrugs([]));
  useEffect(() => { load(); }, [pharmacyId]);

  const add = async () => {
    try {
      const r = await api<{ drug: Drug }>(`/api/admin/pharmacies/${pharmacyId}/drugs`, { body: { ...nd, inStock: true } });
      setDrugs(d => [...(d || []), r.drug].sort((a, b) => a.name.localeCompare(b.name)));
      setNd({ name: '', form: '', price: '' });
    } catch (e) { alert(errText(e)); }
  };
  const importBulk = async () => {
    try {
      const r = await api<{ added: number; skipped: string[] }>(`/api/admin/pharmacies/${pharmacyId}/drugs/bulk`, { body: { text: bulk } });
      alert(`${r.added} ta dori qo'shildi.${r.skipped.length ? `\nO'tkazib yuborildi (${r.skipped.length}):\n${r.skipped.slice(0, 10).join('\n')}` : ''}`);
      setBulk(null); load();
    } catch (e) { alert(errText(e)); }
  };

  const shown = useMemo(() => {
    const s = normText(q);
    return (drugs || []).filter(d => !s || normText(d.name).includes(s) || normText(d.form).includes(s));
  }, [drugs, q]);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h4 className="font-black text-white flex items-center gap-2"><Pill className="w-5 h-5 text-cyan-400" /> Dorilar {drugs && <span className="text-zinc-500 text-sm">({drugs.length})</span>}</h4>
        <Btn variant="ghost" onClick={() => setBulk(bulk === null ? '' : null)}><ClipboardPaste className="w-4 h-4" /> Excel'dan qo'yish</Btn>
      </div>

      {bulk !== null && (
        <div className="space-y-2 p-3 rounded-2xl bg-white/5 border border-white/10">
          <p className="text-xs text-zinc-400">Excel'da 3 ustunni belgilab nusxalang va shu yerga qo'ying: <b>Nomi · Shakli/dozasi · Narxi</b>. Har bir qator — bitta dori. Ustunlar orasida «;» ham bo'lishi mumkin.</p>
          <textarea className={cn(inputCls, 'font-mono text-xs')} rows={7} value={bulk} onChange={e => setBulk(e.target.value)}
            placeholder={'Paratsetamol\t500 mg, 10 tabletka\t3500\nAmoksiklav; 625 mg, 14 tabletka; 68000'} />
          <Btn className="w-full" disabled={!bulk.trim()} onClick={importBulk}>Qo'shish</Btn>
        </div>
      )}

      <div className="grid grid-cols-12 gap-2">
        <input className={cn(inputCls, 'col-span-12 sm:col-span-5 py-2.5')} placeholder="Dori nomi *" value={nd.name} onChange={e => setNd({ ...nd, name: e.target.value })} onKeyDown={e => e.key === 'Enter' && nd.name.trim() && add()} />
        <input className={cn(inputCls, 'col-span-7 sm:col-span-4 py-2.5')} placeholder="Shakli / dozasi" value={nd.form} onChange={e => setNd({ ...nd, form: e.target.value })} onKeyDown={e => e.key === 'Enter' && nd.name.trim() && add()} />
        <input className={cn(inputCls, 'col-span-5 sm:col-span-2 py-2.5')} placeholder="Narx" inputMode="numeric" value={nd.price} onChange={e => setNd({ ...nd, price: e.target.value })} onKeyDown={e => e.key === 'Enter' && nd.name.trim() && add()} />
        <Btn className="col-span-12 sm:col-span-1 px-2" disabled={!nd.name.trim()} onClick={add} aria-label="Qo'shish"><PlusCircle className="w-4 h-4" /></Btn>
      </div>

      {drugs && drugs.length > 8 && (
        <div className="relative">
          <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-zinc-500" />
          <input className={cn(inputCls, 'pl-10 py-2.5')} placeholder="Ro'yxatdan qidirish..." value={q} onChange={e => setQ(e.target.value)} />
        </div>
      )}

      {drugs === null ? <Empty>Yuklanmoqda...</Empty> : drugs.length === 0 ? <Empty>Hali dori qo'shilmagan</Empty> : (
        <div className="space-y-1.5 max-h-[420px] overflow-y-auto pr-1" data-lenis-prevent>
          {shown.map(d => (
            <DrugRow key={d.id} d={d} pharmacyId={pharmacyId}
              onChanged={nd2 => setDrugs(list => (list || []).map(x => x.id === nd2.id ? nd2 : x))}
              onDeleted={() => setDrugs(list => (list || []).filter(x => x.id !== d.id))} />
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
export default function PharmaciesManager() {
  const [list, setList] = useState<Pharmacy[] | null>(null);
  const [editing, setEditing] = useState<{ item?: Pharmacy } | null>(null);
  const [drugsFor, setDrugsFor] = useState<Pharmacy | null>(null);
  const [q, setQ] = useState('');
  const [limit, setLimit] = useState(30);
  const load = () => api<Pharmacy[]>('/api/pharmacies?full=1').then(setList).catch(() => setList([]));
  useEffect(() => { load(); }, []);

  const [filter, setFilter] = useState<'all' | 'drugs' | 'nodrugs' | 'photo' | 'own'>('all');
  const FILTERS: [typeof filter, string, (p: Pharmacy) => boolean][] = [
    ['all', 'Hammasi', () => true],
    ['drugs', 'Dorilari bor', p => !!p.drugCount],
    ['nodrugs', 'Dorisi kiritilmagan', p => !p.drugCount],
    ['photo', 'Rasmli', p => !!p.photoUrl],
    ['own', "Qo'lda qo'shilgan", p => !p.source || p.source === 'demo'],
  ];
  const shown = (list || [])
    .filter(FILTERS.find(f => f[0] === filter)![2])
    .filter(p => !q.trim() || normText(`${p.name} ${p.address}`).includes(normText(q)))
    // the ones patients can actually look into first: with medicines, then with a photo
    .sort((a, b) => Number(!!b.drugCount) - Number(!!a.drugCount) || Number(!!b.photoUrl) - Number(!!a.photoUrl) || a.name.localeCompare(b.name));

  const remove = async (p: Pharmacy) => {
    if (!confirm(`«${p.name}» aptekasi va uning barcha dorilari o'chirilsinmi?`)) return;
    try { await api(`/api/admin/pharmacies/${p.id}`, { method: 'DELETE' }); load(); } catch (e) { alert(errText(e)); }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row gap-3 sm:items-center justify-between">
        <p className="text-sm text-zinc-400">Bemorlar bu aptekalarni ilovadagi xaritada ko'radi. Apteka ustiga bosilganda rasmi, manzili va dorilar ro'yxati chiqadi.</p>
        <Btn className="shrink-0" onClick={() => setEditing({})}><PlusCircle className="w-4 h-4" /> Apteka qo'shish</Btn>
      </div>
      {list && list.length > 6 && (<div className="flex items-center gap-3 flex-wrap">
        <div className="relative max-w-sm">
          <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-zinc-500" />
          <input className={cn(inputCls, 'pl-10 py-2.5')} placeholder="Aptekani qidirish..." value={q} onChange={e => { setQ(e.target.value); setLimit(30); }} />
        </div>
        <span className="text-sm text-zinc-500">Jami: {list.length} ta{q.trim() || filter !== 'all' ? `, ko'rsatilmoqda: ${shown.length}` : ''}</span>
      </div>)}
      {list && list.length > 6 && (
        <div className="flex gap-2 overflow-x-auto pb-1 -mt-2">
          {FILTERS.map(([id, label, fn]) => (
            <button key={id} onClick={() => { setFilter(id); setLimit(30); }}
              className={cn('shrink-0 px-3.5 py-1.5 rounded-full text-xs font-bold border transition-colors',
                filter === id ? 'bg-cyan-400/15 text-cyan-300 border-cyan-400/30' : 'bg-white/5 text-zinc-400 border-white/10 hover:text-zinc-200')}>
              {label} <span className="opacity-60">{list.filter(fn).length}</span>
            </button>
          ))}
        </div>
      )}

      {list === null ? <Empty>Yuklanmoqda...</Empty> : list.length === 0 ? (
        <Card className="text-center py-12 space-y-3">
          <MapPin className="w-12 h-12 text-zinc-600 mx-auto" />
          <p className="font-bold text-zinc-300">Hali apteka qo'shilmagan</p>
          <p className="text-sm text-zinc-500">«Apteka qo'shish» tugmasini bosing: nomi, rasmi va xaritadagi joyini kiriting, keyin dorilar ro'yxatini qo'shing.</p>
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 2xl:grid-cols-3 gap-4">
          {shown.slice(0, limit).map(p => (
            <Card key={p.id} className="p-0 md:p-0 overflow-hidden flex flex-col">
              <PharmacyCover name={p.name} photo={p.photoUrl} className="h-36" />
              <div className="p-5 flex-1 flex flex-col gap-2">
                <div className="flex items-start justify-between gap-2">
                  <h3 className="font-black text-white leading-tight">{p.name}</h3>
                  {p.is24h && <span className="shrink-0 px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 text-[10px] font-black">24/7</span>}
                </div>
                {p.address && <p className="text-xs text-zinc-400 flex gap-1.5"><MapPin className="w-3.5 h-3.5 shrink-0 mt-0.5" />{p.address}</p>}
                <p className="text-xs text-zinc-500">{p.drugCount || 0} ta dori ({p.inStockCount || 0} tasi bor) · yangilangan {fmtDate(p.updatedAt)}{p.source ? ` · manba: ${p.source === 'osm' ? 'OpenStreetMap' : p.source}` : ''}</p>
                <div className="mt-auto pt-3 flex gap-2">
                  <Btn className="flex-1" onClick={() => setDrugsFor(p)}><Pill className="w-4 h-4" /> Dorilar</Btn>
                  <Btn variant="ghost" onClick={() => setEditing({ item: p })} aria-label="Tahrirlash"><Pencil className="w-4 h-4" /></Btn>
                  <Btn variant="danger" onClick={() => remove(p)} aria-label="O'chirish"><Trash2 className="w-4 h-4" /></Btn>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}

      {shown.length > limit && <Btn variant="ghost" className="w-full" onClick={() => setLimit(l => l + 60)}>Yana ko'rsatish ({shown.length - limit})</Btn>}

      {editing && (
        <Modal wide title={editing.item ? 'Aptekani tahrirlash' : 'Yangi apteka'} onClose={() => setEditing(null)}>
          <PharmacyForm initial={editing.item} onClose={() => setEditing(null)}
            onSaved={async (id) => {
              const isNew = !editing.item;
              setEditing(null);
              const fresh = await api<Pharmacy[]>('/api/pharmacies?full=1').catch(() => null);
              if (fresh) setList(fresh);
              if (isNew) { const p = fresh?.find(x => x.id === id); if (p) setDrugsFor(p); }
            }} />
        </Modal>
      )}
      {drugsFor && (
        <Modal wide title={drugsFor.name} onClose={() => { setDrugsFor(null); load(); }}>
          <DrugsEditor pharmacyId={drugsFor.id} />
        </Modal>
      )}
    </div>
  );
}
