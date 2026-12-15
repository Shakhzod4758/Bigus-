/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// Pulls a YouTube video ID out of either a normal YouTube URL or an old
// stored <iframe> embed string. We only ever render this ID ourselves inside
// a fixed, known-safe iframe template — never the raw HTML a video record
// might carry — so a malicious "video" entry (e.g. one written directly to
// the database) can't inject a script tag or other HTML into the page.
export function extractYoutubeId(input?: string | null): string | null {
  if (!input) return null;
  const match = input.match(/(?:youtube\.com\/(?:watch\?v=|embed\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
  return match ? match[1] : null;
}

const UZ_MONTHS = ['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avgust', 'sentabr', 'oktabr', 'noyabr', 'dekabr'];
const UZ_CYRL_MONTHS = ['январ', 'феврал', 'март', 'апрел', 'май', 'июн', 'июл', 'август', 'сентябр', 'октябр', 'ноябр', 'декабр'];

// "28-noyabr, 2026" — browsers render Uzbek month names badly, so we spell them out.
export function longDate(value: any, language: string): string {
  const d = new Date(value);
  if (isNaN(d.getTime())) return '';
  if (language === 'uz') return `${d.getDate()}-${UZ_MONTHS[d.getMonth()]}, ${d.getFullYear()}`;
  if (language === 'uz-cyrl') return `${d.getDate()}-${UZ_CYRL_MONTHS[d.getMonth()]}, ${d.getFullYear()}`;
  return d.toLocaleDateString(language === 'ru' ? 'ru-RU' : 'en-US', { day: 'numeric', month: 'long', year: 'numeric' });
}

// lazy() for code that is loaded on demand. After the site is updated the old file names
// no longer exist, so a page left open from before can't load them — reload once to get
// the new version instead of failing silently.
export function lazyWithReload<T extends React.ComponentType<any>>(load: () => Promise<{ default: T }>) {
  return React.lazy(() => load().catch((e) => {
    const key = 'bigus_chunk_reload';
    const last = Number(sessionStorage.getItem(key) || 0);
    if (Date.now() - last > 30_000) {
      sessionStorage.setItem(key, String(Date.now()));
      window.location.reload();
      return new Promise<{ default: T }>(() => {}); // the page is reloading
    }
    throw e;
  }));
}
