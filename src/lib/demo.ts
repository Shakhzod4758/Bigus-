import { useEffect, useState } from 'react';
import { api } from './api';

// On the public demo site the server says so in /api/config, together with the demo
// accounts it shows to visitors. On the clinic's real site this is null.
export interface DemoInfo {
  doctorEmail: string;
  doctorPassword: string;
  patient: { lastName: string; firstName: string; fatherName: string; birthDate: string; pin: string };
}

let cached: Promise<DemoInfo | null> | null = null;
export function loadDemoInfo(): Promise<DemoInfo | null> {
  cached ??= api<{ demo: DemoInfo | null }>('/api/config').then(r => r.demo || null).catch(() => null);
  return cached;
}

export function useDemoInfo() {
  const [demo, setDemo] = useState<DemoInfo | null>(null);
  useEffect(() => { let on = true; loadDemoInfo().then(d => { if (on) setDemo(d); }); return () => { on = false; }; }, []);
  return demo;
}

export const fmtBirth = (iso: string) => iso.split('-').reverse().join('.');
