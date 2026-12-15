/**
 * Yaqinlar nazorati — the relative's side of BIGUS (route /#/care).
 *   /care            the patients I follow, one traffic-light card each
 *   /care/link       connect with the patient's 6-digit code (also opened by the patient's QR: /care?code=123456)
 *   /care/p/:id      one patient: today's doses, statistics, medicine supply
 * Phone first (390 px): a son or daughter checks it from the phone — "is everything all right?" at a glance.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Routes, Route, useNavigate, useSearchParams, Navigate } from 'react-router-dom';
import { HeartHandshake, LogOut, Plus, ChevronRight, Flame, Sun, Moon, ShieldCheck, ArrowLeft, Link2, Bell, Send, BellRing } from 'lucide-react';
import { api, poll, tokens, ApiError } from '../../lib/api';
import { RELATIONS } from '../../lib/care';
import { type Language } from '../../lib/i18n';
import { cn } from '../../lib/utils';
import { useLanguage } from '../../contexts/LanguageContext';
import CarePatient from './CarePatient';
import { STATUS_UI, useT, type CareSummary } from './shared';

type Me = { caregiver: { id: string; name: string; phone: string; telegramLinked: boolean }; patients: CareSummary[]; features?: { telegram: boolean } };

function useTheme() {
  const [dark, setDark] = useState(() => {
    try { const s = localStorage.getItem('theme'); if (s) return s === 'dark'; } catch { /* ignore */ }
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
  });
  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    try { localStorage.setItem('theme', dark ? 'dark' : 'light'); } catch { /* ignore */ }
  }, [dark]);
  return [dark, setDark] as const;
}

const LANGS: { id: Language; label: string }[] = [{ id: 'uz', label: "O'z" }, { id: 'uz-cyrl', label: 'Ўз' }, { id: 'ru', label: 'Ру' }, { id: 'en', label: 'En' }];

export default function CareApp() {
  const { tt, language, setLanguage } = useT();
  const [dark, setDark] = useTheme();
  const [me, setMe] = useState<Me | null | undefined>(tokens.get('caregiver') ? undefined : null);
  const [params] = useSearchParams();
  const codeFromLink = /^\d{6}$/.test(params.get('code') || '') ? params.get('code')! : '';

  const refresh = useCallback(async () => {
    if (!tokens.get('caregiver')) { setMe(null); return; }
    try { setMe(await api<Me>('/api/care/me')); }
    catch (e) { if (e instanceof ApiError && e.status === 401) setMe(null); }
  }, []);
  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => {
    const onUnauth = (e: Event) => { if ((e as CustomEvent).detail === 'caregiver') setMe(null); };
    window.addEventListener('bigus:unauthorized', onUnauth);
    return () => window.removeEventListener('bigus:unauthorized', onUnauth);
  }, []);

  const logout = async () => {
    await api('/api/auth/logout', { body: {}, as: 'caregiver' }).catch(() => {});
    tokens.set('caregiver', null);
    setMe(null);
  };

  return (
    <div className="min-h-screen bg-[#F2F2F7] dark:bg-[#020617] text-zinc-900 dark:text-white relative overflow-x-hidden">
      <div className="absolute top-[-10%] left-[-20%] w-[70%] h-[40%] rounded-full bg-violet-500/20 dark:bg-violet-600/20 blur-[70px] pointer-events-none" />
      <div className="absolute top-[30%] right-[-25%] w-[60%] h-[40%] rounded-full bg-cyan-400/20 dark:bg-cyan-600/10 blur-[70px] pointer-events-none" />
      <div className="relative max-w-2xl mx-auto px-4 pb-16">
        <header className="flex items-center justify-between gap-2 py-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-10 h-10 shrink-0 rounded-2xl bg-gradient-to-br from-violet-600 to-fuchsia-500 flex items-center justify-center shadow-lg shadow-violet-500/30">
              <HeartHandshake className="w-5 h-5 text-white" />
            </div>
            <div className="min-w-0">
              <p className="font-black leading-tight truncate">{tt('careAppTitle')}</p>
              <p className="text-[11px] font-bold text-zinc-500 dark:text-zinc-400 truncate">BIGUS{me ? ` · ${me.caregiver.name}` : ''}</p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <select value={language} onChange={e => setLanguage(e.target.value as Language)} aria-label="Til"
              className="h-9 rounded-full bg-white/70 dark:bg-white/10 border border-black/5 dark:border-white/10 px-2 text-[12px] font-bold">
              {LANGS.map(l => <option key={l.id} value={l.id}>{l.label}</option>)}
            </select>
            <button onClick={() => setDark(!dark)} aria-label="Theme" className="w-9 h-9 rounded-full bg-white/70 dark:bg-white/10 border border-black/5 dark:border-white/10 flex items-center justify-center">
              {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
            {me && <button onClick={logout} aria-label={tt('careLogout')} title={tt('careLogout')} className="w-9 h-9 rounded-full bg-white/70 dark:bg-white/10 border border-black/5 dark:border-white/10 flex items-center justify-center"><LogOut className="w-4 h-4" /></button>}
          </div>
        </header>

        {me === undefined ? (
          <div className="space-y-3 mt-4">{[0, 1].map(i => <div key={i} className="h-32 rounded-[28px] bg-white/60 dark:bg-white/5 animate-pulse" />)}</div>
        ) : me === null ? (
          <AuthCard codeFromLink={codeFromLink} onDone={refresh} />
        ) : (
          <Routes>
            <Route index element={codeFromLink ? <Navigate to={`link?code=${codeFromLink}`} replace /> : <Home me={me} refresh={refresh} />} />
            <Route path="link" element={<LinkForm initialCode={codeFromLink} onLinked={refresh} />} />
            <Route path="p/:id" element={<CarePatient onGone={refresh} />} />
            <Route path="*" element={<Navigate to="/care" replace />} />
          </Routes>
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ auth
function AuthCard({ codeFromLink, onDone }: { codeFromLink: string; onDone: () => void }) {
  const { tt, errText } = useT();
  const [mode, setMode] = useState<'login' | 'register'>(codeFromLink ? 'register' : 'login');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      const r = await api<{ token: string }>(`/api/care/${mode}`, { body: mode === 'register' ? { name, phone, password } : { phone, password }, as: 'caregiver' });
      tokens.set('caregiver', r.token);
      onDone();
    } catch (err) { setError(errText(err)); }
    finally { setBusy(false); }
  };

  const input = 'w-full h-14 rounded-2xl bg-white dark:bg-white/5 border border-black/10 dark:border-white/10 px-4 text-[16px] font-semibold outline-none focus:ring-2 focus:ring-violet-500/50';
  return (
    <div className="mt-4">
      <h1 className="text-[30px] leading-[1.1] font-black">{tt('careAppTitle')}</h1>
      <p className="mt-2 text-[15px] text-zinc-600 dark:text-zinc-300 font-medium">{tt('careAppSubtitle')}</p>
      {codeFromLink && <p className="mt-4 p-3 rounded-2xl bg-violet-500/10 text-violet-800 dark:text-violet-200 text-[13px] font-bold flex gap-2"><Link2 className="w-4 h-4 shrink-0 mt-0.5" />{tt('careCodeFromLink')}</p>}

      <form onSubmit={submit} className="mt-5 glass-panel rounded-[28px] p-5 space-y-3 border-white/60 dark:border-white/10">
        <div className="grid grid-cols-2 gap-1 p-1 rounded-2xl bg-zinc-200/60 dark:bg-white/5" role="tablist">
          {(['login', 'register'] as const).map(m => (
            <button key={m} type="button" role="tab" aria-selected={mode === m} onClick={() => { setMode(m); setError(''); }}
              className={cn('h-11 rounded-xl text-[14px] font-black transition-colors', mode === m ? 'bg-white dark:bg-white/15 shadow-sm' : 'text-zinc-500')}>
              {tt(m === 'login' ? 'careLogin' : 'careRegister')}
            </button>
          ))}
        </div>
        {mode === 'register' && (
          <label className="block">
            <span className="text-[13px] font-bold text-zinc-600 dark:text-zinc-300">{tt('careName')}</span>
            <input className={input + ' mt-1'} value={name} onChange={e => setName(e.target.value)} autoComplete="name" required minLength={2} maxLength={80} />
          </label>
        )}
        <label className="block">
          <span className="text-[13px] font-bold text-zinc-600 dark:text-zinc-300">{tt('carePhone')}</span>
          <input className={input + ' mt-1'} value={phone} onChange={e => setPhone(e.target.value)} type="tel" inputMode="tel" autoComplete="tel" placeholder="+998 90 123 45 67" required />
        </label>
        <label className="block">
          <span className="text-[13px] font-bold text-zinc-600 dark:text-zinc-300">{tt('carePassword')}</span>
          <input className={input + ' mt-1'} value={password} onChange={e => setPassword(e.target.value)} type="password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} required minLength={6} />
          {mode === 'register' && <span className="block mt-1 text-[12px] text-zinc-500">{tt('carePasswordHint')}</span>}
        </label>
        {error && <p className="text-sm font-bold text-red-600" role="alert">{error}</p>}
        <button type="submit" disabled={busy} className="w-full h-14 rounded-2xl bg-gradient-to-r from-violet-600 to-fuchsia-500 text-white text-[16px] font-black shadow-lg shadow-violet-500/25 disabled:opacity-60 flex items-center justify-center">
          {busy ? <span className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" /> : tt(mode === 'login' ? 'careLogin' : 'careRegister')}
        </button>
        {mode === 'register' && <p className="text-[12px] text-zinc-500 text-center">{tt('careNoSms')}</p>}
      </form>
      <p className="mt-5 text-center text-[13px] text-zinc-500 font-medium flex items-start justify-center gap-1.5"><ShieldCheck className="w-4 h-4 shrink-0 text-emerald-600" />{tt('carePrivacyCaregiver')}</p>
      <a href="#/" className="block mt-3 text-center text-[13px] font-bold text-violet-700 dark:text-violet-300 underline">{tt('carePatientApp')}</a>
    </div>
  );
}

// ------------------------------------------------------------------ home
function Home({ me, refresh }: { me: Me; refresh: () => void }) {
  const { tt } = useT();
  const nav = useNavigate();
  useEffect(() => poll(refresh, 10_000), [refresh]);

  if (!me.patients.length) return (
    <div className="mt-6 glass-panel rounded-[28px] p-6 text-center border-white/60 dark:border-white/10">
      <div className="w-16 h-16 mx-auto rounded-3xl bg-violet-500/15 flex items-center justify-center"><HeartHandshake className="w-8 h-8 text-violet-600 dark:text-violet-300" /></div>
      <h2 className="mt-4 text-[20px] font-black">{tt('careEmpty')}</h2>
      <p className="mt-2 text-[14px] text-zinc-600 dark:text-zinc-300 font-medium leading-relaxed">{tt('careEmptyDesc')}</p>
      <button onClick={() => nav('/care/link')} className="mt-5 w-full h-14 rounded-2xl bg-gradient-to-r from-violet-600 to-fuchsia-500 text-white font-black flex items-center justify-center gap-2"><Plus className="w-5 h-5" />{tt('careAddPatient')}</button>
    </div>
  );

  return (
    <div className="mt-2 space-y-3" data-testid="care-home">
      {me.patients.map(p => <React.Fragment key={p.id}><PatientCard p={p} onOpen={() => nav(`/care/p/${p.id}`)} /></React.Fragment>)}
      <button onClick={() => nav('/care/link')} className="w-full h-14 rounded-2xl border-2 border-dashed border-violet-400/50 text-violet-700 dark:text-violet-300 font-black flex items-center justify-center gap-2 hover:bg-violet-500/5">
        <Plus className="w-5 h-5" />{tt('careAddPatient')}
      </button>
      <p className="text-center text-[12px] text-zinc-500 font-medium">{tt('careAutoUpdate')}</p>
      {me.features?.telegram && <TelegramLink linked={me.caregiver.telegramLinked} refresh={refresh} />}
    </div>
  );
}

// Optional: alerts also in Telegram (only when the clinic bot is configured).
function TelegramLink({ linked, refresh }: { linked: boolean; refresh: () => void }) {
  const { tt } = useT();
  if (linked) return <p className="text-center text-[13px] font-bold text-emerald-700 dark:text-emerald-300 flex items-center justify-center gap-1.5"><BellRing className="w-4 h-4" />{tt('careTgLinked')}</p>;
  const link = async () => {
    try {
      const r = await api<{ url: string }>('/api/care/telegram-link', { body: {} });
      window.open(r.url, '_blank', 'noopener');
      [5000, 15000, 30000].forEach(ms => setTimeout(refresh, ms));
    } catch { /* bot is off */ }
  };
  return (
    <button onClick={link} className="w-full h-12 rounded-2xl bg-sky-500/10 text-sky-700 dark:text-sky-300 font-bold flex items-center justify-center gap-2"><Send className="w-4 h-4" />{tt('careTgLink')}</button>
  );
}

function PatientCard({ p, onOpen }: { p: CareSummary; onOpen: () => void }) {
  const { tt } = useT();
  const ui = STATUS_UI[p.today.status];
  const Icon = ui.icon;
  return (
    <button onClick={onOpen} data-testid="care-patient-card" data-status={p.today.status}
      className={cn('w-full text-left rounded-[28px] border-2 p-4 bg-white/70 dark:bg-white/5 backdrop-blur transition-transform active:scale-[0.99]', ui.soft)}>
      <div className="flex items-center gap-3">
        <div className={cn('w-14 h-14 shrink-0 rounded-2xl flex items-center justify-center text-white shadow-lg', ui.solid)}><Icon className="w-8 h-8" /></div>
        <div className="min-w-0 flex-1">
          <p className="text-[18px] font-black leading-tight truncate">{p.lastName} {p.firstName}</p>
          <p className={cn('text-[15px] font-black', ui.text)}>{tt('careSt_' + p.today.status)}</p>
          <p className="text-[12px] text-zinc-500 font-bold">{tt('careYouAre').replace('{rel}', tt('careRel_' + p.relation))}</p>
        </div>
        {p.unread > 0 && (
          <span className="shrink-0 min-w-[30px] h-[30px] px-1.5 rounded-full bg-red-500 text-white text-[13px] font-black flex items-center justify-center gap-0.5 shadow-lg shadow-red-500/40 animate-pulse"
            data-testid="care-unread" aria-label={`${tt('careAlertsTitle')}: ${p.unread}`}><Bell className="w-3.5 h-3.5" />{p.unread}</span>
        )}
        <ChevronRight className="w-5 h-5 text-zinc-400 shrink-0" />
      </div>
      <div className="mt-3 flex flex-wrap gap-1.5 text-[12px] font-bold">
        {p.today.total > 0 && <span className="px-2.5 py-1 rounded-full bg-black/5 dark:bg-white/10">{tt('careTodayCount').replace('{a}', String(p.today.taken)).replace('{b}', String(p.today.total))}</span>}
        {p.today.next && <span className="px-2.5 py-1 rounded-full bg-black/5 dark:bg-white/10">{tt('careNext').replace('{t}', p.today.next)}</span>}
        {p.week !== null && <span className="px-2.5 py-1 rounded-full bg-black/5 dark:bg-white/10">{tt('careWeek')}: {p.week}%</span>}
        {p.streak > 0 && <span className="px-2.5 py-1 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 flex items-center gap-1"><Flame className="w-3 h-3" />{p.streak}</span>}
      </div>
    </button>
  );
}

// ------------------------------------------------------------------ connect with a code
function LinkForm({ initialCode, onLinked }: { initialCode: string; onLinked: () => void }) {
  const { tt, errText } = useT();
  const nav = useNavigate();
  const [code, setCode] = useState(initialCode);
  const [relation, setRelation] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!relation) { setError(tt('careErr_bad-relation')); return; }
    setBusy(true); setError('');
    try {
      const r = await api<{ patient: CareSummary }>('/api/care/link', { body: { code: code.replace(/\D/g, ''), relation } });
      onLinked();
      nav(`/care/p/${r.patient.id}`, { replace: true });
    } catch (err) { setError(errText(err)); }
    finally { setBusy(false); }
  };

  return (
    <form onSubmit={submit} className="mt-2" data-testid="care-link-form">
      <button type="button" onClick={() => nav('/care')} className="mb-3 inline-flex items-center gap-1.5 text-[14px] font-bold text-zinc-600 dark:text-zinc-300"><ArrowLeft className="w-4 h-4" />{tt('careBack')}</button>
      <div className="glass-panel rounded-[28px] p-5 border-white/60 dark:border-white/10">
        <h2 className="text-[22px] font-black">{tt('careLinkTitle')}</h2>
        <p className="mt-1.5 text-[14px] text-zinc-600 dark:text-zinc-300 font-medium leading-relaxed">{tt('careLinkDesc')}</p>
        <label className="block mt-5">
          <span className="text-[13px] font-bold text-zinc-600 dark:text-zinc-300">{tt('careCode')}</span>
          <input value={code} onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" placeholder="••••••" required pattern="\d{6}"
            className="mt-1 w-full h-16 rounded-2xl bg-white dark:bg-white/5 border border-black/10 dark:border-white/10 text-center font-mono text-[30px] font-black tracking-[0.4em] outline-none focus:ring-2 focus:ring-violet-500/50" />
        </label>
        <p className="mt-4 text-[13px] font-bold text-zinc-600 dark:text-zinc-300">{tt('careRelation')}</p>
        <div className="mt-2 grid grid-cols-2 gap-2" role="radiogroup">
          {RELATIONS.map(r => (
            <button key={r} type="button" role="radio" aria-checked={relation === r} onClick={() => setRelation(r)}
              className={cn('h-12 rounded-2xl border-2 text-[14px] font-black transition-colors',
                relation === r ? 'border-violet-500 bg-violet-500/10 text-violet-700 dark:text-violet-200' : 'border-black/10 dark:border-white/10 text-zinc-600 dark:text-zinc-300')}>
              {tt('careRelPick_' + r)}
            </button>
          ))}
        </div>
        {error && <p className="mt-3 text-sm font-bold text-red-600" role="alert">{error}</p>}
        <button type="submit" disabled={busy || code.length !== 6} className="mt-5 w-full h-14 rounded-2xl bg-gradient-to-r from-violet-600 to-fuchsia-500 text-white text-[16px] font-black disabled:opacity-50 flex items-center justify-center">
          {busy ? <span className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" /> : tt('careLinkBtn')}
        </button>
      </div>
    </form>
  );
}
