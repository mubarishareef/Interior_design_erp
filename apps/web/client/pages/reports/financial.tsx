import type { ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { qs, useQuery } from '../../lib/api';
import { aed, aedNum, fmtDate, yearStart } from '../../lib/fmt';
import { useLookups } from '../../lib/lookups';
import { Card, Combobox, Empty, Field, Loading, Notice } from '../../ui/kit';
import { Balanced, neg, ReportShell, useReportRange } from './shell';
import { Link } from 'react-router-dom';

/* ------------------------------------------------------------------ trial balance */
export function TrialBalance() {
  const r = useReportRange();
  const nav = useNavigate();
  const q = useQuery<any>(`/api/reports/trial-balance${qs({ asOf: r.asOf })}`);
  const d = q.data;
  const gl = (id: string) => `/reports/general-ledger${qs({ accountId: id, from: yearStart(r.asOf), to: r.asOf })}`;
  return (
    <ReportShell title="Trial balance" r={r} mode="asof" csvName="trial-balance"
      csv={() => [['Code', 'Account', 'Debit', 'Credit'], ...(d?.rows ?? []).map((x: any) => [x.code, x.name, aedNum(x.debit), aedNum(x.credit)]), ['', 'Total', aedNum(d?.debit), aedNum(d?.credit)]]}>
      <Loading q={q}>
        {d && (
          <Card flush>
            <div className="card-head"><h3>Every account with a balance, as at {fmtDate(d.asOf)}</h3><Balanced ok={d.balanced} /></div>
            {d.rows.length === 0 ? <Empty title="Nothing posted yet">No transactions have been posted up to this date.</Empty> : (
              <table className="statement">
                <thead><tr><th style={{ width: 110 }}>Code</th><th>Account</th><th className="r" style={{ width: 160 }}>Debit</th><th className="r" style={{ width: 160 }}>Credit</th></tr></thead>
                <tbody>
                  {d.rows.map((x: any) => (
                    <tr key={x.accountId} className="link" onClick={() => nav(gl(x.accountId))}>
                      <td className="mono">{x.code}</td><td>{x.name}</td>
                      <td className="r">{x.debit ? aed(x.debit) : ''}</td><td className="r">{x.credit ? aed(x.credit) : ''}</td>
                    </tr>
                  ))}
                  <tr className="grand"><td /><td>Total</td><td className="r">{aed(d.debit)}</td><td className="r">{aed(d.credit)}</td></tr>
                </tbody>
              </table>
            )}
            {!d.balanced && <div style={{ padding: 16 }}><Notice tone="bad">Debits and credits differ by {aed(Math.abs(d.debit - d.credit))}. This should never happen — contact support before closing any period.</Notice></div>}
          </Card>
        )}
      </Loading>
      <p className="small muted mt-16">Click any account to see its ledger for the year.</p>
    </ReportShell>
  );
}

/* ------------------------------------------------------------------ profit & loss */
export function ProfitLoss() {
  const r = useReportRange();
  const nav = useNavigate();
  const { projects } = useLookups();
  const projectId = r.get('projectId');
  const q = useQuery<any>(`/api/reports/profit-loss${qs({ from: r.from, to: r.to, projectId })}`);
  const d = q.data;
  const rev = d?.totals.revenue ?? 0;
  const pct = (v: number) => (rev ? `${((v / rev) * 100).toFixed(1)}%` : '');
  const gl = (id: string) => `/reports/general-ledger${qs({ accountId: id, from: r.from, to: r.to })}`;
  const section = (title: string, rows: any[], total: number, totalLabel: string) => (
    <>
      <tr className="sec"><td colSpan={3}>{title}</td></tr>
      {rows.length === 0 && <tr><td className="indent muted" colSpan={3}>None in this period</td></tr>}
      {rows.map((x) => (
        <tr key={x.accountId} className="link" onClick={() => nav(gl(x.accountId))}>
          <td className="indent"><span className="mono muted">{x.code}</span>&nbsp; {x.name}</td><td className="r">{neg(x.amount)}</td><td className="r pct">{pct(x.amount)}</td>
        </tr>
      ))}
      <tr className="sum"><td>{totalLabel}</td><td className="r">{neg(total)}</td><td className="r pct">{pct(total)}</td></tr>
    </>
  );
  return (
    <ReportShell title="Profit and loss" r={r} mode="range" csvName="profit-loss" sub={projectId ? projects.find((p) => p.id === projectId)?.name : undefined}
      extra={<Field label="Project"><Combobox value={projectId ?? null} allowClear placeholder="All projects" options={projects.map((p) => ({ id: p.id, label: p.code, sub: p.name }))} onChange={(v) => r.set({ projectId: v ?? undefined })} /></Field>}
      csv={() => d ? [
        ['Section', 'Code', 'Account', 'Amount'],
        ...(['revenue', 'direct', 'overhead', 'vehicle'] as const).flatMap((k) => d[k].map((x: any) => [k, x.code, x.name, aedNum(x.amount)])),
        ['', '', 'Revenue', aedNum(d.totals.revenue)], ['', '', 'Direct costs', aedNum(d.totals.direct)], ['', '', 'Gross profit', aedNum(d.totals.grossProfit)],
        ['', '', 'Overheads', aedNum(d.totals.overhead)], ['', '', 'Vehicle costs', aedNum(d.totals.vehicle)], ['', '', 'Net profit', aedNum(d.totals.netProfit)],
      ] : []}>
      <Loading q={q}>
        {d && (
          <Card flush>
            <table className="statement">
              <thead><tr><th>Account</th><th className="r" style={{ width: 170 }}>AED</th><th className="r" style={{ width: 90 }}>% of revenue</th></tr></thead>
              <tbody>
                {section('Revenue', d.revenue, d.totals.revenue, 'Total revenue')}
                {section('Direct costs', d.direct, d.totals.direct, 'Total direct costs')}
                <tr className="sum"><td>Gross profit</td><td className="r">{neg(d.totals.grossProfit)}</td><td className="r pct">{pct(d.totals.grossProfit)}</td></tr>
                {section('Overheads', d.overhead, d.totals.overhead, 'Total overheads')}
                {section('Vehicle costs', d.vehicle, d.totals.vehicle, 'Total vehicle costs')}
                <tr className="grand"><td>Net profit</td><td className="r">{neg(d.totals.netProfit)}</td><td className="r pct">{pct(d.totals.netProfit)}</td></tr>
              </tbody>
            </table>
          </Card>
        )}
      </Loading>
      <p className="small muted mt-16">Disbursements paid on a client's behalf are not revenue or cost — they are tracked separately under Disbursements.</p>
    </ReportShell>
  );
}

/* ------------------------------------------------------------------ balance sheet */
export function BalanceSheet() {
  const r = useReportRange();
  const nav = useNavigate();
  const q = useQuery<any>(`/api/reports/balance-sheet${qs({ asOf: r.asOf })}`);
  const d = q.data;
  const gl = (id: string) => `/reports/general-ledger${qs({ accountId: id, from: yearStart(r.asOf), to: r.asOf })}`;
  const block = (title: string, rows: any[], total: number, totalLabel: string, extra?: ReactNode) => (
    <>
      <tr className="sec"><td colSpan={2}>{title}</td></tr>
      {rows.map((x) => <tr key={x.accountId} className="link" onClick={() => nav(gl(x.accountId))}><td className="indent"><span className="mono muted">{x.code}</span>&nbsp; {x.name}</td><td className="r">{neg(x.amount)}</td></tr>)}
      {extra}
      <tr className="sum"><td>{totalLabel}</td><td className="r">{neg(total)}</td></tr>
    </>
  );
  return (
    <ReportShell title="Balance sheet" r={r} mode="asof" csvName="balance-sheet"
      csv={() => d ? [
        ['Section', 'Code', 'Account', 'Amount'],
        ...d.assets.map((x: any) => ['Assets', x.code, x.name, aedNum(x.amount)]),
        ...d.liabilities.map((x: any) => ['Liabilities', x.code, x.name, aedNum(x.amount)]),
        ...d.equity.map((x: any) => ['Equity', x.code, x.name, aedNum(x.amount)]),
        ['Equity', '', 'Retained earnings (prior years)', aedNum(d.retainedEarningsPriorYears)], ['Equity', '', 'Profit for the current year', aedNum(d.currentYearProfit)],
        ['', '', 'Total assets', aedNum(d.totals.assets)], ['', '', 'Total liabilities', aedNum(d.totals.liabilities)], ['', '', 'Total equity', aedNum(d.totals.equity)],
      ] : []}>
      <Loading q={q}>
        {d && (
          <Card flush>
            <div className="card-head"><h3>Financial position at {fmtDate(d.asOf)}</h3><Balanced ok={d.balanced} /></div>
            <table className="statement">
              <thead><tr><th>Account</th><th className="r" style={{ width: 170 }}>AED</th></tr></thead>
              <tbody>
                {block('Assets', d.assets, d.totals.assets, 'Total assets')}
                {block('Liabilities', d.liabilities, d.totals.liabilities, 'Total liabilities')}
                {block('Equity', d.equity, d.totals.equity, 'Total equity', (
                  <>
                    <tr><td className="indent">Retained earnings (prior years)</td><td className="r">{neg(d.retainedEarningsPriorYears)}</td></tr>
                    <tr><td className="indent">Profit for the current year</td><td className="r">{neg(d.currentYearProfit)}</td></tr>
                  </>
                ))}
                <tr className="grand"><td>Total liabilities and equity</td><td className="r">{neg(d.totals.liabilitiesAndEquity)}</td></tr>
              </tbody>
            </table>
          </Card>
        )}
      </Loading>
      <p className="small muted mt-16">The financial year is taken as 1 January to 31 December. Profit from earlier years moves to retained earnings automatically, so no year-end closing entry is needed.</p>
    </ReportShell>
  );
}

/* ------------------------------------------------------------------ general ledger */
export function GeneralLedger() {
  const r = useReportRange();
  const { accounts } = useLookups();
  const accountId = r.get('accountId');
  const q = useQuery<any>(accountId ? `/api/reports/general-ledger${qs({ accountId, from: r.from, to: r.to })}` : null);
  const d = q.data;
  return (
    <ReportShell title="General ledger" r={r} mode="range" csvName="general-ledger" sub={d ? `${d.account.code} · ${d.account.name}` : undefined}
      extra={<Field label="Account"><Combobox value={accountId ?? null} placeholder="Choose an account" options={accounts.map((a) => ({ id: a.id, label: `${a.code} · ${a.name}` }))} onChange={(v) => r.set({ accountId: v ?? undefined })} /></Field>}
      csv={() => d ? [['Date', 'Voucher', 'Type', 'Description', 'Party', 'Project', 'Vehicle', 'Debit', 'Credit', 'Balance'],
        ['', '', '', 'Opening balance', '', '', '', '', '', aedNum(d.opening)],
        ...d.rows.map((x: any) => [x.date, x.voucherNo, x.type, x.narration, x.partyName, x.projectCode, x.vehicle, aedNum(x.debit), aedNum(x.credit), aedNum(x.balance)]),
        ['', '', '', 'Closing balance', '', '', '', '', '', aedNum(d.closing)]] : []}>
      {!accountId ? <Card><Empty title="Choose an account">Pick an account above to see every posting with a running balance.</Empty></Card> : (
        <Loading q={q}>
          {d && (
            <Card flush>
              <div className="card-head"><h3><span className="mono">{d.account.code}</span> &nbsp;{d.account.name}</h3><span className="muted small">{d.account.type}</span></div>
              <div className="table-wrap">
                <table className="statement">
                  <thead><tr><th style={{ width: 110 }}>Date</th><th style={{ width: 150 }}>Voucher</th><th>Description</th><th>Party / project</th><th className="r">Debit</th><th className="r">Credit</th><th className="r">Balance</th></tr></thead>
                  <tbody>
                    <tr className="sum"><td colSpan={6}>Opening balance</td><td className="r">{neg(d.opening)}</td></tr>
                    {d.rows.map((x: any, i: number) => (
                      <tr key={i}>
                        <td>{fmtDate(x.date)}</td>
                        <td><Link className="link mono" to={`/journals/${x.entryId}`}>{x.voucherNo}</Link></td>
                        <td>{x.narration}{x.reference ? <span className="muted"> · {x.reference}</span> : null}</td>
                        <td className="small muted">{[x.partyName, x.projectCode, x.vehicle].filter(Boolean).join(' · ')}</td>
                        <td className="r">{x.debit ? aed(x.debit) : ''}</td><td className="r">{x.credit ? aed(x.credit) : ''}</td><td className="r">{neg(x.balance)}</td>
                      </tr>
                    ))}
                    {d.rows.length === 0 && <tr><td colSpan={7} className="muted center">No postings in this period.</td></tr>}
                    <tr className="grand"><td colSpan={6}>Closing balance</td><td className="r">{neg(d.closing)}</td></tr>
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </Loading>
      )}
    </ReportShell>
  );
}

/* ------------------------------------------------------------------ cash movements */
export function CashMovements() {
  const r = useReportRange();
  const q = useQuery<any>(`/api/reports/cash-movements${qs({ from: r.from, to: r.to })}`);
  const d = q.data;
  return (
    <ReportShell title="Cash and bank movements" r={r} mode="range" csvName="cash-movements"
      csv={() => d ? [['Account', 'Source', 'In', 'Out'], ...d.accounts.flatMap((a: any) => [[`${a.code} ${a.name}`, 'Opening balance', '', aedNum(a.opening)], ...a.movements.map((m: any) => [`${a.code} ${a.name}`, d.labels[m.type] ?? m.type, aedNum(m.inflow), aedNum(m.outflow)]), [`${a.code} ${a.name}`, 'Closing balance', '', aedNum(a.closing)]])] : []}>
      <Loading q={q}>
        {d && (
          <>
            <div className="grid c4 mb-24">
              {([['Opening', d.totals.opening], ['Money in', d.totals.inflow], ['Money out', d.totals.outflow], ['Closing', d.totals.closing]] as [string, number][]).map(([l, v]) => (
                <div className="stat" key={l}><div className="label">{l}</div><div className="value">{neg(v)}</div></div>
              ))}
            </div>
            {d.accounts.length === 0 ? <Card><Empty title="No bank or cash accounts">Mark an account as a bank/cash account in the chart of accounts.</Empty></Card> : d.accounts.map((a: any) => (
              <Card flush className="mb-16" key={a.accountId}>
                <div className="card-head"><h3><span className="mono">{a.code}</span> &nbsp;{a.name}</h3></div>
                <table className="statement">
                  <thead><tr><th>Source</th><th className="r" style={{ width: 160 }}>Money in</th><th className="r" style={{ width: 160 }}>Money out</th></tr></thead>
                  <tbody>
                    <tr className="sum"><td>Opening balance</td><td /><td className="r">{neg(a.opening)}</td></tr>
                    {a.movements.map((m: any) => <tr key={m.type}><td className="indent">{d.labels[m.type] ?? m.type}</td><td className="r">{m.inflow ? aed(m.inflow) : ''}</td><td className="r">{m.outflow ? aed(m.outflow) : ''}</td></tr>)}
                    <tr className="sum"><td>Total movement</td><td className="r">{aed(a.inflow)}</td><td className="r">{aed(a.outflow)}</td></tr>
                    <tr className="grand"><td>Closing balance</td><td /><td className="r">{neg(a.closing)}</td></tr>
                  </tbody>
                </table>
              </Card>
            ))}
          </>
        )}
      </Loading>
    </ReportShell>
  );
}
