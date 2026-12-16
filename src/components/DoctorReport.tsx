/**
 * "Shifokor uchun hisobot": a one-page treatment report the patient shows (or prints / saves
 * as PDF) at the doctor's visit — per medicine: schedule, course progress, doses taken,
 * adherence, camera-confirmed share and a 14-day calendar; plus side-effect messages.
 * Built only from the patient's own BIGUS data.
 */
import React, { useEffect } from 'react';
import { motion } from 'motion/react';
import { X, Printer, ScanFace, Check, Minus } from 'lucide-react';
import { pillsPerDay, dayIndexFor, takenOn, computeAdherence, courseDate } from '../lib/adherence';
import { cn, longDate } from '../lib/utils';

type T = (k: any) => string;

// `now` (optional): the clock to build the report on. Yaqinlar nazorati passes the patient's
// wall-clock time (Asia/Tashkent), so a relative in another time zone sees the same days.
export default function DoctorReport({ user, meds, reports, t, language, onClose, now }: { user: any; meds: any[]; reports: any[]; t: T; language: string; onClose: () => void; now?: Date }) {
  const at = now ?? new Date();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const shown = meds.filter(m => dayIndexFor(m, at) >= 0);
  const all = computeAdherence(shown, at).rate;
  const taken = (m: any) => (m.history || []).filter((h: any) => h.action === 'taken');
  const cam = shown.flatMap(taken).filter((h: any) => h.method).length
    ? Math.round(shown.flatMap(taken).filter((h: any) => h.method === 'camera').length / shown.flatMap(taken).filter((h: any) => h.method).length * 100) : null;

  return (
    <div className="fixed inset-0 z-[80] flex items-start sm:items-center justify-center bg-black/60 backdrop-blur-sm p-0 sm:p-4 overflow-y-auto" onClick={onClose} data-lenis-prevent>
      <motion.div initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} onClick={e => e.stopPropagation()}
        id="doctor-report" className="relative w-full sm:max-w-3xl bg-white text-zinc-900 sm:rounded-[28px] shadow-2xl my-0 sm:my-6">
        <div className="no-print sticky top-0 z-10 flex items-center justify-between gap-2 px-4 sm:px-6 py-3 bg-white/90 backdrop-blur border-b border-zinc-100 sm:rounded-t-[28px]">
          <p className="font-black text-zinc-900">{t('docReportTitle')}</p>
          <div className="flex gap-2">
            <button onClick={() => window.print()} className="px-4 py-2 rounded-full bg-gradient-to-r from-blue-600 to-cyan-500 text-white text-sm font-bold flex items-center gap-1.5"><Printer className="w-4 h-4" />{t('reportPrint')}</button>
            <button onClick={onClose} aria-label={t('close')} className="w-9 h-9 rounded-full bg-zinc-100 hover:bg-zinc-200 flex items-center justify-center"><X className="w-4 h-4" /></button>
          </div>
        </div>

        <div className="p-5 sm:p-8 space-y-6">
          {/* header */}
          <div className="flex flex-wrap items-start justify-between gap-4 border-b-2 border-zinc-900 pb-4">
            <div>
              <p className="text-[11px] font-black tracking-[0.2em] text-cyan-600 uppercase">BIGUS · {t('docReportTitle')}</p>
              <h2 className="text-[24px] sm:text-[28px] font-black leading-tight mt-1">{user?.fullName}</h2>
              <p className="text-sm text-zinc-500 font-medium">{t('reportBorn')}: {user?.birthDate} · {t('reportDate')}: {longDate(at, language)}</p>
            </div>
            <div className="flex gap-3">
              <div className="text-center px-4 py-2 rounded-2xl bg-zinc-50 border border-zinc-200">
                <p className="text-[10px] font-black uppercase text-zinc-500">{t('reportAdherence')}</p>
                <p className={cn('text-[26px] font-black', all === null ? 'text-zinc-400' : all >= 80 ? 'text-emerald-600' : all >= 60 ? 'text-amber-600' : 'text-red-600')}>{all === null ? '—' : `${all}%`}</p>
              </div>
              <div className="text-center px-4 py-2 rounded-2xl bg-zinc-50 border border-zinc-200">
                <p className="text-[10px] font-black uppercase text-zinc-500 flex items-center gap-1 justify-center"><ScanFace className="w-3 h-3" />{t('reportCamera')}</p>
                <p className="text-[26px] font-black text-zinc-900">{cam === null ? '—' : `${cam}%`}</p>
              </div>
            </div>
          </div>

          {/* medicines */}
          {shown.length === 0 ? <p className="text-zinc-500 font-bold">{t('reportNoMeds')}</p> : shown.map(m => {
            const idx = Math.min(dayIndexFor(m, at), m.durationDays - 1), ppd = pillsPerDay(m);
            const sum = computeAdherence([m], at);
            const rate = sum.rate;
            const days = Array.from({ length: 14 }, (_, k) => idx - 13 + k).filter(i => i >= 0);
            return (
              <div key={m.id} className="break-inside-avoid rounded-2xl border border-zinc-200 p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="text-[18px] font-black">{m.customName}{m.dosage ? <span className="text-zinc-500 font-bold"> · {m.dosage}</span> : null}{m.status === 'stopped' && <span className="ml-2 text-[11px] font-black text-zinc-500 uppercase">({t('reportStopped')})</span>}</p>
                    <p className="text-[13px] text-zinc-600 font-medium"> {t(m.frequencyKey === 'fourTimesDaily' ? 'fourDaily' : m.frequencyKey)} · {m.scheduledTimes.join(', ')} · {t('reportCourse').replace('{d}', String(Math.min(dayIndexFor(m, at) + 1, m.durationDays))).replace('{n}', String(m.durationDays))}</p>
                    {m.instructions && <p className="text-[12px] text-zinc-500 mt-0.5">{t('reportInstr')}: {m.instructions}</p>}
                    {/* doses a relative gave ("Ichirdim") are shown apart from the patient's own */}
                    {(() => { const n = (m.history || []).filter((h: any) => h.action === 'taken' && h.method === 'caregiver').length;
                      return n > 0 ? <p className="text-[12px] text-violet-700 font-bold mt-0.5">{t('reportCaregiverGiven').replace('{n}', String(n))}</p> : null; })()}
                    {(() => { const h = (m.history || []).filter((x: any) => x.action === 'taken');
                      const v = h.filter((x: any) => x.method === 'voice').length, c = h.filter((x: any) => x.method === 'chat').length;
                      return v + c > 0 ? <p className="text-[12px] text-sky-700 font-bold mt-0.5">{t('reportAiGiven').replace('{v}', String(v)).replace('{c}', String(c))}</p> : null; })()}
                  </div>
                  <div className="text-right">
                    <p className={cn('text-[22px] font-black', rate === null ? 'text-zinc-400' : rate >= 80 ? 'text-emerald-600' : rate >= 60 ? 'text-amber-600' : 'text-red-600')}>{rate === null ? '—' : `${rate}%`}</p>
                    <p className="text-[11px] text-zinc-500 font-bold">{t('reportTaken').replace('{a}', String(sum.taken)).replace('{b}', String(sum.expected))}</p>
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap gap-1">
                  {days.map(i => {
                    const n = takenOn(m, i), full = n >= ppd, d = courseDate(m, i);
                    return (
                      <div key={i} title={d ? d.toLocaleDateString() : ''} className={cn('w-8 h-9 rounded-lg flex flex-col items-center justify-center text-[10px] font-black border',
                        full ? 'bg-emerald-500 border-emerald-500 text-white' : n > 0 ? 'bg-amber-100 border-amber-300 text-amber-700' : 'bg-red-50 border-red-200 text-red-500')}>
                        <span className="opacity-80">{d ? d.getDate() : i + 1}</span>
                        {full ? <Check className="w-3 h-3" /> : n > 0 ? <span>{n}/{ppd}</span> : <Minus className="w-3 h-3" />}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
          <div className="flex flex-wrap gap-4 text-[11px] text-zinc-500 font-bold">
            <span className="flex items-center gap-1.5"><span className="w-3 h-3 rounded bg-emerald-500" />{t('reportLegendFull')}</span>
            <span className="flex items-center gap-1.5"><span className="w-3 h-3 rounded bg-amber-100 border border-amber-300" />{t('reportLegendPart')}</span>
            <span className="flex items-center gap-1.5"><span className="w-3 h-3 rounded bg-red-50 border border-red-200" />{t('reportLegendMiss')}</span>
          </div>

          {/* messages to the doctor */}
          {reports.length > 0 && (
            <div className="break-inside-avoid">
              <p className="text-[15px] font-black mb-2">{t('reportMessages')}</p>
              <div className="space-y-2">
                {reports.slice(0, 6).map((r: any) => (
                  <div key={r.id} className="rounded-xl bg-zinc-50 border border-zinc-200 p-3 text-[13px]">
                    <p className="font-bold">{longDate(r.createdAt, language)} · {r.text}</p>
                    {r.doctorReply && <p className="text-zinc-600 mt-1">↳ {r.doctorReply}</p>}
                  </div>
                ))}
              </div>
            </div>
          )}
          <p className="text-[10px] text-zinc-400 border-t border-zinc-100 pt-3">{t('reportFooter')}</p>
        </div>
      </motion.div>
    </div>
  );
}
