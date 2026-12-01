import { Link } from 'react-router-dom';
import { qs, useQuery } from '../../lib/api';
import { aed, aedNum, fmtDate, monthEnd, monthStart } from '../../lib/fmt';
import { Badge, Card, Empty, Loading, Notice, Segmented } from '../../ui/kit';
import { neg, REPORT_TREATMENT, ReportShell, treatmentTone, useReportRange } from './shell';

const monthDefaults = { from: () => monthStart(), to: () => monthEnd() };
const boxLabel = (b: string) => {
  const [side, box] = b.split(':');
  return `${side === 'sales' ? 'Sales' : 'Purchases'} · box ${box}`;
};

/* ------------------------------------------------------------------ VAT 201 working paper */
export function VatReturn() {
  const r = useReportRange(monthDefaults);
  const q = useQuery<any>(`/api/reports/vat-return${qs({ from: r.from, to: r.to })}`);
  const d = q.data;

  const lines = (title: string, rows: any[], empty: string, showBox = true) => (
    <>
      <tr className="sec"><td colSpan={5}>{title}</td></tr>
      {rows.length === 0 && <tr><td colSpan={5} className="indent muted">{empty}</td></tr>}
      {rows.map((x) => (
        <tr key={x.taxCodeId}>
          <td className="indent"><strong>{x.code}</strong> &nbsp;<span className="muted">{x.name}</span></td>
          <td>{showBox ? (x.box ? <span className="mono">Box {x.box}</span> : <span className="faint">Not on the return</span>) : <Badge tone={treatmentTone(x.treatment)}>{REPORT_TREATMENT[x.treatment] ?? x.treatment}</Badge>}</td>
          <td className="r">{neg(x.base)}</td><td className="r">{x.vat ? neg(x.vat) : ''}</td><td />
        </tr>
      ))}
    </>
  );
  const diffCell = (v: number) => <td className={`r ${v === 0 ? 'diff-ok' : 'diff-bad'}`}>{v === 0 ? '0.00' : neg(v)}</td>;
  const csv = () => d ? [
    ['Section', 'Tax code', 'Name', 'Box', 'Net value', 'VAT'],
    ...(['sales', 'purchases'] as const).flatMap((s) => (['vatable', 'nonVat'] as const).flatMap((k) => d[s][k].map((x: any) => [`${s} ${k === 'vatable' ? 'with VAT' : 'without VAT'}`, x.code, x.name, x.box ?? '', aedNum(x.base), aedNum(x.vat)]))),
    [], ['Output VAT', '', '', '', '', aedNum(d.totals.outputVat)], ['Reverse-charge VAT', '', '', '', '', aedNum(d.totals.reverseChargeVat)],
    ['Input VAT recoverable', '', '', '', '', aedNum(d.totals.inputVat)], ['Net VAT payable', '', '', '', '', aedNum(d.totals.netPayable)],
  ] : [];

  const rec = d?.reconciliation;
  const reconOk = rec && rec.outputDifference === 0 && rec.inputDifference === 0 && rec.reverseChargeDifference === 0;
  return (
    <ReportShell title="VAT return working paper" r={r} mode="range" csvName="vat-return" sub="Supports the FTA VAT 201" csv={csv}>
      <Notice tone="warn"><strong>Check before filing.</strong> The box numbers on this page come from each tax code and must be verified against the current FTA VAT 201 form. This is a working paper, not the return itself.</Notice>
      <div className="mt-24" />
      <Loading q={q}>
        {d && (
          <>
            <Card flush>
              <table className="statement">
                <thead><tr><th>Tax code</th><th style={{ width: 170 }}>VAT 201 box</th><th className="r" style={{ width: 160 }}>Net value</th><th className="r" style={{ width: 150 }}>VAT</th><th style={{ width: 8 }} /></tr></thead>
                <tbody>
                  {lines('Sales — supplies that carry VAT', d.sales.vatable, 'No VAT-able sales in this period')}
                  {lines('Sales without VAT — zero-rated, exempt, out of scope, disbursements', d.sales.nonVat, 'None in this period', false)}
                  {lines('Purchases — costs that carry VAT (including reverse charge)', d.purchases.vatable, 'No VAT-able purchases in this period')}
                  {lines('Purchases without VAT — supplier not registered, out of scope, disbursements', d.purchases.nonVat, 'None in this period', false)}
                </tbody>
              </table>
            </Card>

            <div className="grid c2 mt-24">
              <Card>
                <h3>Summary</h3>
                <table className="statement">
                  <tbody>
                    <tr><td>Output VAT on sales (after credit notes)</td><td className="r">{neg(d.totals.outputVat)}</td></tr>
                    <tr><td>Reverse-charge VAT payable</td><td className="r">{neg(d.totals.reverseChargeVat)}</td></tr>
                    <tr className="sum"><td>Total output tax</td><td className="r">{neg(d.totals.totalOutputTax)}</td></tr>
                    <tr><td>Input VAT recoverable on purchases</td><td className="r">{neg(d.totals.inputVat)}</td></tr>
                    <tr><td>Reverse-charge VAT recoverable</td><td className="r">{neg(d.totals.reverseChargeVat)}</td></tr>
                    <tr className="sum"><td>Total input tax</td><td className="r">{neg(d.totals.totalInputTax)}</td></tr>
                    <tr className="grand"><td>{d.totals.netPayable >= 0 ? 'Net VAT payable to the FTA' : 'Net VAT refundable'}</td><td className="r">{neg(Math.abs(d.totals.netPayable))}</td></tr>
                  </tbody>
                </table>
              </Card>
              <Card>
                <div className="row"><h3 className="grow" style={{ margin: 0 }}>Agrees to the ledger?</h3><Badge tone={reconOk ? 'green' : 'red'}>{reconOk ? 'Yes' : 'Differences'}</Badge></div>
                <p className="small muted">This report is compared with the VAT accounts in the general ledger for the same dates. The differences should all be zero.</p>
                <table className="statement">
                  <thead><tr><th /><th className="r">Report</th><th className="r">Ledger</th><th className="r">Difference</th></tr></thead>
                  <tbody>
                    <tr><td>Output VAT</td><td className="r">{neg(d.totals.outputVat)}</td><td className="r">{neg(d.ledger.vatOutput)}</td>{diffCell(rec.outputDifference)}</tr>
                    <tr><td>Input VAT</td><td className="r">{neg(d.totals.inputVat)}</td><td className="r">{neg(d.ledger.vatInput)}</td>{diffCell(rec.inputDifference)}</tr>
                    <tr><td>Reverse charge</td><td className="r">{neg(d.totals.reverseChargeVat)}</td><td className="r">{neg(d.ledger.reverseChargeOutput)}</td>{diffCell(rec.reverseChargeDifference)}</tr>
                  </tbody>
                </table>
                {!reconOk && <div className="mt-16"><Notice tone="bad">The VAT report and the ledger do not agree. A manual journal may have been posted to a VAT account — review the General ledger for the VAT accounts before filing.</Notice></div>}
              </Card>
            </div>

            {d.boxes.length > 0 && (
              <Card flush className="mt-24">
                <div className="card-head"><h3>Totals by box</h3><span className="small muted">Net value and VAT grouped by the box on each tax code</span></div>
                <table className="statement">
                  <thead><tr><th>Box</th><th className="r" style={{ width: 160 }}>Net value</th><th className="r" style={{ width: 150 }}>VAT</th></tr></thead>
                  <tbody>{d.boxes.map((b: any) => <tr key={b.box}><td>{boxLabel(b.box)}</td><td className="r">{neg(b.base)}</td><td className="r">{b.vat ? neg(b.vat) : ''}</td></tr>)}</tbody>
                </table>
              </Card>
            )}
            <p className="small muted mt-16">
              See also: <Link className="link" to={`/reports/vat-register${qs({ side: 'sales', from: r.from, to: r.to })}`}>sales register</Link>, <Link className="link" to={`/reports/vat-register${qs({ side: 'purchases', from: r.from, to: r.to })}`}>purchases register</Link>, <Link className="link" to={`/reports/non-vat${qs({ from: r.from, to: r.to })}`}>non-VAT register</Link>.
            </p>
          </>
        )}
      </Loading>
    </ReportShell>
  );
}

/* ------------------------------------------------------------------ registers */
export function VatRegister() {
  const r = useReportRange(monthDefaults);
  const side = r.get('side') === 'purchases' ? 'purchases' : 'sales';
  const q = useQuery<any>(`/api/reports/vat-register${qs({ side, from: r.from, to: r.to })}`);
  const d = q.data;
  const sales = side === 'sales';
  return (
    <ReportShell title={sales ? 'Sales VAT register' : 'Purchases VAT register'} r={r} mode="range" csvName={`vat-register-${side}`}
      extra={<div className="field"><label>Register</label><Segmented value={side} options={[{ id: 'sales', label: 'Sales' }, { id: 'purchases', label: 'Purchases' }]} onChange={(v) => r.set({ side: v })} /></div>}
      csv={() => d ? [['Document', 'Date', sales ? 'Customer' : 'Supplier', 'TRN', ...(sales ? [] : ['Supplier invoice']), 'Tax code', 'Treatment', 'Description', 'Net', 'VAT'],
        ...d.rows.map((x: any) => [x.docNo, x.date, x.party, x.partyTrn, ...(sales ? [] : [x.supplierInvoiceNo]), x.taxCode, REPORT_TREATMENT[x.treatment] ?? x.treatment, x.description, aedNum(x.net), aedNum(x.vat)]),
        ['Total', '', '', '', ...(sales ? [] : ['']), '', '', '', aedNum(d.totals.net), aedNum(d.totals.vat)]] : []}>
      <Loading q={q}>
        {d && (
          <Card flush>
            {d.rows.length === 0 ? <Empty title="No documents in this period">Posted {sales ? 'invoices and credit notes' : 'bills, expenses and debit notes'} appear here, one line each.</Empty> : (
              <div className="table-wrap">
                <table className="statement">
                  <thead><tr><th>Document</th><th>Date</th><th>{sales ? 'Customer' : 'Supplier / payee'}</th><th>TRN</th>{!sales && <th>Supplier invoice</th>}<th>Tax</th><th>Description</th><th className="r">Net</th><th className="r">VAT</th></tr></thead>
                  <tbody>
                    {d.rows.map((x: any, i: number) => (
                      <tr key={i}>
                        <td><Link className="link mono" to={`/${sales ? 'sales' : 'purchases'}/${x.docId}`}>{x.docNo}</Link></td>
                        <td className="nowrap">{fmtDate(x.date)}</td><td>{x.party}</td><td className="mono small">{x.partyTrn ?? <span className="faint">none</span>}</td>
                        {!sales && <td className="mono small">{x.supplierInvoiceNo ?? ''}</td>}
                        <td><Badge tone={treatmentTone(x.treatment)}>{x.taxCode}</Badge></td><td className="small">{x.description}</td>
                        <td className="r">{neg(x.net)}</td><td className="r">{x.vat ? neg(x.vat) : ''}</td>
                      </tr>
                    ))}
                    <tr className="grand"><td colSpan={sales ? 6 : 7}>Total</td><td className="r">{neg(d.totals.net)}</td><td className="r">{neg(d.totals.vat)}</td></tr>
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        )}
      </Loading>
    </ReportShell>
  );
}

/* ------------------------------------------------------------------ non-VAT register */
export function NonVat() {
  const r = useReportRange();
  const q = useQuery<any>(`/api/reports/non-vat${qs({ from: r.from, to: r.to })}`);
  const d = q.data;
  const summary = (rows: any[]) => (
    <div className="row wrap" style={{ padding: '14px 20px', borderBottom: '1px solid var(--line)' }}>
      {rows.length === 0 && <span className="muted">Nothing in this period.</span>}
      {rows.map((s) => <span key={s.treatment}><Badge tone={treatmentTone(s.treatment)}>{REPORT_TREATMENT[s.treatment] ?? s.treatment}</Badge> &nbsp;<strong>{neg(s.amount)}</strong></span>)}
    </div>
  );
  const detail = (rows: any[], expense: boolean) => rows.length > 0 && (
    <div className="table-wrap">
      <table className="statement">
        <thead><tr><th>Document</th><th>Date</th><th>{expense ? 'Supplier / payee' : 'Customer'}</th><th>Reason it has no VAT</th><th>Description</th><th className="r">Amount</th></tr></thead>
        <tbody>{rows.map((x, i) => (
          <tr key={i}>
            <td className="mono">{x.docNo}</td><td className="nowrap">{fmtDate(x.date)}</td>
            <td>{x.party}{expense && x.partyTrn ? <span className="muted mono small"> · TRN {x.partyTrn}</span> : null}</td>
            <td><Badge tone={treatmentTone(x.treatment)}>{REPORT_TREATMENT[x.treatment] ?? x.treatment}</Badge></td><td className="small">{x.description}</td><td className="r">{neg(x.amount)}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
  return (
    <ReportShell title="Non-VAT register" r={r} mode="range" csvName="non-vat" sub="Kept apart from the VAT return"
      csv={() => d ? [['Kind', 'Document', 'Date', 'Party', 'TRN', 'Reason', 'Description', 'Amount'],
        ...d.income.map((x: any) => ['Income', x.docNo, x.date, x.party, '', REPORT_TREATMENT[x.treatment] ?? x.treatment, x.description, aedNum(x.amount)]),
        ...d.expenses.map((x: any) => ['Expense', x.docNo, x.date, x.party, x.partyTrn, REPORT_TREATMENT[x.treatment] ?? x.treatment, x.description, aedNum(x.amount)])] : []}>
      <Loading q={q}>
        {d && (
          <>
            {d.needsReview.length > 0 && (
              <div className="mb-24"><Notice tone="warn">
                <strong>{d.needsReview.length} line{d.needsReview.length === 1 ? '' : 's'} need review.</strong> These were coded as having no VAT, but the supplier has a TRN. A VAT-registered supplier normally charges 5% on cleaning, water and similar services — if so, the bill should be corrected so the VAT can be recovered.
                <ul style={{ margin: '8px 0 0', paddingLeft: 18 }}>{d.needsReview.map((x: any, i: number) => <li key={i}><span className="mono">{x.docNo}</span> · {x.party} · {x.description} · <strong>{neg(x.amount)}</strong></li>)}</ul>
              </Notice></div>
            )}
            <Card flush className="mb-24">
              <div className="card-head"><h3>Income without VAT</h3><strong>{neg(d.totals.income)}</strong></div>
              {summary(d.incomeByTreatment)}
              {detail(d.income, false)}
            </Card>
            <Card flush className="mb-24">
              <div className="card-head"><h3>Expenses without VAT</h3><strong>{neg(d.totals.expenses)}</strong></div>
              {summary(d.expensesByTreatment)}
              {detail(d.expenses, true)}
            </Card>
            <Card>
              <h3>Purchases from suppliers who are not VAT-registered</h3>
              {d.unregisteredSuppliers.length === 0 ? <p className="muted" style={{ margin: 0 }}>None in this period.</p> : (
                <>
                  <p className="small muted">No VAT was charged, so none can be reclaimed. Listed here for the owner's review.</p>
                  <table className="statement"><tbody>{d.unregisteredSuppliers.map((x: any, i: number) => <tr key={i}><td className="mono">{x.docNo}</td><td>{x.party}</td><td className="small">{x.description}</td><td className="r">{neg(x.amount)}</td></tr>)}</tbody></table>
                </>
              )}
            </Card>
            <p className="small muted mt-16">Non-VAT items fall into three kinds: a supplier that is not VAT-registered, items outside the scope of VAT (government fees, fines, salaries), and amounts paid on a client's behalf that are passed on at cost (disbursements).</p>
          </>
        )}
      </Loading>
    </ReportShell>
  );
}

/* ------------------------------------------------------------------ disbursements */
export function Disbursements() {
  const r = useReportRange();
  const q = useQuery<any>(`/api/reports/disbursements${qs({ asOf: r.asOf })}`);
  const d = q.data;
  return (
    <ReportShell title="Disbursement recovery" r={r} mode="asof" csvName="disbursements" sub="Paid on clients' behalf"
      csv={() => d ? [['Project', 'Paid for client', 'Billed back', 'Still to recover'], ...d.rows.map((x: any) => [x.projectCode ? `${x.projectCode} ${x.projectName}` : 'No project', aedNum(x.paid), aedNum(x.recovered), aedNum(x.unrecovered)]), ['Total', aedNum(d.totals.paid), aedNum(d.totals.recovered), aedNum(d.totals.unrecovered)]] : []}>
      <Notice>When you pay something for a client — a DEWA connection, a government fee — it is not your expense or revenue. It sits in a clearing account until you bill it back at cost, with no VAT. This report shows what you have paid, what you have billed back, and what is still waiting to be recovered.</Notice>
      <div className="mt-24" />
      <Loading q={q}>
        {d && (
          <>
            <div className="grid c3 mb-24">
              <div className="stat"><div className="label">Paid on clients' behalf</div><div className="value">{neg(d.totals.paid)}</div></div>
              <div className="stat"><div className="label">Billed back</div><div className="value">{neg(d.totals.recovered)}</div></div>
              <div className="stat"><div className="label">Still to recover</div><div className={`value ${d.totals.unrecovered > 0 ? 'neg' : ''}`}>{neg(d.totals.unrecovered)}</div><div className="hint">Add to the next invoice as a disbursement line</div></div>
            </div>
            <Card flush>
              {d.rows.length === 0 ? <Empty title="No disbursements">Nothing has been paid on a client's behalf.</Empty> : (
                <table className="statement">
                  <thead><tr><th>Project</th><th className="r">Paid for client</th><th className="r">Billed back</th><th className="r">Still to recover</th></tr></thead>
                  <tbody>
                    {d.rows.map((x: any, i: number) => (
                      <tr key={i}>
                        <td>{x.projectId ? <Link className="link" to={`/projects/${x.projectId}`}>{x.projectCode} · {x.projectName}</Link> : <span className="muted">No project</span>}</td>
                        <td className="r">{neg(x.paid)}</td><td className="r">{neg(x.recovered)}</td><td className={`r ${x.unrecovered > 0 ? 'neg' : ''}`}>{neg(x.unrecovered)}</td>
                      </tr>
                    ))}
                    <tr className="grand"><td>Total</td><td className="r">{neg(d.totals.paid)}</td><td className="r">{neg(d.totals.recovered)}</td><td className="r">{neg(d.totals.unrecovered)}</td></tr>
                  </tbody>
                </table>
              )}
            </Card>
          </>
        )}
      </Loading>
    </ReportShell>
  );
}
