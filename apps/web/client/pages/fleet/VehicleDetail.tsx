import { useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { api, useQuery } from '../../lib/api';
import { fmtDate, todayStr } from '../../lib/fmt';
import { suppliers, useLookups } from '../../lib/lookups';
import { useSession } from '../../lib/session';
import { Button, Card, Combobox, DateInput, Empty, ErrorNote, Field, Input, Loading, Modal, Money, MoneyInput, Notice, PageHeader, ReasonModal, Select, Stat, StatusBadge, Table, useToast } from '../../ui/kit';
import { ExpiryBadge } from '../people/expiry';
import { VehicleForm } from './VehicleForm';

const CATEGORIES: { id: string; label: string }[] = [
  { id: 'fuel', label: 'Fuel' }, { id: 'salik', label: 'Salik / tolls' }, { id: 'fines', label: 'Traffic fine' }, { id: 'maintenance', label: 'Maintenance and repairs' },
  { id: 'insurance', label: 'Insurance' }, { id: 'registration', label: 'Registration (Mulkiya renewal)' }, { id: 'other', label: 'Other' },
];

function CostModal({ vehicle, onClose, onDone }: { vehicle: any; onClose: () => void; onDone: () => void }) {
  const { can } = useSession();
  const { taxCodes, accounts, parties, projects } = useLookups();
  const toast = useToast();
  const banks = accounts.filter((a) => a.isBank);
  const defaultTax = taxCodes.find((t) => t.code === 'SR')?.id ?? '';
  const [f, setF] = useState({ category: 'fuel', date: todayStr(), description: '', amount: null as number | null, taxCodeId: defaultTax, paidFromAccountId: banks[0]?.id ?? '', supplierId: null as string | null, projectId: vehicle.projectId ?? (null as string | null) });
  const [busy, setBusy] = useState<'draft' | 'post' | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }));
  const fine = f.category === 'fines';
  const supplier = parties.find((p) => p.id === f.supplierId);
  const tc = taxCodes.find((t) => t.id === f.taxCodeId);

  const save = async (post: boolean) => {
    setErr(null);
    if (!f.amount || f.amount <= 0) return setErr('Enter the amount before VAT');
    if (!f.paidFromAccountId) return setErr('Choose the bank or cash account it was paid from');
    if (!fine && !f.taxCodeId) return setErr('Choose a tax treatment');
    setBusy(post ? 'post' : 'draft');
    try {
      await api.post(`/api/vehicles/${vehicle.id}/costs`, {
        date: f.date, category: f.category, description: f.description.trim() || null, amount: f.amount,
        taxCodeId: fine ? null : f.taxCodeId, paidFromAccountId: f.paidFromAccountId, supplierId: f.supplierId, projectId: f.projectId, postNow: post,
      });
      toast.ok(post ? 'Cost posted' : 'Cost saved as a draft expense');
      onDone();
    } catch (e: any) { setErr(e.message); } finally { setBusy(null); }
  };

  return (
    <Modal wide title={`Add cost — ${vehicle.plate}`} onClose={onClose} footer={<>
      <Button variant="ghost" onClick={onClose}>Cancel</Button>
      <Button loading={busy === 'draft'} disabled={!!busy} onClick={() => save(false)}>Save as draft</Button>
      {can('purchases.post') && <Button variant="primary" loading={busy === 'post'} disabled={!!busy} onClick={() => save(true)}>Save and post</Button>}
    </>}>
      <div className="col gap-16">
        <div className="form-grid">
          <Field label="Type of cost" className="s4"><Select value={f.category} onChange={(e) => set({ category: e.target.value })}>{CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</Select></Field>
          <Field label="Date" className="s4"><DateInput value={f.date} onChange={(e) => set({ date: e.target.value })} /></Field>
          <Field label="Amount before VAT (AED)" className="s4"><MoneyInput value={f.amount} onChange={(v) => set({ amount: v })} placeholder="0.00" autoFocus /></Field>
          <Field label="Description" className="s12"><Input value={f.description} onChange={(e) => set({ description: e.target.value })} placeholder={`${vehicle.plate} — ${CATEGORIES.find((c) => c.id === f.category)?.label.toLowerCase()}`} /></Field>
          {fine ? (
            <div className="s8"><Notice>Traffic fines are outside the VAT system: no VAT is charged and none can be reclaimed.</Notice></div>
          ) : (
            <Field label="Tax treatment" className="s4">
              <Select value={f.taxCodeId} onChange={(e) => set({ taxCodeId: e.target.value })}>
                <option value="">Choose</option>
                {taxCodes.map((t) => <option key={t.id} value={t.id}>{t.code} — {t.name}</option>)}
              </Select>
            </Field>
          )}
          <Field label="Paid from" className="s4"><Select value={f.paidFromAccountId} onChange={(e) => set({ paidFromAccountId: e.target.value })}>{banks.map((b) => <option key={b.id} value={b.id}>{b.code} · {b.name}</option>)}</Select></Field>
          <Field label="Supplier (optional)" className="s6"><Combobox value={f.supplierId} allowClear onChange={(v) => set({ supplierId: v })} placeholder="e.g. the fuel station" options={suppliers(parties).filter((p) => p.isActive).map((p) => ({ id: p.id, label: p.name, sub: p.trn ?? 'no TRN' }))} /></Field>
          <Field label="Project (optional)" className="s6"><Combobox value={f.projectId} allowClear onChange={(v) => set({ projectId: v })} placeholder="Use the vehicle's project" options={projects.filter((p) => p.status === 'active').map((p) => ({ id: p.id, label: p.code, sub: p.name }))} /></Field>
        </div>
        {!fine && tc?.treatment === 'standard' && !supplier?.trn && (
          <Notice tone="warn">5% VAT can only be reclaimed with the supplier's TRN and a tax invoice. Choose a supplier that has a TRN, or pick a different tax treatment (for example "Supplier not VAT-registered").</Notice>
        )}
        <div className="small muted">This creates an ordinary expense: it reduces the bank account, books the cost to the vehicle (and project), and reclaims input VAT where allowed. Drafts can be posted later from Expenses.</div>
        <ErrorNote error={err} />
      </div>
    </Modal>
  );
}

function Documents({ vehicleId, items, onChange }: { vehicleId: string; items: any[]; onChange: () => void }) {
  const { can } = useSession();
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [del, setDel] = useState<any>(null);
  const pick = async (file?: File) => {
    if (!file) return;
    setErr(null);
    if (file.size > 5 * 1024 * 1024) return setErr('That file is over 5 MB');
    setBusy(true);
    try { await api.upload(`/api/attachments?entityType=vehicle&entityId=${vehicleId}`, file); toast.ok('Document uploaded'); onChange(); }
    catch (e: any) { setErr(e.message); } finally { setBusy(false); if (input.current) input.current.value = ''; }
  };
  return (
    <Card>
      <div className="row mb-16"><h3 className="grow" style={{ margin: 0 }}>Documents</h3>
        {can('attachments.write') && <><input ref={input} type="file" accept="application/pdf,image/png,image/jpeg" hidden onChange={(e) => pick(e.target.files?.[0])} /><Button size="sm" icon="upload" loading={busy} onClick={() => input.current?.click()}>Upload</Button></>}
      </div>
      {items.length === 0 ? <div className="small muted">No documents yet. Keep a scan of the Mulkiya and insurance certificate here (PDF, PNG or JPEG, up to 5 MB).</div> : (
        <div className="col gap-8">
          {items.map((a) => (
            <div key={a.id} className="row">
              <a className="link grow" href={`/api/attachments/${a.id}`} download>{a.filename}</a>
              <span className="small muted">{(a.sizeBytes / 1024).toFixed(0)} KB · {fmtDate(a.createdAt)}</span>
              {can('attachments.write') && <Button variant="ghost" size="sm" icon="trash" aria-label={`Delete ${a.filename}`} onClick={() => setDel(a)} />}
            </div>
          ))}
        </div>
      )}
      <div className="mt-8"><ErrorNote error={err} /></div>
      {del && <ReasonModal title="Delete document" danger confirmLabel="Delete" message={<span>Delete <strong>{del.filename}</strong>? This cannot be undone.</span>}
        onConfirm={async () => { await api.del(`/api/attachments/${del.id}`); toast.ok('Document deleted'); onChange(); }} onClose={() => setDel(null)} />}
    </Card>
  );
}

export function VehicleDetail() {
  const { id = '' } = useParams();
  const { can } = useSession();
  const { reload } = useLookups();
  const q = useQuery<any>(`/api/vehicles/${id}`);
  const [edit, setEdit] = useState(false);
  const [cost, setCost] = useState(false);
  const v = q.data;
  const year = todayStr().slice(0, 4);

  const summary = useMemo(() => {
    const m = new Map<string, { name: string; total: number }>();
    for (const c of v?.costs ?? []) {
      if (!String(c.date).startsWith(year)) continue;
      const g = m.get(c.accountCode) ?? { name: c.category, total: 0 };
      g.total += c.amount; m.set(c.accountCode, g);
    }
    return [...m.values()].sort((a, b) => b.total - a.total);
  }, [v, year]);
  const total = (v?.costs ?? []).reduce((t: number, c: any) => t + c.amount, 0);
  const yearTotal = summary.reduce((t, s) => t + s.total, 0);
  const done = () => { q.reload(); void reload('vehicles'); };

  return (
    <div className="page">
      <PageHeader crumbs={[{ to: '/vehicles', label: 'Vehicles' }, { label: v?.plate ?? '' }]} title={v?.plate ?? 'Vehicle'}
        sub={v && [v.make, v.model, v.year].filter(Boolean).join(' ') + (v.color ? ` · ${v.color}` : '') + (v.emirate ? ` · ${v.emirate}` : '')}
        actions={v && <><StatusBadge status={v.status} />{can('vehicles.costs') && <Button icon="plus" onClick={() => setCost(true)}>Add cost</Button>}{can('vehicles.write') && <Button icon="edit" onClick={() => setEdit(true)}>Edit</Button>}</>} />
      <Loading q={q}>
        {v && (
          <div className="grid bento">
            <div className="stat span-2"><div className="label">Mulkiya (registration)</div><div className="mt-8"><ExpiryBadge date={v.mulkiyaExpiry} /></div></div>
            <div className="stat span-2"><div className="label">Insurance{v.insuranceCompany ? ` — ${v.insuranceCompany}` : ''}</div><div className="mt-8"><ExpiryBadge date={v.insuranceExpiry} /></div>{v.insurancePolicy && <div className="hint">Policy {v.insurancePolicy}</div>}</div>
            <Stat label="Cost to date" value={<span>AED <Money v={total} /></span>} hint={`AED ${(yearTotal / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })} in ${year}`} />

            <div className="card span-3">
              <h3>Facts</h3>
              <dl className="kv">
                <dt>Driver</dt><dd>{v.driverName ?? <span className="faint">Nobody assigned</span>}</dd>
                <dt>Project</dt><dd>{v.projectCode ?? <span className="faint">None</span>}</dd>
                <dt>Chassis</dt><dd className="mono">{v.chassisNo ?? '—'}</dd>
                <dt>Purchased</dt><dd>{v.purchaseDate ? fmtDate(v.purchaseDate) : '—'}{v.purchaseCost ? <span> · AED <Money v={v.purchaseCost} /></span> : null}</dd>
                <dt>Depreciation</dt><dd>{v.purchaseCost ? <span>{v.lifeMonths} months, salvage AED <Money v={v.salvageValue} /></span> : <span className="faint">Not on the books</span>}</dd>
                {v.notes && <><dt>Notes</dt><dd>{v.notes}</dd></>}
              </dl>
            </div>
            <div className="card span-3">
              <h3>{year} by type</h3>
              {summary.length === 0 ? <div className="small muted">No costs recorded this year.</div> : (
                <table className="t dense"><tbody>
                  {summary.map((s) => <tr key={s.name}><td>{s.name}</td><td className="r"><Money v={s.total} /></td></tr>)}
                  <tr className="total"><td>Total</td><td className="r"><Money v={yearTotal} /></td></tr>
                </tbody></table>
              )}
            </div>

            <div className="card flush span-4">
              <div className="card-head"><h3>Cost history</h3></div>
              <Table<any> dense rows={v.costs as any[]} rowKey={(c, i) => `${c.entryId}-${i}`}
                empty={<Empty title="No costs yet">Fuel, Salik, fines, repairs and depreciation will appear here.</Empty>}
                cols={[
                  { key: 'date', header: 'Date', render: (c) => fmtDate(c.date) },
                  { key: 'cat', header: 'Type', render: (c) => c.category },
                  { key: 'desc', header: 'Description', render: (c) => <span className="muted">{c.description}</span> },
                  { key: 'ref', header: 'Voucher', render: (c) => <span className="mono">{c.voucherNo}</span> },
                  { key: 'amt', header: 'Amount', align: 'r', render: (c) => <Money v={c.amount} /> },
                ]} />
            </div>
            <div className="span-2"><Documents vehicleId={id} items={v.attachments} onChange={q.reload} /></div>
          </div>
        )}
      </Loading>
      {edit && v && <VehicleForm vehicle={v} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); done(); }} />}
      {cost && v && <CostModal vehicle={v} onClose={() => setCost(false)} onDone={() => { setCost(false); done(); }} />}
    </div>
  );
}
