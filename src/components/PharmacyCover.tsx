/**
 * Picture area of a pharmacy.
 *  - A photo fills the area. A logo (its corners are white or transparent) is shown whole —
 *    logos are often wide and would be cut — over a blurred, enlarged copy of itself.
 *  - Without one: a cover made from the name — its initials on a colour picked from the
 *    name (the same pharmacy always gets the same colour) with a soft pattern.
 */
import React, { useState } from 'react';
import { cn } from '../lib/utils';

const PALETTE: [string, string][] = [
  ['#2563eb', '#06b6d4'], ['#7c3aed', '#c026d3'], ['#059669', '#65a30d'], ['#ea580c', '#f59e0b'],
  ['#0891b2', '#2dd4bf'], ['#db2777', '#f97316'], ['#4f46e5', '#0ea5e9'], ['#0d9488', '#22c55e'],
  ['#9333ea', '#6366f1'], ['#dc2626', '#f59e0b'],
];
const hash = (s: string) => { let h = 7; for (const c of s) h = (h * 31 + c.charCodeAt(0)) | 0; return Math.abs(h); };
const GENERIC = /^(dorixona|dorixonasi|dorixonalari|apteka|pharmacy|farm|pharm|ooo|mchj|xk|№.*|\d+|[-–—().,]+)$/i;

export function initialsOf(name: string) {
  const words = name.replace(/[«»"()]/g, ' ').split(/\s+/).filter(w => w && !GENERIC.test(w));
  const pick = (words.length ? words : name.split(/\s+/)).slice(0, 2);
  return pick.map(w => w.replace(/^[^\p{L}\p{N}]+/u, '')[0] || '').join('').toUpperCase() || '+';
}

type Props = { name: string; photo?: string; className?: string; size?: 'sm' | 'md' | 'lg'; imgClassName?: string };

// Remembered per image, so lists don't re-measure the same logo on every render.
const kindCache = new Map<string, 'logo' | 'photo'>();
function detectKind(img: HTMLImageElement): 'logo' | 'photo' {
  try {
    const c = document.createElement('canvas'); c.width = c.height = 24;
    const ctx = c.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(img, 0, 0, 24, 24);
    const px = (x: number, y: number) => ctx.getImageData(x, y, 1, 1).data;
    const corners = [px(1, 1), px(22, 1), px(1, 22), px(22, 22)];
    const plain = corners.filter(([r, g, b, a]) => a < 30 || (r > 232 && g > 232 && b > 232)).length;
    const wide = img.naturalWidth / Math.max(1, img.naturalHeight) > 2.4;
    return plain >= 3 || wide ? 'logo' : 'photo';
  } catch { return 'logo'; } // unreadable: showing it whole is the safe choice
}

export default function PharmacyCover({ name, photo, className, size = 'md', imgClassName }: Props) {
  const [kind, setKind] = useState<'logo' | 'photo' | undefined>(() => photo ? kindCache.get(photo) : undefined);
  if (photo) return (
    <div className={cn('relative overflow-hidden bg-white', className)}>
      {kind !== 'photo' && <img src={photo} alt="" aria-hidden className="absolute inset-0 w-full h-full object-cover blur-2xl scale-125 opacity-50" />}
      <img src={photo} alt="" loading="lazy"
        onLoad={e => { const k = kindCache.get(photo) ?? detectKind(e.currentTarget); kindCache.set(photo, k); setKind(k); }}
        onError={() => setKind('logo')}
        className={cn('relative w-full h-full transition-opacity duration-200', kind === undefined && 'opacity-0',
          kind === 'photo' ? 'object-cover' : cn('object-contain', size === 'sm' ? 'p-1' : 'p-[5%]', imgClassName))} />
    </div>
  );
  const [a, b] = PALETTE[hash(name) % PALETTE.length];
  return (
    <div className={cn('relative overflow-hidden flex items-center justify-center', className)} style={{ background: `linear-gradient(135deg, ${a}, ${b})` }}>
      <div className="absolute inset-0 opacity-[0.18]" style={{ backgroundImage: 'radial-gradient(circle at 1.5px 1.5px, white 1.5px, transparent 0)', backgroundSize: size === 'sm' ? '9px 9px' : '16px 16px' }} />
      {/* a large faint pharmacy cross in the corner */}
      <svg viewBox="0 0 24 24" className={cn('absolute text-white/15', size === 'sm' ? '-right-2 -bottom-2 w-10 h-10' : '-right-6 -bottom-6 w-40 h-40')} fill="currentColor" aria-hidden>
        <path d="M9 2h6v7h7v6h-7v7H9v-7H2V9h7z" />
      </svg>
      <span className={cn('relative font-black text-white tracking-tight drop-shadow-[0_2px_8px_rgba(0,0,0,0.25)]',
        size === 'sm' ? 'text-[22px]' : size === 'lg' ? 'text-[64px] sm:text-[88px] -mt-8' : 'text-[40px]')}>{initialsOf(name)}</span>
    </div>
  );
}
