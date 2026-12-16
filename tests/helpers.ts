// Test helpers: start the real server on a throw-away database in a temp folder.
// The clinic's server/data is never touched.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const ADMIN = { email: 'admin@test.uz', password: 'Admin-12345' };

export interface TestServer {
  base: string;
  log: () => string;
  dir: string;
  db: () => DatabaseSync;          // direct access, e.g. to move a code's expiry into the past
  stop: () => Promise<void>;
}

export async function startServer(extraEnv: Record<string, string> = {}): Promise<TestServer> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bigus-test-'));
  const port = 4300 + Math.floor(Math.random() * 1500);
  const proc: ChildProcess = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
    cwd: path.join(import.meta.dirname, '..'),
    env: {
      ...process.env, BIGUS_DATA_DIR: dir, BIGUS_UPLOAD_DIR: path.join(dir, 'uploads'), PORT: String(port), HOST: '127.0.0.1',
      TELEGRAM_BOT_TOKEN: '', ANTHROPIC_API_KEY: '', BIGUS_DEMO: '', REHEARSAL_PATIENTS: '',
      ADMIN_EMAIL: ADMIN.email, ADMIN_PASSWORD: ADMIN.password, ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  proc.stdout!.on('data', d => { log += d; });
  proc.stderr!.on('data', d => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(base + '/api/health')).ok) break; } catch { /* not up yet */ }
    if (proc.exitCode !== null) throw new Error('server exited:\n' + log);
    await new Promise(r => setTimeout(r, 150));
    if (i === 99) throw new Error('server did not start:\n' + log);
  }
  let handle: DatabaseSync | null = null;
  return {
    base, dir,
    log: () => log,
    db: () => (handle ??= new DatabaseSync(path.join(dir, 'bigus.db'))),
    stop: async () => {
      handle?.close();
      proc.kill();
      await new Promise(r => proc.once('exit', r));
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

export type Res = { status: number; body: any; text: string };

export function client(base: string) {
  return async function call(method: string, url: string, token?: string | null, body?: any): Promise<Res> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const r = await fetch(base + url, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    const text = await r.text();
    let parsed: any = null;
    try { parsed = JSON.parse(text); } catch { /* not json */ }
    return { status: r.status, body: parsed, text };
  };
}

export const todayStr = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
