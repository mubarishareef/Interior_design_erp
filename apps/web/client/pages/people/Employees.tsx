import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '../../lib/api';
import { useSession } from '../../lib/session';
import { Button, Card, Col, Empty, ErrorNote, Loading, Money, PageHeader, Segmented, Stat, StatusBadge, Table } from '../../ui/kit';
import { EmployeeForm } from './EmployeeForm';
import { nearest, ExpiryBadge } from './expiry';

export function Employees() {
  const { can } = useSession();
  const nav = useNavigate();
  const list = useQuery<any[]>('/api/employees');
  const exp = useQuery<any[]>('/api/employees-expiries?days=60');
  const [form, setForm] = useState<'new' | null>(null);
  const [filter, setFilter] = useState<'active' | 'inactive' | 'all'>('active');

  const rows = useMemo(() => (list.data ?? []).filter((e) => filter === 'all' || e.status === filter), [list.data, filter]);
  const active = (list.data ?? []).filter((e) => e.status === 'active');
  const gross = active.reduce((t, e) => t + e.gross, 0);
  const soon = (exp.data ?? []).filter((x) => x.daysLeft <= 30).length;

  const cols: Col<any>[] = [
    { key: 'code', header: 'Code', width: 90, render: (e) => <span className="mono">{e.code}</span> },
    { key: 'name', header: 'Employee', render: (e) => <div><div style={{ color: 'var(--ink)', fontWeight: 500 }}>{e.name}</div><div className="small muted">{e.designation ?? ''}</div></div> },
    { key: 'phone', header: 'Phone', render: (e) => <div className="small">{e.phoneUae ?? <span className="faint">—</span>}{e.phoneHome && <div className="muted">{e.phoneHome}</div>}</div> },
    { key: 'project', header: 'Project', render: (e) => e.projectCode ?? <span className="faint">Overhead</span> },
    { key: 'gross', header: 'Gross / month', align: 'r', render: (e) => <Money v={e.gross} /> },
    {
      key: 'exp', header: 'Nearest document expiry',
      render: (e) => <ExpiryBadge date={nearest([e.visaExpiry, e.eidExpiry, e.labourCardExpiry, e.passportExpiry])} />,
    },
    { key: 'status', header: 'Status', render: (e) => <StatusBadge status={e.status} /> },
  ];

  return (
    <div className="page">
      <PageHeader
        title="Employees"
        sub="Pay and identity details are visible to HR and administrators only. IBAN and ID numbers are stored encrypted."
        actions={can('employees.write') && <Button variant="primary" icon="plus" onClick={() => setForm('new')}>Add employee</Button>}
      />

      <div className="grid c3 mb-24">
        <Stat label="Active employees" value={active.length} />
        <Stat label="Gross payroll per month" value={<span>AED <Money v={gross} /></span>} hint="From the employee records, before deductions" />
        <Stat label="Documents expiring within 30 days" value={soon} tone={soon ? 'neg' : undefined} hint={soon ? 'See the list below' : 'Nothing urgent'} />
      </div>

      {(exp.data?.length ?? 0) > 0 && (
        <Card className="mb-24" flush>
          <div className="card-head"><h3>Needs attention — next 60 days</h3><span className="small muted">{exp.data!.length} document{exp.data!.length === 1 ? '' : 's'}</span></div>
          <Table dense rows={exp.data!} rowKey={(x, i) => `${x.id}-${x.doc}-${i}`} onRowClick={(x) => nav(`/employees/${x.id}`)}
            cols={[
              { key: 'name', header: 'Employee', render: (x) => <span>{x.name} <span className="faint mono">{x.code}</span></span> },
              { key: 'doc', header: 'Document' },
              { key: 'expiry', header: 'Expires', render: (x) => <ExpiryBadge date={x.expiry} /> },
            ]} />
        </Card>
      )}

      <Card flush>
        <div className="toolbar">
          <Segmented value={filter} onChange={setFilter} options={[{ id: 'active', label: 'Active' }, { id: 'inactive', label: 'Inactive' }, { id: 'all', label: 'All' }]} />
          <span className="grow" />
          <span className="small muted">{rows.length} shown</span>
        </div>
        <Loading q={list}>
          <Table cols={cols} rows={rows} rowKey={(e) => e.id} onRowClick={(e) => nav(`/employees/${e.id}`)}
            empty={<Empty title="No employees yet" action={can('employees.write') && <Button variant="primary" icon="plus" onClick={() => setForm('new')}>Add the first employee</Button>}>Add your team to run payroll and track visas.</Empty>} />
        </Loading>
        <ErrorNote error={list.error} />
      </Card>

      {form && <EmployeeForm employeeId={null} onClose={() => setForm(null)} onSaved={(id) => { setForm(null); list.reload(); exp.reload(); if (id) nav(`/employees/${id}`); }} />}
    </div>
  );
}

