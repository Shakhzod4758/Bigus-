/**
 * Admin panel → patient → "Nazoratchilar": the relatives who follow this patient (Yaqinlar nazorati),
 * what each of them did in the last 7 days, a button to end a relative's access, and the journal
 * (connected, disconnected, «Ichirdim», «Eslatish»). Data: GET /api/admin/patients/:id/caregivers.
 */
import React, { useEffect, useState } from 'react';
import { HeartHandshake, UserMinus, History } from 'lucide-react';
import { api, poll } from '../../lib/api';
import { Card, Btn, Empty, errText, fmtDate, fmtDateTime, relTime } from './ui';
import { cn } from '../../lib/utils';

const REL: Record<string, string> = { daughter: 'qizi', son: "o'g'li", spouse: "turmush o'rtog'i", other: 'boshqa yaqini' };
export const CARE_ACTIONS: Record<string, { label: string; icon: string }> = {
  'care-link': { label: 'Ulandi', icon: '🔗' },
  'care-unlink': { label: 'Ulanish uzildi', icon: '⛔' },
  'care-dose': { label: '«Ichirdim» — yaqini dozani berdi', icon: '👪' },
  'care-nudge': { label: '«Eslatish» — yaqini eslatdi', icon: '🔔' },
};

type Caregiver = {
  linkId: string; caregiverId: string; name: string; phone: string; relation: string; linkedAt: number;
  lastSeenAt: number | null; telegramLinked: boolean; nudges7d: number; nudgesSeen7d: number; gave7d: number;
};
type Data = { caregivers: Caregiver[]; journal: { id: number; action: string; details: string; who: string | null; createdAt: number }[]; inviteExpiresAt: number | null };

export default function CaregiversCard({ patientId, patientName }: { patientId: string; patientName: string }) {
  const [d, setD] = useState<Data | null>(null);
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const load = () => api<Data>(`/api/admin/patients/${patientId}/caregivers`).then(setD).catch(() => setD(x => x ?? { caregivers: [], journal: [], inviteExpiresAt: null }));
  useEffect(() => { setD(null); load(); return poll(load, 20_000); }, [patientId]);

  const revoke = async (c: Caregiver) => {
    if (!confirm(`${c.name} (${REL[c.relation] || c.relation}) endi ${patientName}ning dorilarini ko'ra olmaydi. Ulanishni bekor qilasizmi?\n\nBemor xohlasa, yangi kod bilan qayta ulay oladi.`)) return;
    setBusy(c.linkId);
    try { await api(`/api/admin/patients/${patientId}/caregivers/${c.linkId}`, { method: 'DELETE' }); await load(); }
    catch (e) { alert(errText(e)); }
    finally { setBusy(null); }
  };

  const journal = d ? (all ? d.journal : d.journal.slice(0, 6)) : [];
  return (
    <Card data-testid="admin-caregivers">
      <h3 className="font-black text-white mb-1 flex items-center gap-2"><HeartHandshake className="w-4 h-4 text-violet-400" /> Nazoratchilar {d ? `(${d.caregivers.length})` : ''}</h3>
      <p className="text-[11px] text-zinc-500 mb-3">Bemor roziligi bilan dorini kuzatayotgan yaqinlari. Ular shifokor eslatmasi va bemor xabarlarini ko'rmaydi.</p>

      {!d ? <div className="h-20 rounded-2xl bg-white/5 animate-pulse" /> : d.caregivers.length === 0 ? (
        <Empty>Hali hech kim ulanmagan{d.inviteExpiresAt ? ` · bemorda faol kod bor (${fmtDateTime(d.inviteExpiresAt)} gacha)` : ''}</Empty>
      ) : (
        <ul className="space-y-2.5">
          {d.caregivers.map(c => (
            <li key={c.linkId} className="p-3.5 rounded-2xl bg-white/5 border border-white/5" data-testid="admin-caregiver">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-black text-white break-words leading-tight">{c.name}</p>
                  <p className="text-violet-300 font-bold text-[12px] mb-0.5" data-testid="admin-caregiver-relation">{REL[c.relation] || c.relation}</p>
                  <p className="text-[12px] text-zinc-400 font-bold">{c.phone}{c.telegramLinked ? ' · Telegram ✅' : ''}</p>
                  <p className="text-[11px] text-zinc-500 mt-0.5">Ulangan: {fmtDate(c.linkedAt)} · oxirgi faollik: {relTime(c.lastSeenAt)}</p>
                </div>
                <Btn variant="danger" className="shrink-0 !px-3 !py-2 text-xs" disabled={busy === c.linkId} onClick={() => revoke(c)} data-testid="admin-caregiver-revoke">
                  <UserMinus className="w-4 h-4" /> Bekor qilish
                </Btn>
              </div>
              <div className="flex flex-wrap gap-1.5 mt-2.5 text-[11px] font-bold">
                <span className="px-2 py-1 rounded-md bg-white/5 text-zinc-300" title="Oxirgi 7 kunda yaqini o'zi bergan dozalar">👪 Ichirdi: {c.gave7d}</span>
                <span className="px-2 py-1 rounded-md bg-white/5 text-zinc-300" title="Oxirgi 7 kunda yuborilgan eslatmalar (bemor ko'rgani)">🔔 Eslatdi: {c.nudges7d}{c.nudges7d ? ` (ko'rildi ${c.nudgesSeen7d})` : ''}</span>
                <span className="px-2 py-1 rounded-md text-zinc-500">7 kun</span>
              </div>
            </li>
          ))}
        </ul>
      )}

      <h4 className="mt-5 mb-2 text-[13px] font-black text-zinc-300 flex items-center gap-1.5"><History className="w-4 h-4 text-zinc-500" /> Jurnal</h4>
      {!d ? null : d.journal.length === 0 ? <p className="text-[12px] text-zinc-500 font-bold">Hali yozuv yo'q</p> : (
        <>
          <ul className="space-y-1.5" data-testid="admin-care-journal">
            {journal.map(j => {
              const a = CARE_ACTIONS[j.action];
              return (
                <li key={j.id} data-action={j.action} className={cn('flex gap-2.5 p-2.5 rounded-xl bg-white/[0.03] text-[12px]', j.action === 'care-unlink' && 'bg-red-500/5')}>
                  <span aria-hidden>{a?.icon || '•'}</span>
                  <div className="min-w-0">
                    <p className="text-zinc-200 font-bold">{a?.label || j.action}</p>
                    <p className="text-zinc-400 break-words">{j.details}</p>
                    <p className="text-zinc-600 text-[11px]">{fmtDateTime(j.createdAt)}{j.who ? ` · ${j.who}` : ''}</p>
                  </div>
                </li>
              );
            })}
          </ul>
          {d.journal.length > 6 && <button onClick={() => setAll(!all)} className="mt-2 text-[12px] font-bold text-cyan-300">{all ? 'Kamroq' : `Yana ${d.journal.length - 6} ta`}</button>}
        </>
      )}
    </Card>
  );
}
