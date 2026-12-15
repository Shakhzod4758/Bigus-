// Small HTTP helpers shared by the API modules (index.ts, care.ts).
import type express from 'express';

export class HttpError extends Error { constructor(public status: number, public code: string) { super(code); } }
export const bad = (code: string) => new HttpError(400, code);

// Route handler wrapper: the return value becomes the JSON body, HttpError becomes its status.
export const wrap = (fn: (req: express.Request, res: express.Response) => any) =>
  (req: express.Request, res: express.Response) => {
    Promise.resolve().then(() => fn(req, res)).then(
      (data) => { if (!res.headersSent) res.json(data ?? { ok: true }); },
      (e) => {
        if (e instanceof HttpError) return res.status(e.status).json({ error: e.code });
        console.error(e);
        res.status(500).json({ error: 'server-error' });
      });
  };

export const str = (v: any, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

// ---- simple in-memory rate limits (stop scripts from creating thousands of accounts or AI calls) ----
const hits = new Map<string, number[]>();

// Counts one hit for `key`; throws 429 once `max` hits fell inside the last `windowMs`.
export function hitLimit(key: string, max: number, windowMs: number) {
  const t = Date.now();
  const list = (hits.get(key) || []).filter(x => t - x < windowMs);
  if (list.length >= max) throw new HttpError(429, 'too-many');
  list.push(t);
  hits.set(key, list);
}

// Per visitor IP.
export function limit(req: express.Request, bucket: string, max: number, windowMs: number) {
  hitLimit(bucket + ':' + (req.ip || '?'), max, windowMs);
}

setInterval(() => { const t = Date.now(); for (const [k, v] of hits) if (!v.some(x => t - x < 3600_000)) hits.delete(k); }, 600_000).unref();

// True if `key` already has `max` hits inside the window (does not count a hit).
export function overLimit(key: string, max: number, windowMs: number): boolean {
  const t = Date.now();
  return (hits.get(key) || []).filter(x => t - x < windowMs).length >= max;
}
