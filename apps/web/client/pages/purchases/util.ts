import { useEffect, useState } from 'react';

export const newKey = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `k-${Date.now()}-${Math.random().toString(16).slice(2)}`);
export const cleanTrn = (s: string) => s.replace(/[\s-]/g, '');
export const trnOk = (s: string) => cleanTrn(s) === '' || /^\d{15}$/.test(cleanTrn(s));

export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Where to open a purchase document. Expenses live under /expenses so the sidebar highlights correctly. */
export const docPath = (kind: string, id: string) => (kind === 'EXPENSE' ? `/expenses/${id}` : `/purchases/${id}`);

export const KIND_LABEL: Record<string, string> = { BILL: 'Supplier bill', DEBIT_NOTE: 'Debit note', EXPENSE: 'Expense' };
export const METHOD_LABEL: Record<string, string> = { bank_transfer: 'Bank transfer', cheque: 'Cheque', cash: 'Cash', card: 'Card' };
