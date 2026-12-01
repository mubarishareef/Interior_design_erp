import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { api, useQuery } from '../../lib/api';
import { aed, fmtDate, fmtMonth, titleCase } from '../../lib/fmt';
import { useSession } from '../../lib/session';
import { Button, Card, Empty, Loading, Money, Notice, PageHeader, Stat, StatusBadge, Table } from '../../ui/kit';
import { EmployeeForm } from './EmployeeForm';
import { ExpiryBadge } from './expiry';

/** Last few payroll lines for this person (there is no per-employee endpoint, so read the latest runs). */
function useRecentLines(id: string) {
  const [lines, setLines] = useState<any[] | null>(null);
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const runs = await api.get<any[]>('/api/payroll/runs');
        const out: any[] = [];
        for (const r of runs.filter((x) => x.status !== 'void').slice(0, 6)) {
          const d = await api.get<any>(`/api/payroll/runs/${r.id}`);
          const l = d.lines.find((x: any) => x.employeeId === id);
          if (l) out.push({ ...l, period: r.period, status: r.status, runId: r.id });
        }
        if (live) setLines(out);
      } catch { if (live) setLines([]); }
    })();
    return () => { live = false; };
  }, [id]);
  return lines;
}

export function EmployeeDetail() {
  const { id = '' } = useParams();
  const { can } = useSession();
  const q = useQuery<any>(`/api/employees/${id}`);
  const g = useQuery<any>(`/api/employees/${id}/gratuity`);
  const recent = useRecentLines(id);
  const [edit, setEdit] = useState(false);
  const e = q.data;

  return (
    <div className="page">
      <PageHeader
        crumbs={[{ to: '/employees', label: 'Employees' }, { label: e?.code ?? '' }]}
        title={e?.name ?? 'Employee'}
        sub={e && <span>{e.designation ?? 'No designation'}{e.nationality ? ` · ${e.nationality}` : ''}{e.joinDate ? ` · joined ${fmtDate(e.joinDate)}` : ''}</span>}
        actions={e && <>{<StatusBadge status={e.status} />}{can('employees.write') && <Button icon="edit" onClick={() => setEdit(true)}>Edit</Button>}</>}
      />
      <Loading q={q}>
        {e && (
          <div className="grid bento">
            <div className="card span-3">
              <h3>Monthly pay</h3>
              <table className="t dense"><tbody>
                <tr><td>Basic salary</td><td className="r"><Money v={e.basic} /></td></tr>
                <tr><td>Housing</td><td className="r"><Money v={e.housing} /></td></tr>
                <tr><td>Transport</td><td className="r"><Money v={e.transport} /></td></tr>
                <tr><td>Other allowance</td><td className="r"><Money v={e.otherAllowance} /></td></tr>
                <tr className="total"><td>Gross per month</td><td className="r"><Money v={e.gross} /></td></tr>
              </tbody></table>
              <div className="small muted mt-8">Default project: {e.projectCode ?? 'overhead (no project)'}</div>
            </div>

            <div className="card span-3">
              <h3>Document expiry</h3>
              <dl className="kv">
                <dt>Residence visa</dt><dd><ExpiryBadge date={e.visaExpiry} /></dd>
                <dt>Emirates ID</dt><dd><ExpiryBadge date={e.eidExpiry} /></dd>
                <dt>Labour card</dt><dd><ExpiryBadge date={e.labourCardExpiry} /></dd>
                <dt>Passport</dt><dd><ExpiryBadge date={e.passportExpiry} /></dd>
              </dl>
            </div>

            <div className="card span-3">
              <h3>Bank and identity</h3>
              <dl className="kv">
                <dt>UAE phone</dt><dd>{e.phoneUae ?? <span className="faint">Not set</span>}</dd>
                <dt>Home-country phone</dt><dd>{e.phoneHome ?? <span className="faint">Not set</span>}</dd>
                <dt>Bank</dt><dd>{e.bankName ?? <span className="faint">Not set</span>}</dd>
                <dt>IBAN</dt><dd className="mono">{e.ibanMasked ?? <span className="faint">Not set</span>}</dd>
                <dt>Emirates ID no.</dt><dd className="mono">{e.emiratesIdMasked ?? <span className="faint">Not set</span>}</dd>
                <dt>Passport no.</dt><dd className="mono">{e.passportMasked ?? <span className="faint">Not set</span>}</dd>
                <dt>WPS agent ID</dt><dd>{e.wpsAgentId ?? <span className="faint">Not set</span>}</dd>
              </dl>
              <div className="small muted mt-8">Numbers are stored encrypted. Use Edit → Reveal to see them in full; that action is logged.</div>
            </div>

            <div className="card span-3">
              <h3>End-of-service estimate</h3>
              <Loading q={g}>
                {g.data && (
                  <>
                    <div className="display" style={{ fontSize: 30 }}>AED {aed(g.data.estimate)}</div>
                    <div className="small muted mt-8">{g.data.yearsOfService} years of service · {g.data.entitlementDays} days of basic · as at {fmtDate(g.data.asOf)}</div>
                    <div className="mt-16"><Notice tone="warn">{g.data.note}</Notice></div>
                  </>
                )}
              </Loading>
              {!e.gratuityEligible && <div className="small muted mt-8">This employee is marked as not eligible for gratuity.</div>}
            </div>

            <div className="card flush span-6">
              <div className="card-head"><h3>Recent payroll</h3></div>
              {recent === null ? <div className="empty"><span className="spin" /></div> : (
                <Table dense rows={recent} rowKey={(r) => r.runId}
                  empty={<Empty title="No payroll yet">This employee has not been included in a payroll run.</Empty>}
                  cols={[
                    { key: 'period', header: 'Month', render: (r) => fmtMonth(r.period) },
                    { key: 'gross', header: 'Gross', align: 'r', render: (r) => <Money v={r.basic + r.allowances} /> },
                    { key: 'ded', header: 'Deductions', align: 'r', render: (r) => <Money v={r.deductions} blank /> },
                    { key: 'net', header: 'Net pay', align: 'r', render: (r) => <Money v={r.net} /> },
                    { key: 'gr', header: 'Gratuity provision', align: 'r', render: (r) => <Money v={r.gratuityProvision} /> },
                    { key: 'status', header: 'Run', render: (r) => <span>{titleCase(r.status)}</span> },
                  ]} />
              )}
            </div>
          </div>
        )}
      </Loading>
      {edit && <EmployeeForm employeeId={id} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); q.reload(); g.reload(); }} />}
      {!q.loading && !e && !q.error && <Empty title="Employee not found" />}
    </div>
  );
}
