import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, qs, useQuery } from '../../lib/api';
import { aed, fmtDate, todayStr } from '../../lib/fmt';
import { customers, useLookups } from '../../lib/lookups';
import { useSession } from '../../lib/session';
import { Badge, Button, Card, Combobox, DateInput, Empty, ErrorNote, Field, Input, Loading, Modal, MoneyInput, Notice, PageHeader, Select, Spinner, Stat, StatusBadge, Table, useToast } from '../../ui/kit';

const STATUSES = [['active', 'Active'], ['on_hold', 'On hold'], ['completed', 'Completed'], ['cancelled', 'Cancelled']] as const;

function Progress({ value, max }: { value: number; max: number }) {
  if (!max) return <span className="faint">no contract value</span>;
  const pct = Math.max(0, Math.min(100, Math.round((value / max) * 100)));
  return <div className="row" style={{ gap: 8 }}><div className={`progress grow ${value > max ? 'over' : ''}`}><i style={{ width: `${pct}%` }} /></div><span className="small muted nowrap">{Math.round((value / max) * 100)}%</span></div>;
}

function ProjectModal({ project, onClose, onSaved }: { project: any | null; onClose: () => void; onSaved: () => void }) {
  const { parties, reload } = useLookups();
  const toast = useToast();
  const [f, setF] = useState({ name: project?.name ?? '', clientId: (project?.clientId ?? null) as string | null, contractValue: (project?.contractValue ?? 0) as number | null, status: project?.status ?? 'active', startDate: project?.startDate ?? '', endDate: project?.endDate ?? '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const save = async () => {
    setErr(null);
    if (!f.name.trim()) return setErr('Give the project a name.');
    if (f.startDate && f.endDate && f.endDate < f.startDate) return setErr('The end date is before the start date.');
    setBusy(true);
    const body = { name: f.name.trim(), clientId: f.clientId, contractValue: f.contractValue ?? 0, status: f.status, startDate: f.startDate || null, endDate: f.endDate || null };
    try {
      if (project) await api.put(`/api/projects/${project.id}`, body); else await api.post('/api/projects', body);
      await reload('projects'); toast.ok('Project saved'); onSaved(); onClose();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <Modal title={project ? `Edit ${project.code}` : 'New project'} onClose={onClose} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={save}>Save</Button></>}>
      <div className="form-grid">
        <Field label="Project name"><Input autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Palm Villa full fit-out" /></Field>
        <Field label="Client" className="s6"><Combobox value={f.clientId} onChange={(v) => setF({ ...f, clientId: v })} allowClear placeholder="None" options={customers(parties).map((p) => ({ id: p.id, label: p.name }))} /></Field>
        <Field label="Contract value (AED)" className="s6"><MoneyInput value={f.contractValue} onChange={(v) => setF({ ...f, contractValue: v })} placeholder="0.00" /></Field>
        <Field label="Status" className="s4"><Select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>{STATUSES.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
        <Field label="Start" className="s4"><DateInput value={f.startDate} onChange={(e) => setF({ ...f, startDate: e.target.value })} /></Field>
        <Field label="End" className="s4"><DateInput value={f.endDate} onChange={(e) => setF({ ...f, endDate: e.target.value })} /></Field>
        <ErrorNote error={err} />
      </div>
    </Modal>
  );
}

export function ProjectList() {
  const nav = useNavigate();
  const { can } = useSession();
  // Profit figures come from the reports, which only people with report access may read. Everyone else gets the plain project list
  // (and the page never asks for something the server will refuse).
  const money = can('reports.read');
  const rep = useQuery<{ rows: any[] }>(money ? '/api/reports/projects' : null);
  const base = useQuery<any[]>('/api/projects');
  const [edit, setEdit] = useState<any | 'new' | null>(null);
  const [status, setStatus] = useState('');
  const source = money ? rep.data?.rows ?? [] : base.data ?? [];
  const rows = source.filter((r) => !status || r.status === status);
  const listLoading = money ? rep.loading && !rep.data : base.loading && !base.data;
  const listError = money ? rep.error : base.error;
  const reloadAll = () => { rep.reload(); base.reload(); };
  return (
    <div className="page">
      <PageHeader title="Projects" sub="Each fit-out is a project. Costs and revenue tagged to it show here, so you can see whether it is making money."
        actions={can('masters.write') && <Button variant="primary" icon="plus" onClick={() => setEdit('new')}>New project</Button>} />
      <Card flush>
        <div className="filter-bar"><Select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status"><option value="">All projects</option>{STATUSES.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></div>
        {listLoading ? <Spinner /> : listError ? <div style={{ padding: 16 }}><ErrorNote error={listError} /></div> : (
          <Table rows={rows} rowKey={(r) => r.id} onRowClick={(r) => nav(`/projects/${r.id}`)}
            empty={<Empty title="No projects yet" action={can('masters.write') && <Button icon="plus" onClick={() => setEdit('new')}>Create a project</Button>}>Create one per client job, then pick it on invoices, bills and expenses.</Empty>}
            cols={[
              { key: 'c', header: 'Code', render: (r) => <span className="mono">{r.code}</span> },
              { key: 'n', header: 'Project', render: (r) => <span><strong>{r.name}</strong><div className="small muted">{r.client ?? 'No client'}</div></span> },
              { key: 'st', header: 'Status', render: (r) => <StatusBadge status={r.status} /> },
              ...(money ? [{ key: 'cv', header: 'Contract', align: 'r' as const, render: (r: any) => aed(r.contractValue, { blank: true }) }] : []),
              ...(money ? [
                { key: 'b', header: 'Billed', width: 190, render: (r: any) => <div><div className="num" style={{ textAlign: 'left' }}>{aed(r.billed)}</div><Progress value={r.billed} max={r.contractValue} /></div> },
                { key: 'rv', header: 'Revenue', align: 'r' as const, render: (r: any) => aed(r.revenue) },
                { key: 'cs', header: 'Cost', align: 'r' as const, render: (r: any) => aed(r.totalCost) },
                { key: 'p', header: 'Profit', align: 'r' as const, render: (r: any) => <strong className={r.profit < 0 ? 'neg' : ''}>{aed(r.profit, { parens: true })}</strong> },
                { key: 'm', header: 'Margin', align: 'r' as const, render: (r: any) => (r.marginPct === null ? <span className="faint">—</span> : `${r.marginPct}%`) },
                { key: 'o', header: 'Unpaid', align: 'r' as const, render: (r: any) => (r.outstanding > 0 ? aed(r.outstanding) : <span className="faint">—</span>) },
              ] : []),
              { key: 'e', header: '', align: 'r', render: (r) => can('masters.write') && <Button size="sm" variant="ghost" icon="edit" aria-label={`Edit ${r.code}`} onClick={(e) => { e.stopPropagation(); setEdit((base.data ?? []).find((b) => b.id === r.id) ?? r); }} /> },
            ]} />
        )}
      </Card>
      {edit && <ProjectModal project={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onSaved={reloadAll} />}
    </div>
  );
}

export function ProjectDetail() {
  const { id } = useParams();
  const { can } = useSession();
  const money = can('reports.read');
  const rep = useQuery<{ rows: any[] }>(money ? '/api/reports/projects' : null);
  const base = useQuery<any[]>('/api/projects');
  const pl = useQuery<any>(id && can('reports.read') ? `/api/reports/profit-loss${qs({ projectId: id, from: '2000-01-01', to: todayStr() })}` : null);
  const docs = useQuery<any[]>(can('sales.read') ? '/api/sales-docs' : null);
  const [edit, setEdit] = useState(false);
  if (!money) {
    // No report access: show the project's basic details only (the money figures are not requested at all).
    const b = base.data?.find((x) => x.id === id);
    if (base.loading && !base.data) return <div className="page"><Loading q={base}>{null}</Loading></div>;
    if (!b) return <div className="page"><PageHeader title="Project not found" /><Notice tone="warn">That project does not exist in this company.</Notice></div>;
    return (
      <div className="page">
        <PageHeader crumbs={[{ to: '/projects', label: 'Projects' }, { label: b.code }]} title={b.name} sub={<>{b.client ?? 'No client'} · <StatusBadge status={b.status} /></>}
          actions={can('masters.write') && <Button icon="edit" onClick={() => setEdit(true)}>Edit</Button>} />
        <Notice>Profit, billing and cost figures for a project are shown to people with report access.</Notice>
        {edit && <ProjectModal project={b} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); base.reload(); }} />}
      </div>
    );
  }
  const p = rep.data?.rows.find((r) => r.id === id);
  if (rep.loading && !rep.data) return <div className="page"><Loading q={rep}>{null}</Loading></div>;
  if (!p) return <div className="page"><PageHeader title="Project not found" /><Notice tone="warn">That project does not exist in this company.</Notice></div>;
  const mine = (docs.data ?? []).filter((d) => d.projectId === id && d.status !== 'void' && d.status !== 'draft' && d.kind !== 'PROFORMA');
  const collected = p.billed - p.outstanding;
  const section = (title: string, rows: { code: string; name: string; amount: number }[], total: number) => rows.length === 0 ? null : [
    <tr key={title} className="group"><td colSpan={2}>{title}</td></tr>,
    ...rows.map((r) => <tr key={r.code}><td><span className="mono">{r.code}</span> {r.name}</td><td className="r">{aed(r.amount)}</td></tr>),
    <tr key={`${title}-t`} className="total"><td>Total {title.toLowerCase()}</td><td className="r">{aed(total)}</td></tr>,
  ];
  const t = pl.data?.totals;
  return (
    <div className="page">
      <PageHeader crumbs={[{ to: '/projects', label: 'Projects' }, { label: p.code }]} title={p.name} sub={<>{p.client ?? 'No client'} · <StatusBadge status={p.status} /></>}
        actions={<>
          {can('reports.read') && <Link className="btn secondary" to={`/reports/profit-loss?projectId=${id}`}>Full P&amp;L report</Link>}
          {can('masters.write') && <Button icon="edit" onClick={() => setEdit(true)}>Edit</Button>}
        </>} />
      <div className="grid c4">
        <Stat label="Contract value" value={`AED ${aed(p.contractValue)}`} hint={p.contractRemaining !== null && p.contractValue ? `AED ${aed(Math.max(0, p.contractRemaining))} still to recognise` : 'No contract value set'} />
        <Stat label="Billed to client" value={`AED ${aed(p.billed)}`} hint={p.contractValue ? `${Math.round((p.billed / p.contractValue) * 100)}% of contract` : undefined} />
        <Stat label="Collected" value={`AED ${aed(collected)}`} hint={p.outstanding > 0 ? `AED ${aed(p.outstanding)} still unpaid` : 'Nothing outstanding'} />
        <Stat label="Profit to date" value={`AED ${aed(p.profit, { parens: true })}`} tone={p.profit < 0 ? 'neg' : 'pos'} hint={p.marginPct === null ? undefined : `${p.marginPct}% margin`} />
      </div>
      <div className="grid c2 mt-24">
        <Card flush>
          <div className="card-head"><h3>Profit and loss</h3><span className="small muted">All time</span></div>
          {!can('reports.read') ? <div style={{ padding: 16 }}><Notice>The profit and loss needs report access.</Notice></div> : pl.loading && !pl.data ? <Spinner /> : pl.error ? <div style={{ padding: 16 }}><ErrorNote error={pl.error} /></div> : (
            <table className="t dense"><tbody>
              {section('Revenue', pl.data.revenue, t.revenue)}
              {section('Direct costs', pl.data.direct, t.direct)}
              {t.grossProfit !== undefined && <tr className="total"><td>Gross profit</td><td className="r">{aed(t.grossProfit, { parens: true })}</td></tr>}
              {section('Overheads and people', pl.data.overhead, t.overhead)}
              {section('Vehicle costs', pl.data.vehicle, t.vehicle)}
              <tr className="total"><td>Net profit</td><td className={`r ${t.netProfit < 0 ? 'neg' : ''}`}>{aed(t.netProfit, { parens: true })}</td></tr>
            </tbody></table>
          )}
        </Card>
        <Card flush>
          <div className="card-head"><h3>Invoices and credit notes</h3></div>
          {docs.loading && !docs.data ? <Spinner /> : (
            <Table dense rows={mine} rowKey={(d) => d.id} empty={<div className="empty">Nothing billed to this project yet.</div>} cols={[
              { key: 'n', header: 'Number', render: (d) => <Link className="link mono" to={`/sales/${d.id}`}>{d.docNo}</Link> },
              { key: 'k', header: '', render: (d) => (d.kind === 'CREDIT_NOTE' ? <Badge tone="yellow">Credit</Badge> : null) },
              { key: 'd', header: 'Date', render: (d) => fmtDate(d.docDate) },
              { key: 'g', header: 'Total', align: 'r', render: (d) => aed(d.gross) },
              { key: 'o', header: 'Unpaid', align: 'r', render: (d) => (d.kind === 'TAX_INVOICE' && d.outstanding > 0 ? aed(d.outstanding) : <span className="faint">—</span>) },
            ]} />
          )}
        </Card>
      </div>
      {edit && <ProjectModal project={(base.data ?? []).find((b) => b.id === id) ?? p} onClose={() => setEdit(false)} onSaved={() => { rep.reload(); base.reload(); }} />}
    </div>
  );
}
