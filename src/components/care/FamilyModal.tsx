/**
 * "Mening yaqinlarim" (patient side of Yaqinlar nazorati): the patient decides who may follow
 * their doses. "Yaqinimni qo'shish" makes a one-time 6-digit code + QR (24 h); the list shows
 * who is connected, and any relative can be removed at once.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { motion } from 'motion/react';
import QRCode from 'qrcode';
import { X, UserPlus, Users, Trash2, Copy, Check, ShieldCheck, Phone } from 'lucide-react';
import { api } from '../../lib/api';
import { fmtPhone } from '../../lib/care';
import { longDate } from '../../lib/utils';
import { useLanguage } from '../../contexts/LanguageContext';

type Row = { linkId: string; name: string; phone: string; relation: string; createdAt: number };

// tells NudgeBanner to check for relatives' reminders on the fast rhythm (NudgeBanner.CARE_CHANGED)
const careChanged = () => window.dispatchEvent(new Event('bigus:care-changed'));

export const careLinkUrl = (code: string) => `${window.location.origin}${window.location.pathname}#/care?code=${code}`;

export default function FamilyModal({ onClose }: { onClose: () => void }) {
  const { t, language } = useLanguage();
  const tt = t as (k: string) => string;
  const [rows, setRows] = useState<Row[] | null>(null);
  const [invite, setInvite] = useState<{ code: string; expiresAt: number; qr: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await api<{ caregivers: Row[]; inviteExpiresAt: number | null }>('/api/me/caregivers');
      setRows(prev => { if (prev && prev.length !== r.caregivers.length) careChanged(); return r.caregivers; });
      // The code on screen was used (codes are one-time): close it so the new relative is in view.
      if (!r.inviteExpiresAt) setInvite(null);
    }
    catch { setError(t('errorOccurred')); }
  }, [t]);
  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const makeCode = async () => {
    setBusy(true); setError('');
    try {
      const r = await api<{ code: string; expiresAt: number }>('/api/me/caregivers/invite', { body: {} });
      const qr = await QRCode.toDataURL(careLinkUrl(r.code), { margin: 1, width: 360, color: { dark: '#0f172a', light: '#ffffff' } });
      setInvite({ ...r, qr });
      careChanged();
    } catch (e: any) {
      setError(e?.code === 'too-many-caregivers' || e?.code === 'too-many' ? tt('careErr_too-many') : t('errorOccurred'));
    } finally { setBusy(false); }
  };

  const cancelCode = async () => {
    await api('/api/me/caregivers/invite', { method: 'DELETE' }).catch(() => {});
    setInvite(null);
  };

  const remove = async (r: Row) => {
    if (!confirm(tt('careRemoveConfirm').replace('{name}', r.name))) return;
    try { await api(`/api/me/caregivers/${r.linkId}`, { method: 'DELETE' }); }
    catch { setError(t('errorOccurred')); }
    load();
  };

  const copy = async () => {
    if (!invite) return;
    try { await navigator.clipboard.writeText(careLinkUrl(invite.code)); setCopied(true); setTimeout(() => setCopied(false), 2000); }
    catch { /* clipboard blocked — the code is on screen anyway */ }
  };

  // A relative who connected while the code was on screen shows up without reopening.
  useEffect(() => {
    if (!invite) return;
    const id = setInterval(load, 5000);
    return () => clearInterval(id);
  }, [invite, load]);

  const time = (ms: number) => new Date(ms).toLocaleTimeString(language === 'ru' ? 'ru-RU' : 'en-GB', { hour: '2-digit', minute: '2-digit' });
  const day = (ms: number) => new Date(ms).toDateString() === new Date().toDateString() ? time(ms) : `${longDate(ms, language)} ${time(ms)}`;

  return (
    <div className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center p-0 sm:p-4">
      <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} className="absolute inset-0 bg-black/50 backdrop-blur-sm" />
      <motion.div initial={{ y: 40, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 40, opacity: 0 }}
        role="dialog" aria-modal="true" aria-labelledby="family-title"
        className="relative w-full sm:max-w-lg max-h-[92vh] overflow-y-auto bg-white dark:bg-[#12151C] rounded-t-[32px] sm:rounded-[32px] p-6 sm:p-8 shadow-2xl" data-lenis-prevent>
        <div className="flex items-center justify-between mb-2">
          <h3 id="family-title" className="text-2xl font-black text-zinc-900 dark:text-white flex items-center gap-2.5">
            <span className="w-10 h-10 rounded-2xl bg-violet-500/15 flex items-center justify-center"><Users className="w-5 h-5 text-violet-600 dark:text-violet-300" /></span>
            {tt('careFamilyBtn')}
          </h3>
          <button onClick={onClose} className="p-2 rounded-full bg-zinc-100 dark:bg-white/10" aria-label={t('close')}><X className="w-5 h-5" /></button>
        </div>
        <p className="text-[14px] text-zinc-600 dark:text-zinc-300 font-medium leading-relaxed">{tt('careFamilyDesc')}</p>
        <p className="mt-3 p-3 rounded-2xl bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 text-[13px] font-semibold flex gap-2">
          <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />{tt('carePrivacyPatient')}
        </p>

        {/* ---- code + QR ---- */}
        {invite ? (
          <div className="mt-5 p-5 rounded-[24px] border-2 border-violet-500/30 bg-violet-500/5 text-center" data-testid="care-invite">
            <p className="font-black text-zinc-900 dark:text-white">{tt('careCodeTitle')}</p>
            <p className="mt-3 font-mono font-black text-[40px] tracking-[0.18em] text-violet-700 dark:text-violet-300 select-all" data-testid="care-code">
              {invite.code.slice(0, 3)} {invite.code.slice(3)}
            </p>
            <img src={invite.qr} alt="QR" className="mx-auto mt-3 w-44 h-44 rounded-2xl bg-white p-2 border border-zinc-200" />
            <p className="mt-3 text-[12px] font-bold text-zinc-500">{tt('careCodeExpires').replace('{time}', day(invite.expiresAt))}</p>
            <p className="mt-2 text-[13px] text-zinc-600 dark:text-zinc-300 leading-relaxed">{tt('careCodeHint')}</p>
            <div className="mt-4 flex gap-2 justify-center flex-wrap">
              <button onClick={copy} className="px-4 py-2.5 rounded-full bg-violet-600 hover:bg-violet-700 text-white text-sm font-bold flex items-center gap-1.5">
                {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}{copied ? tt('careCopied') : tt('careCopyLink')}
              </button>
              <button onClick={cancelCode} className="px-4 py-2.5 rounded-full bg-zinc-100 dark:bg-white/10 text-zinc-700 dark:text-zinc-200 text-sm font-bold">{tt('careCodeCancel')}</button>
            </div>
          </div>
        ) : (
          <button onClick={makeCode} disabled={busy}
            className="mt-5 w-full py-4 rounded-[20px] bg-gradient-to-r from-violet-600 to-fuchsia-500 text-white font-black flex items-center justify-center gap-2 shadow-lg shadow-violet-500/25 disabled:opacity-60">
            {busy ? <span className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" /> : <UserPlus className="w-5 h-5" />}
            {tt('careAddBtn')}
          </button>
        )}
        {error && <p className="mt-3 text-sm font-bold text-red-600" role="alert">{error}</p>}

        {/* ---- connected relatives ---- */}
        <div className="mt-6 space-y-2.5" data-testid="care-list">
          {rows === null ? (
            <div className="h-16 rounded-2xl bg-zinc-100 dark:bg-white/5 animate-pulse" />
          ) : rows.length === 0 ? (
            <p className="text-center text-zinc-500 font-bold py-4">{tt('careNone')}</p>
          ) : rows.map(r => (
            <div key={r.linkId} className="flex items-center gap-3 p-3.5 rounded-2xl bg-zinc-50 dark:bg-white/5 border border-black/5 dark:border-white/10">
              <div className="w-11 h-11 shrink-0 rounded-2xl bg-gradient-to-br from-violet-500 to-fuchsia-500 text-white font-black flex items-center justify-center">{r.name.slice(0, 1).toUpperCase()}</div>
              <div className="min-w-0 flex-1">
                <p className="font-black text-zinc-900 dark:text-white truncate">{r.name} <span className="font-bold text-zinc-500">· {tt('careRel_' + r.relation)}</span></p>
                <p className="text-[12px] text-zinc-500 font-medium">
                  <Phone className="inline w-3 h-3 mr-1 -mt-0.5" />{fmtPhone(r.phone)} · {tt('careSince').replace('{date}', longDate(r.createdAt, language))}
                </p>
              </div>
              <button onClick={() => remove(r)} aria-label={tt('careRemove')} title={tt('careRemove')}
                className="shrink-0 w-10 h-10 rounded-xl bg-red-500/10 hover:bg-red-500/20 text-red-600 dark:text-red-400 flex items-center justify-center">
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
      </motion.div>
    </div>
  );
}
