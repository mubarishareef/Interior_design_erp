import { useCallback, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '../../lib/api';
import { addDays, aed, downloadCsv, fmtDate, monthEnd, monthStart, pad2, todayStr, yearStart } from '../../lib/fmt';
import { Badge, Button, DateInput, Field, PageHeader } from '../../ui/kit';

export const REPORT_TREATMENT: Record<string, string> = {
  standard: 'Standard rated', zero: 'Zero-rated', exempt: 'Exempt', oos: 'Out of scope', unregistered: 'Supplier not registered',
  disbursement: 'Disbursement', 'reverse-charge': 'Reverse charge', blocked: 'Non-recoverable VAT',
};
export const treatmentTone = (t: string) => (t === 'standard' || t === 'reverse-charge' ? 'blue' : t === 'unregistered' || t === 'oos' ? 'yellow' : t === 'disbursement' ? 'accent' : 'neutral') as 'blue' | 'yellow' | 'accent' | 'neutral';

export const neg = (v: number) => aed(v, { parens: true });

/** A report period (or as-of date) that lives in the URL, so a refresh or a shared link keeps it. */
export function useReportRange(defaults: { from?: () => string; to?: () => string } = {}) {
  const [sp, setSp] = useSearchParams();
  const from = sp.get('from') ?? (defaults.from ? defaults.from() : yearStart());
  const to = sp.get('to') ?? (defaults.to ? defaults.to() : todayStr());
  const asOf = sp.get('asOf') ?? todayStr();
  const set = useCallback((patch: Record<string, string | undefined>) => {
    setSp((prev) => {
      const n = new URLSearchParams(prev);
      for (const [k, v] of Object.entries(patch)) { if (v) n.set(k, v); else n.delete(k); }
      return n;
    }, { replace: true });
  }, [setSp]);
  const get = (k: string) => sp.get(k) ?? undefined;
  return { from, to, asOf, set, get };
}
export type RangeState = ReturnType<typeof useReportRange>;

function presets(): { id: string; label: string; from: string; to: string }[] {
  const t = todayStr();
  const [y, m] = t.split('-').map(Number);
  const lastEnd = addDays(monthStart(t), -1);
  const q0 = Math.floor((m - 1) / 3) * 3 + 1;
  return [
    { id: 'month', label: 'This month', from: monthStart(t), to: monthEnd(t) },
    { id: 'last', label: 'Last month', from: monthStart(lastEnd), to: lastEnd },
    { id: 'quarter', label: 'This quarter', from: `${y}-${pad2(q0)}-01`, to: monthEnd(`${y}-${pad2(q0 + 2)}-01`) },
    { id: 'year', label: 'This year', from: `${y}-01-01`, to: `${y}-12-31` },
  ];
}

export function usePeriodLabel(from: string, to: string) { return `${fmtDate(from)} to ${fmtDate(to)}`; }

/** Common frame for every report: title, period controls, print / CSV, and a header that only appears on paper. */
export function ReportShell({ title, sub, r, mode, extra, csv, csvName, children, crumbLabel }: {
  title: string; sub?: ReactNode; r: RangeState; mode: 'range' | 'asof' | 'none'; extra?: ReactNode;
  csv?: () => (string | number | null | undefined)[][]; csvName: string; children: ReactNode; crumbLabel?: string;
}) {
  const company = useQuery<any>('/api/company');
  const ps = presets();
  const active = mode === 'range' ? ps.find((p) => p.from === r.from && p.to === r.to)?.id ?? 'custom' : '';
  const periodText = mode === 'range' ? `${fmtDate(r.from)} to ${fmtDate(r.to)}` : mode === 'asof' ? `As at ${fmtDate(r.asOf)}` : '';
  return (
    <div className="page rep">
      <PageHeader
        crumbs={[{ to: '/reports', label: 'Reports' }, { label: crumbLabel ?? title }]}
        title={title}
        sub={<>{company.data?.name}{periodText && <> · {periodText}</>}{sub && <> · {sub}</>}</>}
        actions={<>
          {csv && <Button icon="download" onClick={() => downloadCsv(`${csvName}-${todayStr()}.csv`, csv())}>Export CSV</Button>}
          <Button icon="print" onClick={() => window.print()}>Print</Button>
        </>}
      />
      <div className="print-only">
        <div className="po-co">{company.data?.legalName ?? company.data?.name}</div>
        {company.data?.trn && <div className="po-meta">TRN {company.data.trn}</div>}
        <div className="po-title">{title}</div>
        <div className="po-meta">{periodText}</div>
        <div className="po-meta">Printed {fmtDate(todayStr())} · amounts in AED</div>
      </div>
      {mode !== 'none' && (
        <div className="rep-controls no-print">
          {mode === 'range' && (
            <>
              <div className="field"><label>Period</label>
                <div className="rep-presets">
                  {ps.map((p) => <button key={p.id} className={active === p.id ? 'on' : ''} onClick={() => r.set({ from: p.from, to: p.to })}>{p.label}</button>)}
                  <button className={active === 'custom' ? 'on' : ''} onClick={() => r.set({ from: r.from, to: r.to })}>Custom</button>
                </div>
              </div>
              <Field label="From"><DateInput value={r.from} onChange={(e) => e.target.value && r.set({ from: e.target.value })} /></Field>
              <Field label="To"><DateInput value={r.to} onChange={(e) => e.target.value && r.set({ to: e.target.value })} /></Field>
            </>
          )}
          {mode === 'asof' && <Field label="As at"><DateInput value={r.asOf} onChange={(e) => e.target.value && r.set({ asOf: e.target.value })} /></Field>}
          {extra}
        </div>
      )}
      {children}
    </div>
  );
}

export const Balanced = ({ ok }: { ok: boolean }) => (
  <Badge tone={ok ? 'green' : 'red'}>{ok ? 'Balanced' : 'Out of balance'}</Badge>
);

