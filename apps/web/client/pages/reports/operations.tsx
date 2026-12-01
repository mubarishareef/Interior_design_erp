import { Link } from 'react-router-dom';
import { qs, useQuery } from '../../lib/api';
import { aed, aedNum, fmtMonth, yearStart } from '../../lib/fmt';
import { Badge, Card, Empty, Loading, Notice, StatusBadge } from '../../ui/kit';
import { neg, ReportShell, useReportRange } from './shell';

/* ------------------------------------------------------------------ project profitability */
export function ProjectProfit() {
  const r = useReportRange({ from: () => '2000-01-01' });
  const q = useQuery<any>(`/api/reports/projects${qs({ from: r.from, to: r.to })}`);
  const d = q.data;
  const t = d ? d.rows.reduce((a: any, x: any) => ({ revenue: a.revenue + x.revenue, cost: a.cost + x.totalCost, profit: a.profit + x.profit, billed: a.billed + x.billed, outstanding: a.outstanding + x.outstanding }), { revenue: 0, cost: 0, profit: 0, billed: 0, outstanding: 0 }) : null;
  return (
    <ReportShell title="Project profitability" r={r} mode="range" csvName="projects" sub="Revenue less direct and allocated costs"
      csv={() => d ? [['Code', 'Project', 'Client', 'Status', 'Contract value', 'Revenue', 'Direct costs', 'Other costs', 'Profit', 'Margin %', 'Billed', 'Outstanding'],
        ...d.rows.map((x: any) => [x.code, x.name, x.client, x.status, aedNum(x.contractValue), aedNum(x.revenue), aedNum(x.directCost), aedNum(x.otherCost), aedNum(x.profit), x.marginPct ?? '', aedNum(x.billed), aedNum(x.outstanding)])] : []}>
      <Loading q={q}>
        {d && (
          <Card flush>
            {d.rows.length === 0 ? <Empty title="No projects yet">Create a project, then tag invoices, bills and payroll to it.</Empty> : (
              <div className="table-wrap">
                <table className="statement">
                  <thead><tr><th>Project</th><th>Status</th><th className="r">Contract</th><th style={{ width: 150 }}>Billed vs contract</th><th className="r">Revenue</th><th className="r">Costs</th><th className="r">Profit</th><th className="r">Margin</th><th className="r">Owed to us</th></tr></thead>
                  <tbody>
                    {d.rows.map((x: any) => {
                      const pct = x.contractValue > 0 ? Math.min(100, (x.billed / x.contractValue) * 100) : 0;
                      return (
                        <tr key={x.id}>
                          <td><Link className="link" to={`/projects/${x.id}`}><span className="mono">{x.code}</span> · {x.name}</Link>{x.client && <div className="small muted">{x.client}</div>}</td>
                          <td><StatusBadge status={x.status} /></td>
                          <td className="r">{x.contractValue ? aed(x.contractValue) : <span className="faint">—</span>}</td>
                          <td>{x.contractValue > 0 ? <><div className="bar"><i style={{ width: `${pct}%` }} /></div><div className="small muted">{aed(x.billed)} billed · {pct.toFixed(0)}%</div></> : <span className="small muted">{aed(x.billed)} billed</span>}</td>
                          <td className="r">{neg(x.revenue)}</td><td className="r">{neg(x.totalCost)}</td>
                          <td className={`r ${x.profit < 0 ? 'neg' : ''}`}><strong>{neg(x.profit)}</strong></td>
                          <td className="r">{x.marginPct === null ? <span className="faint">—</span> : `${x.marginPct}%`}</td>
                          <td className="r">{x.outstanding ? aed(x.outstanding) : ''}</td>
                        </tr>
                      );
                    })}
                    {t && <tr className="grand"><td colSpan={4}>Total</td><td className="r">{neg(t.revenue)}</td><td className="r">{neg(t.cost)}</td><td className="r">{neg(t.profit)}</td><td className="r">{t.revenue ? `${((t.profit / t.revenue) * 100).toFixed(1)}%` : ''}</td><td className="r">{aed(t.outstanding)}</td></tr>}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        )}
      </Loading>
      <p className="small muted mt-16">Costs include materials, subcontractors, site costs, salaries and vehicle costs that were tagged to the project. Overheads not tagged to a project are not included.</p>
    </ReportShell>
  );
}

/* ------------------------------------------------------------------ vehicle costs */
const CATS = [['fuel', 'Fuel'], ['salik', 'Salik'], ['fines', 'Fines'], ['maintenance', 'Maintenance'], ['insurance', 'Insurance'], ['registration', 'Registration'], ['depreciation', 'Depreciation'], ['other', 'Other']] as const;
export function VehicleCosts() {
  const r = useReportRange({ from: () => yearStart() });
  const q = useQuery<any>(`/api/reports/vehicle-costs${qs({ from: r.from, to: r.to })}`);
  const d = q.data;
  return (
    <ReportShell title="Vehicle costs" r={r} mode="range" csvName="vehicle-costs" sub="Per vehicle and per kind of cost"
      csv={() => d ? [['Vehicle', 'Plate', 'Driver', ...CATS.map((c) => c[1]), 'Total'],
        ...d.rows.map((x: any) => [x.code, x.plate, x.driver, ...CATS.map(([k]) => aedNum(x[k])), aedNum(x.total)]),
        ['Total', '', '', ...CATS.map(([k]) => aedNum(d.totals[k])), aedNum(d.totals.total)]] : []}>
      <Loading q={q}>
        {d && (
          <Card flush>
            {d.rows.length === 0 ? <Empty title="No vehicle costs">Record fuel, Salik, fines and maintenance from the vehicle's page and they appear here.</Empty> : (
              <div className="table-wrap">
                <table className="statement">
                  <thead><tr><th>Vehicle</th><th>Driver</th>{CATS.map(([k, l]) => <th key={k} className="r">{l}</th>)}<th className="r">Total</th></tr></thead>
                  <tbody>
                    {d.rows.map((x: any) => (
                      <tr key={x.vehicleId}>
                        <td><Link className="link" to={`/vehicles/${x.vehicleId}`}><strong>{x.plate}</strong></Link> <span className="muted small">{x.code}</span></td>
                        <td>{x.driver ?? <span className="faint">No driver</span>}</td>
                        {CATS.map(([k]) => <td key={k} className={`r ${k === 'fines' && x[k] > 0 ? 'neg' : ''}`}>{x[k] ? aed(x[k]) : ''}</td>)}
                        <td className="r"><strong>{aed(x.total)}</strong></td>
                      </tr>
                    ))}
                    <tr className="grand"><td colSpan={2}>Total</td>{CATS.map(([k]) => <td key={k} className="r">{d.totals[k] ? aed(d.totals[k]) : ''}</td>)}<td className="r">{aed(d.totals.total)}</td></tr>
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

/* ------------------------------------------------------------------ payroll summary */
export function PayrollSummary() {
  const r = useReportRange({ from: () => yearStart() });
  const q = useQuery<any>(`/api/reports/payroll-summary${qs({ from: r.from, to: r.to })}`);
  const d = q.data;
  return (
    <ReportShell title="Payroll summary" r={r} mode="range" csvName="payroll-summary"
      csv={() => d ? [['Period', 'Status', 'Employees', 'Basic', 'Allowances', 'Deductions', 'Net pay', 'End-of-service provision'],
        ...d.byPeriod.map((x: any) => [x.period, x.status, x.employees, aedNum(x.basic), aedNum(x.allowances), aedNum(x.deductions), aedNum(x.net), aedNum(x.gratuity)]),
        [], ['Project', 'Cost'], ...d.byProject.map((x: any) => [x.projectCode ? `${x.projectCode} ${x.projectName}` : 'Not allocated', aedNum(x.cost)])] : []}>
      <div className="mb-24"><Notice>This report shows salaries, so it is visible only to people with payroll access. Printing or exporting it is recorded in the browser only — keep copies safe.</Notice></div>
      <Loading q={q}>
        {d && (
          <>
            <div className="grid c3 mb-24">
              <div className="stat"><div className="label">Net pay in this period</div><div className="value">{neg(d.totals.net)}</div></div>
              <div className="stat"><div className="label">End-of-service provision</div><div className="value">{neg(d.totals.gratuity)}</div><div className="hint">An estimate — confirm with a labour consultant</div></div>
              <div className="stat"><div className="label">Payroll runs</div><div className="value">{d.byPeriod.length}</div></div>
            </div>
            <Card flush className="mb-24">
              <div className="card-head"><h3>By month</h3></div>
              {d.byPeriod.length === 0 ? <Empty title="No payroll in this period" /> : (
                <table className="statement">
                  <thead><tr><th>Month</th><th>Status</th><th className="r">Staff</th><th className="r">Basic</th><th className="r">Allowances</th><th className="r">Deductions</th><th className="r">Net pay</th><th className="r">EOSB provision</th></tr></thead>
                  <tbody>
                    {d.byPeriod.map((x: any) => <tr key={x.period}><td>{fmtMonth(x.period)}</td><td><Badge tone={x.status === 'paid' ? 'green' : 'yellow'}>{x.status === 'paid' ? 'Paid' : 'Awaiting payment'}</Badge></td><td className="r">{x.employees}</td><td className="r">{aed(x.basic)}</td><td className="r">{aed(x.allowances)}</td><td className="r">{x.deductions ? neg(x.deductions) : ''}</td><td className="r"><strong>{aed(x.net)}</strong></td><td className="r">{aed(x.gratuity)}</td></tr>)}
                    <tr className="grand"><td colSpan={6}>Total</td><td className="r">{aed(d.totals.net)}</td><td className="r">{aed(d.totals.gratuity)}</td></tr>
                  </tbody>
                </table>
              )}
            </Card>
            <Card flush>
              <div className="card-head"><h3>Cost by project</h3></div>
              <table className="statement">
                <thead><tr><th>Project</th><th className="r">Salary cost</th></tr></thead>
                <tbody>{d.byProject.map((x: any, i: number) => <tr key={i}><td>{x.projectCode ? `${x.projectCode} · ${x.projectName}` : <span className="muted">Not allocated to a project</span>}</td><td className="r">{aed(x.cost)}</td></tr>)}</tbody>
              </table>
            </Card>
          </>
        )}
      </Loading>
    </ReportShell>
  );
}
