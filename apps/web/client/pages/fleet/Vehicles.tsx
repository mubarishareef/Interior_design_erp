import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, useQuery } from '../../lib/api';
import { fmtMonth, monthEnd, todayStr } from '../../lib/fmt';
import { useLookups } from '../../lib/lookups';
import { useSession } from '../../lib/session';
import { Button, Card, Empty, ErrorNote, Field, Input, Loading, Modal, Money, Notice, PageHeader, Segmented, Stat, StatusBadge, Table, useToast } from '../../ui/kit';
import { ExpiryBadge } from '../people/expiry';
import { VehicleForm } from './VehicleForm';

function DepreciationModal({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const [period, setPeriod] = useState(todayStr().slice(0, 7));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<{ vehicles: number; total: number } | null>(null);
  const go = async () => {
    setBusy(true); setErr(null);
    try { const r = await api.post<any>('/api/vehicles/depreciation', { period }); setDone(r); toast.ok('Depreciation posted'); }
    catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <Modal title="Post vehicle depreciation" onClose={onClose} footer={<>
      <Button variant="ghost" onClick={onClose}>{done ? 'Close' : 'Cancel'}</Button>
      {!done && <Button variant="primary" loading={busy} onClick={go}>Post for {period && /^\d{4}-\d{2}$/.test(period) ? fmtMonth(period) : 'month'}</Button>}
    </>}>
      <div className="col gap-16">
        <p style={{ margin: 0 }}>Books one month of straight-line depreciation for every vehicle that has a purchase cost, dated the last day of the month ({/^\d{4}-\d{2}$/.test(period) ? monthEnd(`${period}-01`) : '—'}). It can be posted only once per month.</p>
        <Field label="Month"><Input type="month" value={period} onChange={(e) => setPeriod(e.target.value)} style={{ maxWidth: 200 }} /></Field>
        {done && <Notice tone="good">Posted AED <Money v={done.total} /> across {done.vehicles} vehicle{done.vehicles === 1 ? '' : 's'}.</Notice>}
        <ErrorNote error={err} />
      </div>
    </Modal>
  );
}

export function Vehicles() {
  const { can } = useSession();
  const nav = useNavigate();
  const { reload } = useLookups();
  const list = useQuery<any[]>('/api/vehicles');
  const alerts = useQuery<any[]>('/api/vehicles-expiries?days=60');
  const [form, setForm] = useState<'new' | null>(null);
  const [dep, setDep] = useState(false);
  const [filter, setFilter] = useState<'active' | 'all'>('active');
  const all = list.data ?? [];
  const rows = all.filter((v) => filter === 'all' || v.status !== 'sold');
  const urgent = (alerts.data ?? []).filter((a) => a.daysLeft <= 30).length;
  const refresh = () => { list.reload(); alerts.reload(); void reload('vehicles'); };

  return (
    <div className="page">
      <PageHeader title="Vehicles" sub="Registration and insurance dates, who drives what, and what each vehicle costs you."
        actions={<>
          {can('journal.post') && <Button icon="clock" onClick={() => setDep(true)}>Post depreciation</Button>}
          {can('vehicles.write') && <Button variant="primary" icon="plus" onClick={() => setForm('new')}>Add vehicle</Button>}
        </>} />

      <div className="grid c3 mb-24">
        <Stat label="Vehicles in service" value={all.filter((v) => v.status === 'active').length} hint={`${all.filter((v) => v.status === 'maintenance').length} in maintenance`} />
        <Stat label="Expiring within 30 days" value={urgent} tone={urgent ? 'neg' : undefined} hint="Mulkiya or insurance" />
        <Stat label="Total running cost to date" value={<span>AED <Money v={all.reduce((t, v) => t + v.totalCost, 0)} /></span>} hint="Fuel, Salik, fines, repairs, insurance, depreciation" />
      </div>

      {(alerts.data?.length ?? 0) > 0 && (
        <Card flush className="mb-24">
          <div className="card-head"><h3>Needs attention — next 60 days</h3></div>
          <Table dense rows={alerts.data!} rowKey={(a, i) => `${a.id}-${a.doc}-${i}`} onRowClick={(a) => nav(`/vehicles/${a.id}`)}
            cols={[
              { key: 'plate', header: 'Vehicle', render: (a) => <span><strong style={{ color: 'var(--ink)' }}>{a.plate}</strong> <span className="muted">{[a.make, a.model].filter(Boolean).join(' ')}</span></span> },
              { key: 'doc', header: 'Document' },
              { key: 'driver', header: 'Driver', render: (a) => a.driverName ?? <span className="faint">Nobody assigned</span> },
              { key: 'expiry', header: 'Expires', render: (a) => <ExpiryBadge date={a.expiry} /> },
            ]} />
        </Card>
      )}

      <Card flush>
        <div className="toolbar"><Segmented value={filter} onChange={setFilter} options={[{ id: 'active', label: 'In use' }, { id: 'all', label: 'Including sold' }]} /><span className="grow" /><span className="small muted">{rows.length} vehicles</span></div>
        <Loading q={list}>
          <Table rows={rows} rowKey={(v) => v.id} onRowClick={(v) => nav(`/vehicles/${v.id}`)}
            empty={<Empty title="No vehicles yet" action={can('vehicles.write') && <Button variant="primary" onClick={() => setForm('new')}>Add a vehicle</Button>}>Register your fleet to track expiry dates and costs.</Empty>}
            cols={[
              { key: 'plate', header: 'Vehicle', render: (v) => <div><div style={{ color: 'var(--ink)', fontWeight: 600 }}>{v.plate}</div><div className="small muted">{[v.make, v.model, v.year].filter(Boolean).join(' ')}</div></div> },
              { key: 'driver', header: 'Driver', render: (v) => v.driverName ?? <span className="faint">Nobody assigned</span> },
              { key: 'project', header: 'Project', render: (v) => v.projectCode ?? <span className="faint">None</span> },
              { key: 'mulkiya', header: 'Mulkiya', render: (v) => <ExpiryBadge date={v.mulkiyaExpiry} hideDate /> },
              { key: 'ins', header: 'Insurance', render: (v) => <ExpiryBadge date={v.insuranceExpiry} hideDate /> },
              { key: 'cost', header: 'Cost to date', align: 'r', render: (v) => <Money v={v.totalCost} /> },
              { key: 'status', header: 'Status', render: (v) => <StatusBadge status={v.status} /> },
            ]} />
        </Loading>
        <ErrorNote error={list.error} />
      </Card>

      {form && <VehicleForm vehicle={null} onClose={() => setForm(null)} onSaved={(id) => { setForm(null); refresh(); if (id) nav(`/vehicles/${id}`); }} />}
      {dep && <DepreciationModal onClose={() => { setDep(false); refresh(); }} />}
    </div>
  );
}
