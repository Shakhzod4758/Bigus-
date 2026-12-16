// Streaming the spoken answer to the browser: the patient hears the first words while ElevenLabs is
// still generating the rest (server/voice.ts speakStream).
//
// The browser plays it with a plain <audio src="/api/ai/speak/stream/<ticket>"> — an <audio> element
// cannot send the Authorization header, so the server first hands out a one-off ticket (random,
// tied to the patient and the text, 60 s to start). One ticket = one generation: the audio is kept in
// memory for 2 minutes, so a second request for the same ticket (iPhone Safari asks for byte ranges)
// is served from memory and does not spend credit again. Nothing is written to disk.
import crypto from 'node:crypto';
import type express from 'express';
import { speakStream } from './voice.ts';

type Session = {
  patientId: string; text: string; language: string;
  createdAt: number; startedAt: number;
  chunks: Buffer[]; size: number; done: boolean; failed: boolean;
  firstByteMs: number; listeners: Set<() => void>;
};
const sessions = new Map<string, Session>();
const START_WITHIN_MS = 60_000, KEEP_MS = 120_000;

setInterval(() => {
  const t = Date.now();
  for (const [id, s] of sessions)
    if (s.startedAt ? t - s.startedAt > KEEP_MS : t - s.createdAt > START_WITHIN_MS) sessions.delete(id);
}, 30_000).unref();

export function createSpeechTicket(patientId: string, text: string, language: string): string {
  const id = crypto.randomBytes(18).toString('base64url');
  sessions.set(id, { patientId, text, language, createdAt: Date.now(), startedAt: 0, chunks: [], size: 0, done: false, failed: false, firstByteMs: 0, listeners: new Set() });
  return `/api/ai/speak/stream/${id}`;
}

function start(s: Session) {
  if (s.startedAt) return;
  s.startedAt = Date.now();
  const notify = () => s.listeners.forEach(f => f());
  // Not aborted when one listener leaves: Safari closes its first (probe) request and comes back.
  speakStream(s.text, s.language, (b) => { s.chunks.push(b); s.size += b.length; notify(); }, new AbortController().signal)
    .then(r => { if (r.ok) { s.done = true; s.firstByteMs = r.firstByteMs; } else s.failed = true; notify(); })
    .catch(() => { s.failed = true; notify(); });
}

function failJson(res: express.Response) {
  if (!res.headersSent) res.status(502).json({ ok: false, reason: 'error' });
  else res.destroy();
}

export function handleSpeechStream(req: express.Request, res: express.Response) {
  const s = sessions.get(String(req.params.id));
  const expired = !s || (!s.startedAt && Date.now() - s.createdAt > START_WITHIN_MS);
  if (!s || expired) { res.status(404).json({ ok: false, reason: 'expired' }); return; }
  start(s);
  res.setHeader('Cache-Control', 'no-store');

  const range = /^bytes=(\d+)-(\d*)$/.exec(String(req.headers.range || ''));
  const wantsWhole = !range || (range[1] === '0' && !range[2]);

  // A byte range (Safari): answer when the audio is complete, with exact sizes.
  if (!wantsWhole) {
    const serve = () => {
      if (s.failed) return failJson(res);
      const all = Buffer.concat(s.chunks);
      const a = Number(range![1]), b = Math.min(range![2] ? Number(range![2]) : all.length - 1, all.length - 1);
      if (a >= all.length) { res.status(416).setHeader('Content-Range', `bytes */${all.length}`); res.end(); return; }
      res.status(206);
      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Content-Range', `bytes ${a}-${b}/${all.length}`);
      res.setHeader('Content-Length', String(b - a + 1));
      res.end(all.subarray(a, b + 1));
    };
    if (s.done || s.failed) return serve();
    const wait = () => { if (s.done || s.failed) { s.listeners.delete(wait); serve(); } };
    s.listeners.add(wait);
    req.on('close', () => s.listeners.delete(wait));
    return;
  }

  // Already complete: a normal file with its length.
  if (s.done) {
    const all = Buffer.concat(s.chunks);
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Length', String(all.length));
    res.end(all);
    return;
  }
  if (s.failed) return failJson(res);

  // Still being generated: send what we have and every new piece as it comes.
  let sent = 0;
  const pump = () => {
    if (s.failed) { s.listeners.delete(pump); return failJson(res); }
    if (s.chunks.length > sent && !res.headersSent) {
      res.status(200);
      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('X-Accel-Buffering', 'no');   // nginx: don't hold the stream back
      res.flushHeaders();
    }
    while (sent < s.chunks.length) res.write(s.chunks[sent++]);
    if (s.done) { s.listeners.delete(pump); res.end(); }
  };
  s.listeners.add(pump);
  req.on('close', () => s.listeners.delete(pump));
  pump();
}

