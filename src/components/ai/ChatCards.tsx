/**
 * Cards under a BIGUS AI reply (server/ai-actions.ts ChatCard):
 *   ❓ proposal with big "Ha / Yo'q"   ✅ dose marked   📨 sent to the doctor   🚫 cancelled
 *   💊 pharmacies + "Xaritada ochish"   ⏰ next dose    🚑 call 103 (red flags)
 */
import React from 'react';
import { CheckCircle2, Send, XCircle, Pill, Clock, PhoneCall, MapPin, AlertTriangle } from 'lucide-react';
import { cn } from '../../lib/utils';

type T = (k: string) => string;
const fmtSum = (n: number | null) => n == null ? null : `${Math.round(n).toLocaleString('ru-RU').replace(/,/g, ' ')} so'm`;

export default function ChatCards({ cards, t, busyId, onConfirm, onCancel, onOpenMap }: {
  cards: any[]; t: T; busyId?: string | null;
  onConfirm: (actionId: string) => void; onCancel: (actionId: string) => void; onOpenMap: (query: string) => void;
}) {
  if (!cards?.length) return null;
  return (
    <div className="mt-2 space-y-2 w-full max-w-[420px]" data-testid="ai-cards">
      {cards.map((c, i) => <React.Fragment key={i}>{renderCard(c)}</React.Fragment>)}
    </div>
  );

  function renderCard(c: any) {
    if (c.type === 'emergency') return (
      <div className="rounded-[22px] border-2 border-red-500 bg-red-50 dark:bg-red-500/15 p-4" data-card="emergency" role="alert">
        <p className="font-black text-red-700 dark:text-red-300 text-[16px] flex items-center gap-2"><AlertTriangle className="w-5 h-5 shrink-0" />{t('aiEmergencyTitle')}</p>
        <p className="mt-1 text-[13px] text-red-800/80 dark:text-red-200/80 font-medium">{t('aiEmergencyDesc')}</p>
        <a href="tel:103" className="mt-3 h-12 rounded-2xl bg-red-600 hover:bg-red-700 text-white font-black text-[16px] flex items-center justify-center gap-2">
          <PhoneCall className="w-5 h-5" />{t('aiEmergencyCall')}
        </a>
      </div>
    );
    if (c.type === 'confirm') {
      const busy = busyId === c.actionId;
      return (
        <div className="rounded-[22px] border-2 border-cyan-500/50 bg-white dark:bg-white/10 p-4 shadow-sm" data-card="confirm" data-kind={c.kind}>
          {c.kind === 'mark_dose' ? (
            <p className="font-black text-[16px] text-zinc-900 dark:text-white flex items-start gap-2">
              <Pill className="w-5 h-5 shrink-0 mt-0.5 text-cyan-600" />
              <span>{t('aiActDoseQ').replace('{med}', c.med).replace('{time}', c.time)}{c.dosage && <span className="block text-[13px] font-bold text-zinc-500">{c.dosage}</span>}</span>
            </p>
          ) : (
            <div>
              <p className="font-black text-[16px] text-zinc-900 dark:text-white flex items-center gap-2"><Send className="w-5 h-5 text-cyan-600" />{t('aiActMsgQ')}</p>
              <p className="mt-1.5 p-2.5 rounded-xl bg-zinc-100 dark:bg-white/5 text-[14px] text-zinc-800 dark:text-zinc-100 font-medium">«{c.text}»</p>
              <span className={cn('inline-block mt-1.5 px-2 py-0.5 rounded-lg text-[11px] font-black',
                c.severity === 'severe' ? 'bg-red-500/15 text-red-700 dark:text-red-300' : c.severity === 'moderate' ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300' : 'bg-zinc-500/10 text-zinc-600 dark:text-zinc-300')}>{t('aiSev_' + c.severity)}</span>
            </div>
          )}
          <div className="mt-3 grid grid-cols-2 gap-2">
            <button onClick={() => onCancel(c.actionId)} disabled={busy} data-testid="ai-no"
              className="h-12 rounded-2xl bg-zinc-100 dark:bg-white/10 text-zinc-800 dark:text-white font-bold text-[16px] disabled:opacity-50">{t('aiActNo')}</button>
            <button onClick={() => onConfirm(c.actionId)} disabled={busy} data-testid="ai-yes"
              className="h-12 rounded-2xl bg-gradient-to-r from-cyan-500 to-blue-600 text-white font-black text-[17px] shadow-lg shadow-cyan-500/25 disabled:opacity-50 flex items-center justify-center">
              {busy ? <span className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" /> : t('aiActYes')}
            </button>
          </div>
        </div>
      );
    }
    if (c.type === 'done') return (
      <div className={cn('rounded-[18px] px-4 py-3 font-black text-[15px] flex items-center gap-2', c.kind === 'mark_dose' ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' : 'bg-blue-500/15 text-blue-700 dark:text-blue-300')} data-card="done" data-kind={c.kind}>
        {c.kind === 'mark_dose' ? <><CheckCircle2 className="w-5 h-5" />{t('aiActDoseDone').replace('{med}', c.med).replace('{time}', c.time)} <span className="ml-auto text-[18px]">{c.method === 'voice' ? '🎤' : '💬'}</span></>
          : <><Send className="w-5 h-5" />{t('aiActMsgDone')}</>}
      </div>
    );
    if (c.type === 'cancelled') return (
      <div className="rounded-[18px] px-4 py-2.5 bg-zinc-500/10 text-zinc-500 font-bold text-[14px] flex items-center gap-2" data-card="cancelled"><XCircle className="w-4 h-4" />{t('aiActCancelled')}</div>
    );
    if (c.type === 'pharmacies') return (
      <div className="rounded-[22px] border border-emerald-500/30 bg-white dark:bg-white/10 p-4" data-card="pharmacies">
        <p className="font-black text-[15px] text-emerald-700 dark:text-emerald-300 flex items-center gap-2">💊 {t('aiPharmTitle').replace('{n}', String(c.total))}</p>
        <ul className="mt-2 space-y-1.5">
          {c.items.map((x: any, k: number) => (
            <li key={k} className="text-[13px] text-zinc-700 dark:text-zinc-200">
              <span className="font-bold">{x.name}</span> · <span className="font-black text-emerald-700 dark:text-emerald-300">{fmtSum(x.priceUZS) || t('aiPharmNoPrice')}</span>
              {x.where && <span className="block text-[12px] text-zinc-500 truncate">{x.where}</span>}
            </li>
          ))}
        </ul>
        <button onClick={() => onOpenMap(c.query)} className="mt-3 w-full h-11 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-black flex items-center justify-center gap-2">
          <MapPin className="w-4 h-4" />{t('aiPharmOpen')}
        </button>
      </div>
    );
    if (c.type === 'next_dose' && c.items?.length) return (
      <div className="rounded-[22px] border border-cyan-500/30 bg-white dark:bg-white/10 p-4" data-card="next_dose">
        <p className="font-black text-[15px] text-cyan-700 dark:text-cyan-300 flex items-center gap-2"><Clock className="w-4 h-4" />{t('aiNextTitle')}</p>
        <ul className="mt-2 space-y-1.5">
          {c.items.map((x: any, k: number) => (
            <li key={k} className="flex items-center gap-3 text-[14px]">
              <span className={cn('font-black tabular-nums text-[17px] w-14', x.late ? 'text-red-600' : 'text-zinc-900 dark:text-white')}>{x.time}</span>
              <span className="font-bold text-zinc-800 dark:text-zinc-100 min-w-0 truncate">{x.med}{x.dosage && <span className="text-zinc-500 font-semibold"> · {x.dosage}</span>}</span>
              <span className={cn('ml-auto shrink-0 text-[11px] font-black px-2 py-0.5 rounded-lg', x.late ? 'bg-red-500/15 text-red-600' : 'bg-zinc-500/10 text-zinc-500')}>
                {x.late ? t('aiNextLate') : t(x.day === 'tomorrow' ? 'aiNextTomorrow' : 'aiNextToday')}
              </span>
            </li>
          ))}
        </ul>
      </div>
    );
    return null;
  }
}
