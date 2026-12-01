import { Fragment, useState } from 'react';
import { qs, useQuery } from '../../lib/api';
import { aed, aedNum, fmtDate } from '../../lib/fmt';
import { Badge, Card, Empty, Loading, Notice, Tabs } from '../../ui/kit';
import { neg, ReportShell, useReportRange } from './shell';

type Tab = 'pl' | 'bs' | 'cash';
interface Row { code: string; name: string; byCompany: Record<string, number>; total: number }
interface Block { rows: Row[]; totals: { byCompany: Record<string, number>; total: number } }
interface Co { id: string; name: string; trn: string | null }

/** Both companies: one column per company plus a total. A management view; VAT stays with each company. */
export function GroupReport() {
  const r = useReportRange();
  const [tab, setTab] = useState<Tab>('pl');
  const q = useQuery<any>(`/api/group/report${qs({ from: r.from, to: r.to })}`);
  const d = q.data;
  const cos: Co[] = d?.companies ?? [];
  const cell = (m: Record<string, number>, id: string) => neg(m[id] ?? 0);

  const head = (first: string) => (
    <thead>
      <tr>
        <th>{first}</th>
        {cos.map((c) => <th key={c.id} className="r" style={{ width: 150 }}>{c.name}</th>)}
        <th className="r" style={{ width: 160 }}>Total</th>
      </tr>
    </thead>
  );
  const span = cos.length + 2;
  const section = (title: string, b: Block, totalLabel: string, extra?: Row[]) => (
    <>
      <tr className="sec"><td colSpan={span}>{title}</td></tr>
      {b.rows.length === 0 && !extra?.length && <tr><td className="indent muted" colSpan={span}>None in this period</td></tr>}
      {b.rows.map((x) => (
        <tr key={x.code}>
          <td className="indent"><span className="mono muted">{x.code}</span>&nbsp; {x.name}</td>
          {cos.map((c) => <td key={c.id} className="r">{cell(x.byCompany, c.id)}</td>)}
          <td className="r">{neg(x.total)}</td>
        </tr>
      ))}
      {extra?.map((x) => (
        <tr key={x.code}>
          <td className="indent">{x.name}</td>
          {cos.map((c) => <td key={c.id} className="r">{cell(x.byCompany, c.id)}</td>)}
          <td className="r">{neg(x.total)}</td>
        </tr>
      ))}
      <tr className="sum">
        <td>{totalLabel}</td>
        {cos.map((c) => <td key={c.id} className="r">{cell(b.totals.byCompany, c.id)}</td>)}
        <td className="r">{neg(b.totals.total)}</td>
      </tr>
    </>
  );
  const grand = (label: string, m: { byCompany: Record<string, number>; total: number }) => (
    <tr className="grand">
      <td>{label}</td>
      {cos.map((c) => <td key={c.id} className="r">{cell(m.byCompany, c.id)}</td>)}
      <td className="r">{neg(m.total)}</td>
    </tr>
  );

  const csv = () => {
    if (!d) return [];
    const header = ['Section', 'Code', 'Account', ...cos.map((c) => c.name), 'Total'];
    const line = (sec: string, x: Row) => [sec, x.code, x.name, ...cos.map((c) => aedNum(x.byCompany[c.id] ?? 0)), aedNum(x.total)];
    if (tab === 'pl') {
      return [header, ...d.profitLoss.revenue.rows.map((x: Row) => line('Revenue', x)), ...d.profitLoss.expenses.rows.map((x: Row) => line('Expenses', x)),
        ['', '', 'Net profit', ...cos.map((c) => aedNum(d.profitLoss.net.byCompany[c.id] ?? 0)), aedNum(d.profitLoss.net.total)]];
    }
    if (tab === 'bs') {
      return [header, ...d.balanceSheet.assets.rows.map((x: Row) => line('Assets', x)), ...d.balanceSheet.liabilities.rows.map((x: Row) => line('Liabilities', x)),
        ...d.balanceSheet.equity.rows.map((x: Row) => line('Equity', x)),
        ['Equity', '', 'Profit to date', ...cos.map((c) => aedNum(d.balanceSheet.earnings.byCompany[c.id] ?? 0)), aedNum(d.balanceSheet.earnings.total)]];
    }
    return [['Company', 'Code', 'Account', 'Petty cash', 'Opening', 'In', 'Out', 'Closing'],
      ...d.cash.accounts.map((a: any) => [cos.find((c) => c.id === a.companyId)?.name, a.code, a.name, a.isPetty ? 'Yes' : '', aedNum(a.opening), aedNum(a.inflow), aedNum(a.outflow), aedNum(a.closing)])];
  };

  const bs = d?.balanceSheet;
  const ic = bs?.intercompany;
  const empty = d && cos.length === 0;

  return (
    <ReportShell title="Both companies" r={r} mode="range" csvName="both-companies" crumbLabel="Both companies"
      sub={cos.length ? cos.map((c) => c.name).join(' + ') : undefined} csv={csv}>
      <Loading q={q}>
        {d && (
          <>
            {d.excluded.map((e: any) => <div key={e.id} className="mb-16"><Notice tone="warn">Not included: {e.name} — {e.reason}</Notice></div>)}
            {cos.length === 1 && <div className="mb-16"><Notice>You belong to, or can read reports for, one company only, so this shows {cos[0].name} on its own. Ask an administrator for report access in the other company to see both side by side.</Notice></div>}
            {empty ? <Card><Empty title="No companies to show">You do not have report access in any company.</Empty></Card> : (
              <>
                <div className="no-print mb-16"><Tabs<Tab> value={tab} onChange={setTab} tabs={[{ id: 'pl', label: 'Profit & loss' }, { id: 'bs', label: 'Balance sheet' }, { id: 'cash', label: 'Cash & petty cash' }]} /></div>

                {tab === 'pl' && (
                  <Card flush>
                    <div className="card-head"><h3>Profit and loss, {fmtDate(d.from)} to {fmtDate(d.to)}</h3></div>
                    {d.profitLoss.revenue.rows.length + d.profitLoss.expenses.rows.length === 0 ? <Empty title="Nothing posted in this period">Try a wider period.</Empty> : (
                      <table className="statement">
                        {head('Account')}
                        <tbody>
                          {section('Revenue', d.profitLoss.revenue, 'Total revenue')}
                          {section('Expenses', d.profitLoss.expenses, 'Total expenses')}
                          {grand('Net profit', d.profitLoss.net)}
                        </tbody>
                      </table>
                    )}
                  </Card>
                )}

                {tab === 'bs' && (
                  <>
                    <Card flush>
                      <div className="card-head"><h3>Financial position at {fmtDate(d.to)}</h3>{bs.totals.check === 0 ? <Badge tone="green">Balanced</Badge> : <Badge tone="red">Out of balance</Badge>}</div>
                      {bs.assets.rows.length + bs.liabilities.rows.length + bs.equity.rows.length === 0 ? <Empty title="Nothing posted yet">No transactions up to this date.</Empty> : (
                        <table className="statement">
                          {head('Account')}
                          <tbody>
                            {section('Assets', bs.assets, 'Total assets')}
                            {section('Liabilities', bs.liabilities, 'Total liabilities')}
                            {section('Equity incl. profit to date', bs.equity, 'Total equity', [{ code: 'earn', name: 'Profit to date (all periods)', byCompany: bs.earnings.byCompany, total: bs.earnings.total }])}
                          </tbody>
                        </table>
                      )}
                      {bs.totals.check !== 0 && <div style={{ padding: 16 }}><Notice tone="bad">Assets and liabilities plus equity differ by {aed(Math.abs(bs.totals.check))}. This should never happen — contact support.</Notice></div>}
                    </Card>

                    <Card>
                      <h3>Between the companies</h3>
                      <p className="muted small">What one company is owed by the other (account 1175) should match what the other says it owes (account 2300). The matching amount is taken out of the combined totals.</p>
                      <table className="statement">
                        <tbody>
                          <tr><td>Due from related company (owed to us)</td><td className="r">{neg(ic.dueFrom)}</td></tr>
                          <tr><td>Due to related company (we owe)</td><td className="r">{neg(ic.dueTo)}</td></tr>
                          <tr className="sum"><td>Removed from the combined totals</td><td className="r">{neg(ic.eliminated)}</td></tr>
                          <tr><td>Combined assets after removing it</td><td className="r">{neg(ic.assetsAfter)}</td></tr>
                          <tr><td>Combined liabilities after removing it</td><td className="r">{neg(ic.liabilitiesAfter)}</td></tr>
                        </tbody>
                      </table>
                      {ic.mismatch !== 0 && (
                        <div className="mt-16"><Notice tone="warn">The two companies' books disagree by AED {aed(Math.abs(ic.mismatch))}: {ic.mismatch > 0 ? 'one company records more owed to it than the other records owing' : 'one company records owing more than the other records as owed to it'}. Check the "Due from / Due to Related Company" entries in both companies and match them.</Notice></div>
                      )}
                    </Card>
                  </>
                )}

                {tab === 'cash' && (
                  <>
                    <Card flush>
                      <div className="card-head"><h3>Cash and bank, {fmtDate(d.from)} to {fmtDate(d.to)}</h3></div>
                      {d.cash.accounts.length === 0 ? <Empty title="No cash accounts">No bank or cash accounts exist.</Empty> : (
                        <table className="statement">
                          <thead><tr><th>Account</th><th className="r">Opening</th><th className="r">Money in</th><th className="r">Money out</th><th className="r">Closing</th></tr></thead>
                          <tbody>
                            {cos.map((c) => (
                              <Fragment key={c.id}>
                                <tr className="sec"><td colSpan={5}>{c.name}</td></tr>
                                {d.cash.accounts.filter((a: any) => a.companyId === c.id).map((a: any) => (
                                  <tr key={a.code}>
                                    <td className="indent"><span className="mono muted">{a.code}</span>&nbsp; {a.name}{a.isPetty && <> <Badge tone="accent">Petty cash</Badge></>}</td>
                                    <td className="r">{neg(a.opening)}</td><td className="r">{neg(a.inflow)}</td><td className="r">{neg(a.outflow)}</td><td className="r">{neg(a.closing)}</td>
                                  </tr>
                                ))}
                                <tr className="sum"><td>Total {c.name}</td><td colSpan={3} /><td className="r">{neg(d.cash.totals.byCompany[c.id] ?? 0)}</td></tr>
                              </Fragment>
                            ))}
                            <tr className="grand"><td>All companies</td><td className="r">{neg(d.cash.totals.opening)}</td><td className="r">{neg(d.cash.totals.inflow)}</td><td className="r">{neg(d.cash.totals.outflow)}</td><td className="r">{neg(d.cash.totals.closing)}</td></tr>
                          </tbody>
                        </table>
                      )}
                    </Card>

                    <Card flush>
                      <div className="card-head"><h3>Petty cash boxes at {fmtDate(d.to)}</h3></div>
                      {d.petty.funds.length === 0 ? <Empty title="No petty cash set up">Set up a petty cash fund in each company to see its box here.</Empty> : (
                        <table className="statement">
                          <thead><tr><th>Company · box</th><th>Custodian</th><th className="r">Float</th><th className="r">In the box (books)</th></tr></thead>
                          <tbody>
                            {d.petty.funds.map((f: any) => (
                              <tr key={`${f.companyId}-${f.accountCode}`}>
                                <td>{cos.find((c) => c.id === f.companyId)?.name} · {f.name}</td><td className="muted">{f.custodian}</td>
                                <td className="r">{neg(f.float)}</td><td className="r">{neg(f.balance)}</td>
                              </tr>
                            ))}
                            <tr className="grand"><td>All companies</td><td /><td className="r">{neg(d.petty.totalFloat)}</td><td className="r">{neg(d.petty.totalBalance)}</td></tr>
                          </tbody>
                        </table>
                      )}
                    </Card>
                  </>
                )}

                {d.notes.map((n: string) => <p key={n} className="small muted mt-16">{n}</p>)}
              </>
            )}
          </>
        )}
      </Loading>
    </ReportShell>
  );
}
