/**
 * Patient view: pharmacies on a Yandex map.
 *  - tap a marker → a small card with the photo and main details appears on the map;
 *  - tap the card ("Aptekaga kirish") → the pharmacy's own page opens: photo gallery,
 *    address, phone, hours and the medicines it stocks (with prices).
 * The search box finds which pharmacies have a given medicine.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { MapPin, Search, Navigation, Phone, Clock, Pill, X, LocateFixed, ChevronRight, ChevronLeft, Store, AlertTriangle, ArrowLeft, Info } from 'lucide-react';
import { api } from '../lib/api';
import { cn, longDate } from '../lib/utils';
import { normText } from '../lib/search';
import PharmacyCover from './PharmacyCover';
import { loadYmaps, DEFAULT_CENTER, distanceKm, routeUrl, fmtSum } from '../lib/ymaps';

export type Pharmacy = {
  id: string; name: string; address: string; phone: string; hours: string; is24h: boolean;
  description?: string; lat: number; lng: number; photoUrl: string; gallery?: string[];
  source?: string; sourceUrl?: string;
  drugCount?: number; inStockCount?: number; updatedAt: number;
};
export type Drug = { id: string; name: string; form: string; price: number | null; inStock: boolean; updatedAt: number; source?: string; sourceUrl?: string; imageUrl?: string };

// Where a list came from, when it is a chain's own website rather than staff input.
const CHAIN_SOURCES: Record<string, { chain: string; site: string }> = { gopharm: { chain: 'Grand Pharm', site: 'gopharm.uz' } };
const chainOf = (drugs: Drug[]) => drugs.map(d => d.source && CHAIN_SOURCES[d.source]).find(Boolean) || null;

type T = (k: any) => string;
type Props = { language: string; t: T; myMeds?: string[]; searchRequest?: { text: string; at: number } | null };

const telHref = (phone: string) => `tel:${phone.split(/[;,]/)[0].replace(/[^\d+]/g, '')}`;
const PAGE = 24;

export default function Pharmacies({ language, t, myMeds = [], searchRequest }: Props) {
  const [list, setList] = useState<Pharmacy[] | null>(null);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<Record<string, Drug[]> | null>(null);
  const [me, setMe] = useState<[number, number] | null>(null);
  const [locating, setLocating] = useState(false);
  const [mapError, setMapError] = useState(false);
  const [mapReady, setMapReady] = useState(false);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [pageId, setPageId] = useState<string | null>(null);
  const [shown, setShown] = useState(PAGE);

  const mapEl = useRef<HTMLDivElement>(null);
  const mapRef = useRef<any>(null);
  const omRef = useRef<any>(null);
  const meMarkRef = useRef<any>(null);

  useEffect(() => { api<Pharmacy[]>('/api/pharmacies').then(setList).catch(() => setList([])); }, []);
  // Opened from "Qayerdan olaman?": start with that medicine in the search box.
  useEffect(() => { if (searchRequest?.text) setQuery(searchRequest.text); }, [searchRequest?.at]);

  // Medicine search across all pharmacies (debounced).
  useEffect(() => {
    const q = query.trim();
    setShown(PAGE);
    if (q.length < 2) { setHits(null); return; }
    const id = setTimeout(() => {
      api<{ pharmacyId: string; drugs: Drug[] }[]>(`/api/pharmacies/search?q=${encodeURIComponent(q)}`)
        .then(r => setHits(Object.fromEntries(r.map(x => [x.pharmacyId, x.drugs]))))
        .catch(() => setHits({}));
    }, 300);
    return () => clearTimeout(id);
  }, [query]);

  const searching = query.trim().length >= 2;
  const visible = useMemo(() => {
    if (!list) return [];
    const q = normText(query);
    let out = list;
    if (q.length >= 2) out = list.filter(p => (hits && hits[p.id]) || normText(p.name).includes(q) || normText(p.address).includes(q));
    // Pharmacies that list their medicines come first, then those with a photo.
    const rank = (p: Pharmacy) => (searching && hits?.[p.id] ? 0 : 4) + (p.drugCount ? 0 : 2) + (p.photoUrl ? 0 : 1);
    return [...out].sort((a, b) => me
      ? distanceKm(me, [a.lat, a.lng]) - distanceKm(me, [b.lat, b.lng])
      : rank(a) - rank(b) || a.name.localeCompare(b.name));
  }, [list, query, hits, me, searching]);
  const byId = useMemo(() => new Map((list || []).map(p => [p.id, p])), [list]);

  // Create the map once.
  useEffect(() => {
    let cancelled = false;
    loadYmaps(language).then(ymaps => {
      if (cancelled || !mapEl.current || mapRef.current) return;
      const map = new ymaps.Map(mapEl.current, { center: DEFAULT_CENTER, zoom: 12, controls: ['zoomControl', 'fullscreenControl'] }, { suppressMapOpenBlock: true });
      // ObjectManager copes with a thousand+ markers (grouped into clusters when zoomed out).
      const om = new ymaps.ObjectManager({ clusterize: true, gridSize: 64 });
      om.clusters.options.set('preset', 'islands#invertedBlueClusterIcons');
      om.objects.events.add('click', (e: any) => setPreviewId(String(e.get('objectId'))));
      map.events.add('click', () => setPreviewId(null));
      map.geoObjects.add(om);
      mapRef.current = map; omRef.current = om;
      setMapReady(true);
    }).catch(() => !cancelled && setMapError(true));
    return () => { cancelled = true; mapRef.current?.destroy(); mapRef.current = null; omRef.current = null; };
  }, []);

  // Redraw markers whenever the visible set changes.
  useEffect(() => {
    const map = mapRef.current, om = omRef.current;
    if (!mapReady || !map || !om) return;
    om.removeAll();
    om.add({
      type: 'FeatureCollection',
      features: visible.map(p => ({
        type: 'Feature', id: p.id,
        geometry: { type: 'Point', coordinates: [p.lat, p.lng] },
        properties: { hintContent: p.name },
        options: { preset: searching && hits?.[p.id] ? 'islands#greenMedicalIcon' : p.drugCount ? 'islands#blueMedicalIcon' : 'islands#lightBlueMedicalIcon' },
      })),
    });
    if (searching && visible.length > 1) {
      const b = om.getBounds();
      if (b) map.setBounds(b, { checkZoomRange: true, zoomMargin: 40 }).then(() => { if (map.getZoom() > 16) map.setZoom(16); });
    } else if (visible.length === 1) {
      map.setCenter([visible[0].lat, visible[0].lng], 15);
    }
  }, [visible, mapReady]);

  // "You are here" marker.
  useEffect(() => {
    const ymaps = window.ymaps, map = mapRef.current;
    if (!mapReady || !ymaps || !map || !me) return;
    if (meMarkRef.current) map.geoObjects.remove(meMarkRef.current);
    meMarkRef.current = new ymaps.Placemark(me, { hintContent: t('myLocation') }, { preset: 'islands#redCircleDotIcon' });
    map.geoObjects.add(meMarkRef.current);
  }, [me, mapReady]);

  const locate = () => {
    if (!navigator.geolocation) return alert(t('locationDenied'));
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      pos => { setLocating(false); const c: [number, number] = [pos.coords.latitude, pos.coords.longitude]; setMe(c); setShown(PAGE); mapRef.current?.setCenter(c, 15); },
      () => { setLocating(false); alert(t('locationDenied')); },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 });
  };

  const showOnMap = (p: Pharmacy) => {
    setPreviewId(p.id);
    mapRef.current?.setCenter([p.lat, p.lng], 16, { duration: 300 });
    mapEl.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  // The pharmacy page sits on top of everything; the phone's "back" button closes it.
  const openPage = (id: string) => {
    setPageId(id);
    try { history.pushState({ ...(history.state || {}), bigusPharmacy: id }, ''); } catch { /* ignore */ }
  };
  const closePage = () => {
    if (history.state?.bigusPharmacy) history.back(); else setPageId(null);
  };
  useEffect(() => {
    const onPop = () => { if (!history.state?.bigusPharmacy) setPageId(null); };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const preview = previewId ? byId.get(previewId) : undefined;
  const foundCount = hits ? Object.keys(hits).length : 0;
  const km = (p: Pharmacy) => me ? t('kmAway').replace('{n}', distanceKm(me, [p.lat, p.lng]).toFixed(1)) : '';

  return (
    <section className="glass-panel rounded-[32px] md:rounded-[40px] p-4 md:p-8 xl:p-10">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-5 md:mb-7 px-1">
        <div>
          <h2 className="text-[22px] md:text-[28px] font-black tracking-tight text-zinc-900 dark:text-white uppercase">{t('pharmacies')}</h2>
          <p className="text-zinc-500 dark:text-blue-100/70 text-[13px] md:text-[15px] mt-1 font-medium">{t('pharmaciesSubtitle')}</p>
        </div>
        <div className="flex gap-2 w-full md:w-auto">
          <div className="relative flex-1 md:w-80">
            <Search className="w-4 h-4 absolute left-4 top-1/2 -translate-y-1/2 text-zinc-400" />
            <input value={query} onChange={e => setQuery(e.target.value)} placeholder={t('searchDrugOrPharmacy')}
              className="w-full bg-white/70 dark:bg-white/5 border border-black/5 dark:border-white/10 focus:border-cyan-500/60 rounded-full py-3 pl-11 pr-10 text-[15px] font-medium outline-none text-zinc-900 dark:text-white placeholder-zinc-400" />
            {query && <button onClick={() => setQuery('')} aria-label={t('close')} className="absolute right-3 top-1/2 -translate-y-1/2 p-1 rounded-full text-zinc-400 hover:text-zinc-700 dark:hover:text-white"><X className="w-4 h-4" /></button>}
          </div>
          <button onClick={locate} disabled={locating} className="shrink-0 px-4 rounded-full bg-cyan-500/10 hover:bg-cyan-500/20 text-cyan-700 dark:text-cyan-300 font-bold text-sm flex items-center gap-2 border border-cyan-500/20 disabled:opacity-60">
            <LocateFixed className={cn('w-4 h-4', locating && 'animate-pulse')} /><span className="hidden sm:inline">{t('myLocation')}</span>
          </button>
        </div>
      </div>

      <p className={cn('px-1 mb-3 text-sm font-bold', searching && foundCount ? 'text-emerald-600 dark:text-emerald-400' : 'text-zinc-500')}>
        {searching && hits ? (foundCount ? t('foundInPharmacies').replace('{n}', String(foundCount)) : visible.length ? t('pharmaciesTotal').replace('{n}', String(visible.length)) : t('nothingFound'))
          : list && list.length ? t('pharmaciesTotal').replace('{n}', String(list.length)) : ''}
      </p>

      <div className="space-y-4 md:space-y-6">
        {/* ---------------- map + preview card ---------------- */}
        <div className="relative rounded-[24px] md:rounded-[32px] overflow-hidden border border-black/5 dark:border-white/10 bg-zinc-100 dark:bg-black/30 h-[440px] sm:h-[480px] lg:h-[540px] overscroll-contain" data-lenis-prevent onWheel={e => e.stopPropagation()}>
          <div ref={mapEl} className="absolute inset-0" />
          {!mapReady && !mapError && <div className="absolute inset-0 flex items-center justify-center"><div className="w-9 h-9 border-4 border-cyan-500/20 border-t-cyan-500 rounded-full animate-spin" /></div>}
          {mapError && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-center p-6 text-zinc-500">
              <AlertTriangle className="w-9 h-9 text-amber-500" />
              <p className="font-bold max-w-xs">{t('mapLoadError')}</p>
            </div>
          )}
          <AnimatePresence>
            {preview && (
              <motion.div key={preview.id}
                initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 24 }} transition={{ type: 'spring', bounce: 0.2, duration: 0.4 }}
                className="absolute z-10 left-3 right-3 bottom-3 sm:left-auto sm:right-4 sm:bottom-4 sm:w-[360px]">
                <div role="button" tabIndex={0} onClick={() => openPage(preview.id)} onKeyDown={e => e.key === 'Enter' && openPage(preview.id)}
                  className="group cursor-pointer rounded-[24px] overflow-hidden bg-white dark:bg-[#151A23] shadow-[0_16px_48px_rgba(0,0,0,0.35)] border border-black/5 dark:border-white/10">
                  <div className="relative h-20 sm:h-28">
                    <PharmacyCover name={preview.name} photo={preview.photoUrl} className="w-full h-full" />
                    <div className="absolute inset-0 bg-gradient-to-t from-black/50 via-transparent to-transparent" />
                    <button onClick={e => { e.stopPropagation(); setPreviewId(null); }} aria-label={t('close')}
                      className="absolute top-2.5 right-2.5 w-8 h-8 rounded-full bg-black/45 hover:bg-black/65 text-white flex items-center justify-center backdrop-blur"><X className="w-4 h-4" /></button>
                    <div className="absolute left-3 bottom-2.5 flex gap-1.5">
                      {preview.is24h && <span className="px-2 py-0.5 rounded-full bg-emerald-500 text-white text-[10px] font-black uppercase">{t('open24h')}</span>}
                      {me && <span className="px-2 py-0.5 rounded-full bg-black/55 text-white text-[10px] font-black">{km(preview)}</span>}
                    </div>
                  </div>
                  <div className="p-3.5 sm:p-4">
                    <p className="font-extrabold text-[16px] sm:text-[17px] text-zinc-900 dark:text-white leading-tight line-clamp-1">{preview.name}</p>
                    {preview.address && <p className="text-[12px] sm:text-[13px] text-zinc-500 dark:text-zinc-400 mt-1 flex gap-1.5"><MapPin className="w-3.5 h-3.5 mt-0.5 shrink-0 text-cyan-500" /><span className="truncate">{preview.address}</span></p>}
                    {!preview.is24h && preview.hours && <p className="text-[12px] sm:text-[13px] text-zinc-500 dark:text-zinc-400 mt-0.5 flex gap-1.5"><Clock className="w-3.5 h-3.5 mt-0.5 shrink-0 text-cyan-500" /><span className="truncate">{preview.hours}</span></p>}
                    <PreviewDrugs id={preview.id} t={t} myMeds={myMeds} query={searching ? query.trim() : ''} />
                    <div className="mt-3 flex items-center justify-between gap-2">
                      <span className="text-[12px] font-bold text-zinc-500">{preview.drugCount ? t('medicinesCount').replace('{n}', String(preview.drugCount)) : ''}</span>
                      <span className="px-4 py-2 rounded-full bg-gradient-to-r from-blue-600 to-cyan-500 text-white text-[13px] font-bold flex items-center gap-1.5 shadow-lg shadow-cyan-500/25 group-hover:gap-2.5 transition-all">
                        {t('enterPharmacy')} <ChevronRight className="w-4 h-4" />
                      </span>
                    </div>
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* ---------------- list ---------------- */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 md:gap-3">
          {list === null ? (
            [0, 1].map(i => <div key={i} className="h-24 rounded-3xl bg-black/5 dark:bg-white/5 animate-pulse" />)
          ) : list.length === 0 ? (
            <div className="md:col-span-2 flex flex-col items-center justify-center py-16 text-center gap-3">
              <Store className="w-14 h-14 text-zinc-300 dark:text-zinc-600" />
              <p className="text-zinc-500 font-bold">{t('noPharmacies')}</p>
            </div>
          ) : visible.length === 0 ? (
            <p className="md:col-span-2 text-center text-zinc-500 font-bold py-12">{t('nothingFound')}</p>
          ) : visible.slice(0, shown).map(p => (
            <div key={p.id} className={cn('flex gap-3 p-3 rounded-3xl border transition-all group',
              previewId === p.id ? 'bg-cyan-500/10 border-cyan-500/40' : 'bg-white/60 dark:bg-white/5 border-black/5 dark:border-white/10 hover:border-cyan-500/40')}>
              <button onClick={() => openPage(p.id)} className="w-20 h-20 shrink-0 rounded-2xl overflow-hidden shadow-sm" aria-label={p.name}>
                <PharmacyCover name={p.name} photo={p.photoUrl} size="sm" className="w-full h-full" />
              </button>
              <button onClick={() => openPage(p.id)} className="min-w-0 flex-1 py-0.5 text-left">
                <div className="flex items-start justify-between gap-2">
                  <p className="font-extrabold text-zinc-900 dark:text-white leading-tight line-clamp-2">{p.name}</p>
                  {me && <span className="shrink-0 text-[11px] font-black text-cyan-600 dark:text-cyan-400">{km(p)}</span>}
                </div>
                {p.address && <p className="text-[13px] text-zinc-500 dark:text-zinc-400 mt-1 line-clamp-1 flex items-center gap-1"><MapPin className="w-3.5 h-3.5 shrink-0" />{p.address}</p>}
                <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                  {p.is24h && <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-black uppercase">{t('open24h')}</span>}
                  {!p.is24h && p.hours && <span className="text-[11px] text-zinc-500 font-bold flex items-center gap-1 line-clamp-1"><Clock className="w-3 h-3 shrink-0" />{p.hours}</span>}
                  {!!p.drugCount && !(searching && hits?.[p.id]) && <span className="text-[11px] text-cyan-700 dark:text-cyan-300 font-bold">· {t('medicinesCount').replace('{n}', String(p.drugCount))}</span>}
                </div>
                {searching && hits?.[p.id] && <FoundChips drugs={hits[p.id]} t={t} />}
              </button>
              <button onClick={() => showOnMap(p)} title={t('showOnMap')} aria-label={t('showOnMap')}
                className="self-center shrink-0 w-9 h-9 rounded-full flex items-center justify-center text-zinc-400 hover:text-cyan-600 hover:bg-cyan-500/10"><MapPin className="w-4 h-4" /></button>
            </div>
          ))}
        </div>
        {visible.length > shown && (
          <button onClick={() => setShown(n => n + PAGE * 2)} className="w-full py-3.5 rounded-2xl bg-black/5 dark:bg-white/5 hover:bg-cyan-500/10 text-zinc-700 dark:text-zinc-200 font-bold text-sm">
            {t('showMore')} <span className="text-zinc-400">({visible.length - shown})</span>
          </button>
        )}
      </div>

      <AnimatePresence>
        {pageId && <PharmacyPage key={pageId} id={pageId} me={me} language={language} t={t} initialQuery={searching ? query.trim() : ''} onClose={closePage} myMeds={myMeds} />}
      </AnimatePresence>
    </section>
  );
}

// The medicines of the tapped pharmacy, right on the map card (searched ones first).
const detailCache = new Map<string, Pharmacy & { drugs: Drug[] }>();
function PreviewDrugs({ id, t, myMeds, query }: { id: string; t: T; myMeds: string[]; query: string }) {
  const [p, setP] = useState(() => detailCache.get(id) || null);
  useEffect(() => {
    if (detailCache.has(id)) { setP(detailCache.get(id)!); return; }
    let alive = true;
    api<Pharmacy & { drugs: Drug[] }>(`/api/pharmacies/${id}`).then(d => { detailCache.set(id, d); if (alive) setP(d); }).catch(() => {});
    return () => { alive = false; };
  }, [id]);
  if (!p) return <div className="mt-3 space-y-1.5">{[0, 1].map(i => <div key={i} className="h-8 rounded-xl bg-black/5 dark:bg-white/5 animate-pulse" />)}</div>;

  if (!p.drugs.length) return (
    <div className="mt-3 rounded-xl bg-cyan-500/[0.07] border border-cyan-500/15 p-2.5" onClick={e => e.stopPropagation()}>
      <p className="text-[12px] font-bold text-zinc-600 dark:text-zinc-300">{t('noMedicinesListed')}</p>
      {myMeds.length > 0 && <p className="text-[12px] text-zinc-500 dark:text-zinc-400 mt-0.5">{t('askYourMeds').replace('{meds}', myMeds.slice(0, 3).join(', '))}</p>}
      {p.phone && (
        <a href={telHref(p.phone)} className="mt-2 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 text-[12px] font-bold">
          <Phone className="w-3.5 h-3.5" /> {t('callPharmacy')} · {p.phone.split(/[;,]/)[0].trim()}
        </a>
      )}
    </div>
  );

  const q = normText(query);
  const mine = myMeds.map(normText);
  const score = (d: Drug) => (q && normText(d.name).includes(q) ? 0 : mine.some(m => normText(d.name).includes(m) || m.includes(normText(d.name))) ? 1 : 2) * 2 + (d.inStock ? 0 : 1);
  const list = [...p.drugs].sort((a, b) => score(a) - score(b) || Number(!!b.imageUrl) - Number(!!a.imageUrl) || a.name.localeCompare(b.name));
  return (
    <div className="mt-2.5">
      <div className="-mx-3.5 sm:-mx-4 px-3.5 sm:px-4 flex gap-2 overflow-x-auto snap-x snap-mandatory pb-1 custom-scrollbar" data-lenis-prevent>
        {list.slice(0, 15).map(d => <DrugCard key={d.id} d={d} t={t} mine={score(d) < 4} mini />)}
        {list.length > 15 && (
          <div className="snap-start shrink-0 w-[96px] rounded-2xl border border-dashed border-cyan-500/40 flex flex-col items-center justify-center text-center p-2 text-[11px] font-bold text-cyan-600 dark:text-cyan-400">
            +{list.length - 15}<span className="font-medium">{t('enterPharmacy')}</span>
          </div>
        )}
      </div>
      {chainOf(p.drugs) && <p className="pt-1 text-[10px] text-zinc-500">{t('chainShort').replace('{site}', chainOf(p.drugs)!.site)}</p>}
    </div>
  );
}

// One medicine as a card: package photo, name, form, price, in stock — used on the map card (mini) and the pharmacy page.
function DrugCard({ d, t, mine, mini }: { key?: string; d: Drug; t: T; mine?: boolean; mini?: boolean }) {
  return (
    <div className={cn('snap-start shrink-0 rounded-2xl overflow-hidden border bg-white dark:bg-white/[0.04] flex flex-col',
      mine ? 'border-emerald-400/60' : 'border-black/[0.06] dark:border-white/10', mini ? 'w-[104px]' : 'w-full', !d.inStock && 'opacity-60')}>
      <div className={cn('relative bg-white flex items-center justify-center', mini ? 'h-[72px] p-1.5' : 'aspect-square p-3')}>
        {d.imageUrl
          ? <img src={d.imageUrl} alt="" loading="lazy" className="w-full h-full object-contain" />
          : <div className="w-full h-full rounded-xl bg-gradient-to-br from-cyan-50 to-blue-100 flex items-center justify-center"><Pill className={cn('text-cyan-500/70', mini ? 'w-6 h-6' : 'w-10 h-10')} /></div>}
        {mine && <span className={cn('absolute top-1.5 left-1.5 rounded-md bg-emerald-500 text-white font-black uppercase', mini ? 'px-1 text-[8px]' : 'px-1.5 py-0.5 text-[9px]')}>{t('yourMed')}</span>}
        {!mini && <span className={cn('absolute top-2 right-2 px-1.5 py-0.5 rounded-md text-[9px] font-black uppercase', d.inStock ? 'bg-emerald-500/15 text-emerald-700' : 'bg-zinc-500/15 text-zinc-600')}>{d.inStock ? t('inStock') : t('outOfStock')}</span>}
      </div>
      <div className={cn('flex-1 flex flex-col', mini ? 'p-1.5' : 'p-3')}>
        <p className={cn('font-bold text-zinc-900 dark:text-white leading-snug line-clamp-2', mini ? 'text-[11px] min-h-[2.6em]' : 'text-[13px] min-h-[2.5em]')}>{d.name}</p>
        {!mini && d.form && <p className="text-[11px] text-zinc-500 mt-0.5 line-clamp-1">{d.form}</p>}
        {d.price !== null && (
          <p className={cn('mt-auto pt-1.5 font-black text-zinc-900 dark:text-white whitespace-nowrap', mini ? 'text-[12px]' : 'text-[15px]')}>
            {fmtSum(d.price)} <span className={cn('font-bold text-zinc-500', mini ? 'text-[9px]' : 'text-[11px]')}>{t('sum')}</span>
          </p>
        )}
      </div>
    </div>
  );
}

function FoundChips({ drugs, t }: { drugs: Drug[]; t: T }) {
  return (
    <div className="mt-1.5 flex flex-wrap gap-1">
      {drugs.slice(0, 3).map(d => (
        <span key={d.id} className={cn('px-2 py-0.5 rounded-lg text-[11px] font-bold',
          d.inStock ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' : 'bg-zinc-500/15 text-zinc-500 dark:text-zinc-400 line-through decoration-1')}>
          {d.name}{d.price !== null ? ` · ${fmtSum(d.price)} ${t('sum')}` : ''}
        </span>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The pharmacy's own page.
function PharmacyPage({ id, me, language, t, initialQuery, onClose, myMeds = [] }: { key?: string; id: string; me: [number, number] | null; language: string; t: T; initialQuery: string; onClose: () => void; myMeds?: string[] }) {
  const [p, setP] = useState<(Pharmacy & { drugs: Drug[] }) | null>(null);
  const [failed, setFailed] = useState(false);
  const [q, setQ] = useState(initialQuery);
  const [photo, setPhoto] = useState(0);

  useEffect(() => { api(`/api/pharmacies/${id}`).then(setP).catch(() => setFailed(true)); }, [id]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', onKey); document.body.style.overflow = prev; };
  }, [onClose]);

  const photos = useMemo(() => p ? [p.photoUrl, ...(p.gallery || [])].filter(Boolean) : [], [p]);
  const mineN = useMemo(() => myMeds.map(normText), [myMeds]);
  const isMine = (d: Drug) => mineN.some(m => normText(d.name).includes(m) || m.includes(normText(d.name)));
  const drugs = useMemo(() => {
    if (!p) return [];
    const s = normText(q);
    const list = s ? p.drugs.filter(d => normText(d.name).includes(s) || normText(d.form).includes(s)) : p.drugs;
    return [...list].sort((a, b) => Number(isMine(b)) - Number(isMine(a)) || Number(b.inStock) - Number(a.inStock) || Number(!!b.imageUrl) - Number(!!a.imageUrl) || a.name.localeCompare(b.name));
  }, [p, q, mineN]);
  const inStock = p ? p.drugs.filter(d => d.inStock).length : 0;

  return (
    <motion.div
      initial={{ opacity: 0, y: 30 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 30 }} transition={{ type: 'spring', bounce: 0.12, duration: 0.45 }}
      role="dialog" aria-modal="true"
      className="fixed inset-0 z-[70] overflow-y-auto bg-[#F4F7FB] dark:bg-[#0A0E15] custom-scrollbar" data-lenis-prevent>
      <div className="sticky top-0 z-20 bg-white/85 dark:bg-[#0A0E15]/85 backdrop-blur-xl border-b border-black/5 dark:border-white/10">
        <div className="max-w-4xl mx-auto px-3 sm:px-6 h-14 flex items-center gap-3">
          <button onClick={onClose} className="shrink-0 flex items-center gap-1.5 pl-2 pr-3.5 py-2 rounded-full hover:bg-black/5 dark:hover:bg-white/10 text-zinc-800 dark:text-white font-bold text-sm">
            <ArrowLeft className="w-5 h-5" /> {t('back')}
          </button>
          <p className="font-extrabold text-zinc-900 dark:text-white truncate">{p?.name}</p>
        </div>
      </div>

      {!p ? (
        <div className="h-[60vh] flex items-center justify-center">
          {failed ? <p className="text-zinc-500 font-bold">{t('errorOccurred')}</p> : <div className="w-10 h-10 border-4 border-cyan-500/20 border-t-cyan-500 rounded-full animate-spin" />}
        </div>
      ) : (
        <div className="max-w-4xl mx-auto px-3 sm:px-6 pt-4 pb-16 space-y-5">
          {/* photo gallery */}
          <div className="relative rounded-[28px] overflow-hidden h-56 sm:h-80">
            {photos.length ? (
              <AnimatePresence mode="wait">
                <motion.div key={photos[photo]} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.25 }} className="absolute inset-0">
                  <PharmacyCover name={p.name} photo={photos[photo]} className="w-full h-full" imgClassName="pb-16 sm:pb-20" />
                </motion.div>
              </AnimatePresence>
            ) : (
              <PharmacyCover name={p.name} size="lg" className="absolute inset-0" />
            )}
            <div className="absolute inset-x-0 bottom-0 h-32 bg-gradient-to-t from-black/65 to-transparent pointer-events-none" />
            {photos.length > 1 && (
              <>
                <button onClick={() => setPhoto(i => (i - 1 + photos.length) % photos.length)} aria-label="‹" className="absolute left-3 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-black/40 hover:bg-black/60 text-white flex items-center justify-center backdrop-blur"><ChevronLeft className="w-5 h-5" /></button>
                <button onClick={() => setPhoto(i => (i + 1) % photos.length)} aria-label="›" className="absolute right-3 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-black/40 hover:bg-black/60 text-white flex items-center justify-center backdrop-blur"><ChevronRight className="w-5 h-5" /></button>
                <span className="absolute right-4 top-4 px-2.5 py-1 rounded-full bg-black/50 text-white text-xs font-bold">{photo + 1} / {photos.length}</span>
              </>
            )}
            <div className="absolute left-5 bottom-4 right-5">
              {p.is24h && <span className="inline-block mb-2 px-3 py-1 rounded-full bg-emerald-500 text-white text-[11px] font-black uppercase tracking-wider">{t('open24h')}</span>}
              <h3 className="text-white text-[22px] sm:text-[30px] font-black leading-tight drop-shadow">{p.name}</h3>
            </div>
          </div>
          {photos.length > 1 && (
            <div className="flex gap-2 overflow-x-auto pb-1 -mt-1">
              {photos.map((u, i) => (
                <button key={u} onClick={() => setPhoto(i)} className={cn('w-20 h-14 shrink-0 rounded-xl overflow-hidden border-2 transition-all', i === photo ? 'border-cyan-500' : 'border-transparent opacity-70 hover:opacity-100')}>
                  <PharmacyCover name={p.name} photo={u} size="sm" className="w-full h-full" />
                </button>
              ))}
            </div>
          )}

          <div className="space-y-5">
            {/* details */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-start">
              <div className="rounded-[24px] bg-white dark:bg-white/5 border border-black/5 dark:border-white/10 p-5 space-y-3 text-[14px] font-medium text-zinc-700 dark:text-zinc-200">
                {p.address && <p className="flex gap-2.5"><MapPin className="w-4 h-4 mt-0.5 shrink-0 text-cyan-500" /><span>{p.address}{me && <span className="block text-cyan-600 dark:text-cyan-400 font-bold text-[13px]">{t('kmAway').replace('{n}', distanceKm(me, [p.lat, p.lng]).toFixed(1))}</span>}</span></p>}
                {(p.hours || p.is24h) && <p className="flex gap-2.5"><Clock className="w-4 h-4 mt-0.5 shrink-0 text-cyan-500" />{p.is24h ? t('open24h') : p.hours}</p>}
                {p.phone && <div className="flex gap-2.5"><Phone className="w-4 h-4 mt-0.5 shrink-0 text-cyan-500" /><span className="break-words">{p.phone.split(/[;,]/).map(x => x.trim()).filter(Boolean).map((x, i) => <a key={i} href={telHref(x)} className="block hover:underline">{x}</a>)}</span></div>}
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <a href={routeUrl(p.lat, p.lng)} target="_blank" rel="noopener noreferrer" className="py-3 rounded-2xl bg-gradient-to-r from-blue-600 to-cyan-500 text-white font-bold text-sm flex items-center justify-center gap-2 shadow-lg shadow-cyan-500/20">
                  <Navigation className="w-4 h-4" /> {t('route')}
                </a>
                {p.phone ? (
                  <a href={telHref(p.phone)} className="py-3 rounded-2xl bg-cyan-500/10 text-cyan-700 dark:text-cyan-300 border border-cyan-500/20 font-bold text-sm flex items-center justify-center gap-2">
                    <Phone className="w-4 h-4" /> {t('callPharmacy')}
                  </a>
                ) : <span />}
              </div>
              {p.description && (
                <div className="rounded-[24px] bg-white dark:bg-white/5 border border-black/5 dark:border-white/10 p-5">
                  <p className="font-black text-zinc-900 dark:text-white mb-1.5 flex items-center gap-2"><Info className="w-4 h-4 text-cyan-500" />{t('aboutPharmacy')}</p>
                  <p className="text-[14px] text-zinc-600 dark:text-zinc-400 whitespace-pre-line">{p.description}</p>
                </div>
              )}
              {p.source && <p className="text-[11px] text-zinc-400 px-1">{t('sourceNote').replace('{src}', p.source === 'osm' ? '© OpenStreetMap contributors' : p.source === 'demo' ? 'demo (namuna)' : p.source)}</p>}
            </div>

            {/* medicines */}
            <div>
              <div className="rounded-[24px] bg-white dark:bg-white/5 border border-black/5 dark:border-white/10 p-4 sm:p-5">
                <div className="flex items-center justify-between gap-3 mb-3">
                  <h4 className="text-[18px] font-black text-zinc-900 dark:text-white flex items-center gap-2"><Pill className="w-5 h-5 text-cyan-500" />{t('medicinesInPharmacy')}</h4>
                  {p.drugs.length > 0 && <span className="text-xs font-bold text-zinc-500">{t('inStock')}: {inStock} / {p.drugs.length}</span>}
                </div>
                {p.drugs.length === 0 ? (
                  <div className="text-center py-8 px-4 rounded-2xl bg-black/[0.03] dark:bg-white/5 space-y-3">
                    <div className="w-14 h-14 mx-auto rounded-2xl bg-cyan-500/10 flex items-center justify-center"><Pill className="w-7 h-7 text-cyan-500" /></div>
                    <p className="text-[15px] text-zinc-800 dark:text-zinc-100 font-extrabold">{t('noMedicinesListed')}</p>
                    <p className="text-sm text-zinc-500 font-medium max-w-sm mx-auto">{t('askByPhone')}</p>
                    {p.phone && (
                      <a href={telHref(p.phone)} className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-gradient-to-r from-blue-600 to-cyan-500 text-white font-bold text-sm shadow-lg shadow-cyan-500/20">
                        <Phone className="w-4 h-4" /> {t('callPharmacy')}
                      </a>
                    )}
                  </div>
                ) : (
                  <>
                    {(p.drugs.length > 6 || q) && (
                      <div className="relative mb-3">
                        <Search className="w-4 h-4 absolute left-4 top-1/2 -translate-y-1/2 text-zinc-400" />
                        <input value={q} onChange={e => setQ(e.target.value)} placeholder={t('searchInPharmacy')}
                          className="w-full bg-black/5 dark:bg-white/5 border border-transparent focus:border-cyan-500/50 rounded-2xl py-2.5 pl-11 pr-10 text-sm font-medium outline-none text-zinc-900 dark:text-white placeholder-zinc-400" />
                        {q && <button onClick={() => setQ('')} aria-label={t('close')} className="absolute right-3 top-1/2 -translate-y-1/2 p-1 text-zinc-400"><X className="w-4 h-4" /></button>}
                      </div>
                    )}
                    {drugs.length === 0 ? <p className="text-sm text-zinc-500 font-bold text-center py-6">{t('nothingFound')}</p> : (
                      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2.5 sm:gap-3">
                        {drugs.map(d => <DrugCard key={d.id} d={d} t={t} mine={isMine(d)} />)}
                      </div>
                    )}
                    <p className="mt-3 text-[12px] text-zinc-500 font-medium">{chainOf(p.drugs)
                      ? t('chainNote').replace('{chain}', chainOf(p.drugs)!.chain).replace('{site}', chainOf(p.drugs)!.site).replace('{date}', longDate(p.updatedAt, language))
                      : t('priceNote').replace('{date}', longDate(p.updatedAt, language))}</p>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </motion.div>
  );
}
