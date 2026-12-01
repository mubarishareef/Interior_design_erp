import { Fragment, useState } from 'react';
import { Link } from 'react-router-dom';
import { qs, useQuery } from '../../lib/api';
import { aed, aedNum, fmtDate } from '../../lib/fmt';
import { Card, Empty, Icon, Loading } from '../../ui/kit';
import { neg, ReportShell, useReportRange } from './shell';

const BUCKETS = [
  { k: 'current', label: 'Current', cls: 'b0' },
  { k: 'd1_30', label: '1-30 days', cls: 'b1' },
  { k: 'd31_60', label: '31-60', cls: 'b2' },
  { k: 'd61_90', label: '61-90', cls: 'b3' },
  { k: 'd90plus', label: '90+', cls: 'b4' },
] as const;

function Aging({ side }: { side: 'ar' | 'ap' }) {
  const r = useReportRange();
  const q = useQuery<any>(`/api/reports/aging${qs({ side, asOf: r.asOf })}`);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const d = q.data;
  const ar = side === 'ar';
  const toggle = (id: string) => setOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const overdue = d ? BUCKETS.slice(1).reduce((t, b) => t + (d.totals[b.k] ?? 0), 0) : 0;
  const stackTotal = d ? BUCKETS.reduce((t, b) => t + Math.max(0, d.totals[b.k] ?? 0), 0) : 0;
  return (
    <ReportShell title={ar ? 'Receivables aging' : 'Payables aging'} r={r} mode="asof" csvName={ar ? 'ar-aging' : 'ap-aging'}
      sub={ar ? 'Who owes you, and for how long' : 'What you owe, and for how long'}
      csv={() => d ? [[ar ? 'Customer' : 'Supplier', 'Current', '1-30', '31-60', '61-90', '90+', 'On account', 'Total'],
        ...d.rows.map((x: any) => [x.partyName, ...BUCKETS.map((b) => aedNum(x[b.k])), aedNum(x.onAccount), aedNum(x.total)]),
        ['Total', ...BUCKETS.map((b) => aedNum(d.totals[b.k])), aedNum(d.totals.onAccount), aedNum(d.totals.total)]] : []}>
      <Loading q={q}>
        {d && (
          <>
            <div className="grid c3 mb-24">
              <div className="stat"><div className="label">{ar ? 'Total receivable' : 'Total payable'}</div><div className="value">{neg(d.totals.total)}</div><div className="hint">After money received/paid on account</div></div>
              <div className="stat"><div className="label">Overdue</div><div className={`value ${overdue > 0 ? 'neg' : ''}`}>{neg(overdue)}</div><div className="hint">Past the due date</div></div>
              <div className="stat">
                <div className="label">Age of open items</div>
                <div className="stack mt-16">{stackTotal > 0 && BUCKETS.map((b) => <i key={b.k} className={b.cls} style={{ width: `${(Math.max(0, d.totals[b.k]) / stackTotal) * 100}%` }} title={`${b.label}: ${aed(d.totals[b.k])}`} />)}</div>
                <div className="legend">{BUCKETS.map((b) => <span key={b.k} className={b.cls}><em>{b.label}</em></span>)}</div>
              </div>
            </div>
            <Card flush>
              {d.rows.length === 0 ? <Empty title="Nothing outstanding">{ar ? 'Every invoice has been paid.' : 'Every bill has been paid.'}</Empty> : (
                <div className="table-wrap">
                  <table className="statement">
                    <thead><tr><th>{ar ? 'Customer' : 'Supplier'}</th>{BUCKETS.map((b) => <th key={b.k} className="r">{b.label}</th>)}<th className="r">On account</th><th className="r">Total</th></tr></thead>
                    <tbody>
                      {d.rows.map((x: any) => (
                        <Fragment key={x.partyId}>
                          <tr className="link" onClick={() => toggle(x.partyId)}>
                            <td><Icon name={open.has(x.partyId) ? 'down' : 'right'} size={14} /> &nbsp;<Link className="link" to={`/${ar ? 'customers' : 'suppliers'}/${x.partyId}`} onClick={(e) => e.stopPropagation()}>{x.partyName}</Link></td>
                            {BUCKETS.map((b) => <td key={b.k} className={`r ${b.k === 'd90plus' && x[b.k] > 0 ? 'neg' : ''}`}>{x[b.k] ? aed(x[b.k]) : ''}</td>)}
                            <td className="r">{x.onAccount ? neg(x.onAccount) : ''}</td><td className="r"><strong>{neg(x.total)}</strong></td>
                          </tr>
                          {open.has(x.partyId) && x.invoices.map((i: any) => (
                            <tr key={i.id} className="sub">
                              <td className="indent small"><Link className="link mono" to={`/${ar ? 'sales' : 'purchases'}/${i.id}`}>{i.docNo}</Link> <span className="muted">dated {fmtDate(i.docDate)} · due {fmtDate(i.dueDate)}</span></td>
                              <td className="r small muted" colSpan={5}>{i.daysLate > 0 ? `${i.daysLate} days overdue` : 'Not yet due'}</td><td />
                              <td className="r small">{aed(i.open)}</td>
                            </tr>
                          ))}
                        </Fragment>
                      ))}
                      <tr className="grand"><td>Total</td>{BUCKETS.map((b) => <td key={b.k} className="r">{aed(d.totals[b.k])}</td>)}<td className="r">{neg(d.totals.onAccount)}</td><td className="r">{neg(d.totals.total)}</td></tr>
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
            <p className="small muted mt-16">"On account" shows money {ar ? 'received' : 'paid'} or credit notes not yet applied to a specific {ar ? 'invoice' : 'bill'}. This total agrees with the {ar ? 'Trade Receivables' : 'Trade Payables'} account in the trial balance.</p>
          </>
        )}
      </Loading>
    </ReportShell>
  );
}
export const ArAging = () => <Aging side="ar" />;
export const ApAging = () => <Aging side="ap" />;
