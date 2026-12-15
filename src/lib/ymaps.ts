// Loads the free Yandex Maps JavaScript API (v2.1) once and hands back `ymaps`.
// The API key is optional: the admin can set one in Settings (free key from
// developer.tech.yandex.ru); it is required for address search (geocoding).
import { api } from './api';

declare global { interface Window { ymaps?: any } }

let loading: Promise<any> | null = null;

const LANGS: Record<string, string> = { uz: 'uz_UZ', 'uz-cyrl': 'uz_UZ', ru: 'ru_RU', en: 'en_US' };

export function loadYmaps(language = 'uz'): Promise<any> {
  if (loading) return loading;
  loading = (async () => {
    let key = '';
    try { key = (await api<{ yandexMapsKey: string }>('/api/config')).yandexMapsKey || ''; } catch { /* map still works without a key */ }
    await new Promise<void>((resolve, reject) => {
      const s = document.createElement('script');
      s.src = `https://api-maps.yandex.ru/2.1/?lang=${LANGS[language] || 'uz_UZ'}${key ? `&apikey=${encodeURIComponent(key)}` : ''}`;
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error('ymaps-load-failed'));
      document.head.appendChild(s);
    });
    if (!window.ymaps) throw new Error('ymaps-load-failed');
    await new Promise<void>(r => window.ymaps.ready(() => r()));
    return window.ymaps;
  })();
  loading.catch(() => { loading = null; }); // allow a retry after a network error
  return loading;
}

// Tashkent city centre — where the map opens when there is nothing to show yet.
export const DEFAULT_CENTER: [number, number] = [41.311081, 69.240562];

export const distanceKm = (a: [number, number], b: [number, number]) => {
  const R = 6371, rad = Math.PI / 180;
  const dLat = (b[0] - a[0]) * rad, dLng = (b[1] - a[1]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

export const routeUrl = (lat: number, lng: number) => `https://yandex.uz/maps/?rtext=~${lat},${lng}&rtt=auto`;

export const fmtSum = (n: number | null | undefined) =>
  n === null || n === undefined ? '' : String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
