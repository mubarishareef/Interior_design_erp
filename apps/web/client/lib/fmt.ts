/** Money is whole fils on the wire (1 AED = 100 fils). Everything shown to people is AED with 2 decimals. */
export function aed(fils: number | null | undefined, o: { parens?: boolean; blank?: boolean } = {}): string {
  if (fils === null || fils === undefined) return '';
  if (fils === 0 && o.blank) return '';
  const neg = fils < 0;
  const abs = Math.abs(fils);
  const s = `${Math.floor(abs / 100).toLocaleString('en-US')}.${String(abs % 100).padStart(2, '0')}`;
  if (!neg) return s;
  return o.parens ? `(${s})` : `-${s}`;
}

/** "1,234.5" -> 123450 fils. Returns null for empty, NaN for garbage. */
export function parseAed(input: string): number | null {
  const t = input.replace(/[,\s]/g, '');
  if (t === '') return null;
  if (!/^-?\d*\.?\d{0,2}$/.test(t) || t === '-' || t === '.') return NaN;
  return Math.round(Number(t) * 100 + (Number(t) < 0 ? -1e-9 : 1e-9));
}

export const pad2 = (n: number) => String(n).padStart(2, '0');
export const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};
export const addDays = (s: string, n: number) => {
  const d = new Date(`${s}T00:00:00`);
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};
export const monthStart = (s = todayStr()) => `${s.slice(0, 7)}-01`;
export const monthEnd = (s = todayStr()) => {
  const [y, m] = s.split('-').map(Number);
  return `${y}-${pad2(m)}-${pad2(new Date(y, m, 0).getDate())}`;
};
export const yearStart = (s = todayStr()) => `${s.slice(0, 4)}-01-01`;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function fmtDate(s: string | null | undefined): string {
  if (!s) return '';
  const [y, m, d] = s.slice(0, 10).split('-').map(Number);
  return `${pad2(d)}\u00A0${MONTHS[m - 1]}\u00A0${y}`;
}
export function fmtMonth(period: string): string {
  const [y, m] = period.split('-').map(Number);
  return `${MONTHS[m - 1]} ${y}`;
}
export const daysUntil = (s: string | null | undefined) => (s ? Math.round((new Date(`${s.slice(0, 10)}T00:00:00`).getTime() - new Date(`${todayStr()}T00:00:00`).getTime()) / 86400000) : null);

export const titleCase = (s: string) => s.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

/** CSV download. Cells that start with = + - @ are prefixed so a spreadsheet can never run them as a formula. */
export function downloadCsv(filename: string, rows: (string | number | null | undefined)[][]) {
  const cell = (v: string | number | null | undefined) => {
    if (v === null || v === undefined) return '';
    let s = String(v);
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const blob = new Blob(['﻿' + rows.map((r) => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** fils -> plain AED number for CSV exports (so spreadsheets can sum it). */
export const aedNum = (fils: number | null | undefined) => (fils === null || fils === undefined ? '' : (fils / 100).toFixed(2));
