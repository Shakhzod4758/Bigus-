// Shared bits of the relative's app (Yaqinlar nazorati).
import React from 'react';
import { CheckCircle2, Clock, XCircle, MinusCircle } from 'lucide-react';
import { ApiError } from '../../lib/api';
import { type CareStatus } from '../../lib/care';
import { translations } from '../../lib/i18n';
import { useLanguage } from '../../contexts/LanguageContext';

export type CareSummary = {
  id: string; firstName: string; lastName: string; fatherName: string; relation: string; linkedAt: number; lastSeenAt: number | null;
  today: { status: CareStatus; taken: number; total: number; missed: number; due: number; next: string | null };
  week: number | null; streak: number; unread: number;
};

// Translation for keys built at run time ("careSt_" + status ...).
export function useT() {
  const { t, language, setLanguage } = useLanguage();
  const tt = (k: string) => (t as (k: string) => string)(k);
  const errText = (e: unknown) => {
    const code = e instanceof ApiError ? e.code : '';
    return ('careErr_' + code) in translations ? tt('careErr_' + code) : tt('errorOccurred');
  };
  return { tt, language, setLanguage, errText };
}

export const STATUS_UI: Record<CareStatus, { icon: React.ElementType; solid: string; soft: string; text: string }> = {
  missed: { icon: XCircle, solid: 'bg-red-500', soft: 'bg-red-500/10 border-red-500/30', text: 'text-red-600 dark:text-red-400' },
  due: { icon: Clock, solid: 'bg-amber-500', soft: 'bg-amber-500/10 border-amber-500/30', text: 'text-amber-600 dark:text-amber-400' },
  ok: { icon: CheckCircle2, solid: 'bg-emerald-500', soft: 'bg-emerald-500/10 border-emerald-500/30', text: 'text-emerald-600 dark:text-emerald-400' },
  none: { icon: MinusCircle, solid: 'bg-zinc-400', soft: 'bg-zinc-500/10 border-zinc-400/30', text: 'text-zinc-500 dark:text-zinc-400' },
};

