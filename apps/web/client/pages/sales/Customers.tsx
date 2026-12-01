import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, qs, useQuery } from '../../lib/api';
import { aed, aedNum, downloadCsv, fmtDate, todayStr } from '../../lib/fmt';
import { useLookups } from '../../lib/lookups';
import { useSession } from '../../lib/session';
import { Badge, Button, Card, Check, Empty, ErrorNote, Field, Input, Loading, Modal, Money, Notice, PageHeader, Select, StatusBadge, Table, TextArea, useToast } from '../../ui/kit';
import { TrnInput } from '../../ui/TrnInput';

interface PartyForm { id?: string; kind: string; name: string; trn: string; email: string; phone: string; address: string; paymentTermsDays: number; isActive: boolean }
const blank: PartyForm = { kind: 'customer', name: '', trn: '', email: '', phone: '', address: '', paymentTermsDays: 30, isActive: true };

function CustomerModal({ initial, onClose, onSaved }: { initial: PartyForm; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState(initial);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const set = (p: Partial<PartyForm>) => setF({ ...f, ...p });
  const trnBad = f.trn.trim() !== '' && !/^\d{15}$/.test(f.trn.replace(/[\s-]/g, ''));
  const save = async () => {
    setBusy(true); setErr(null);
    const body = { kind: f.kind, name: f.name.trim(), trn: f.trn.trim() || null, email: f.email.trim() || null, phone: f.phone, address: f.address, paymentTermsDays: f.paymentTermsDays, isActive: f.isActive };
    try { if (f.id) await api.put(`/api/parties/${f.id}`, body); else await api.post('/api/parties', body); toast.ok('Saved'); onSaved(); onClose(); } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <Modal title={f.id ? 'Edit customer' : 'New customer'} onClose={onClose} wide footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!f.name.trim() || trnBad} onClick={save}>Save</Button></>}>
      <div className="form-grid">
        <Field label="Name" className="s8"><Input autoFocus value={f.name} onChange={(e) => set({ name: e.target.value })} /></Field>
        <Field label="Type" className="s4"><Select value={f.kind} onChange={(e) => set({ kind: e.target.value })}><option value="customer">Customer</option><option value="both">Customer and supplier</option></Select></Field>
        <Field label="Tax registration number (TRN)" className="s6" hint="15 digits. Leave empty for a customer that is not VAT-registered." ><TrnInput value={f.trn} onChange={(v) => set({ trn: v })} /></Field>
        <Field label="Payment terms (days)" className="s3"><Input type="number" min={0} max={365} value={f.paymentTermsDays} onChange={(e) => set({ paymentTermsDays: Number(e.target.value) })} /></Field>
        <div className="s3" style={{ alignSelf: 'end', paddingBottom: 8 }}><Check checked={f.isActive} onChange={(v) => set({ isActive: v })} label="Active" /></div>
        <Field label="Email" className="s6"><Input type="email" value={f.email} onChange={(e) => set({ email: e.target.value })} /></Field>
        <Field label="Phone" className="s6"><Input value={f.phone} onChange={(e) => set({ phone: e.target.value })} /></Field>
        <Field label="Address" className="s12"><TextArea value={f.address} onChange={(e) => set({ address: e.target.value })} /></Field>
      </div>
      <div className="mt-16"><ErrorNote error={err} /></div>
    </Modal>
  );
}

function ImportModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [res, setRes] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const go = async (commit: boolean) => {
    if (!file) return;
    setBusy(true); setErr(null);
    try { const r = await api.upload(`/api/import/parties${qs({ commit: commit ? 1 : 0 })}`, file); setRes(r); if (commit) { toast.ok(`Imported ${r.created}`); onDone(); onClose(); } } catch (e: any) { setErr(e.message); setRes(null); } finally { setBusy(false); }
  };
  return (
    <Modal title="Import customers" onClose={onClose} wide footer={<><Button variant="ghost" onClick={onClose}>Close</Button><Button variant="primary" loading={busy} disabled={!file || !res || res.errors?.length > 0 || !res.valid} onClick={() => go(true)}>Import {res?.valid ?? ''}</Button></>}>
      <div className="col">
        <p className="muted" style={{ margin: 0 }}>A CSV or Excel (.xlsx) file with a header row. Columns: <span className="mono">name</span> (required), <span className="mono">type</span> (customer / supplier / both), <span className="mono">trn</span>, <span className="mono">email</span>, <span className="mono">phone</span>, <span className="mono">address</span>, <span className="mono">terms</span> (days).</p>
        <div className="row"><input type="file" accept=".csv,.xlsx" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setRes(null); }} /><Button disabled={!file} loading={busy} onClick={() => go(false)}>Check file</Button><span className="grow" /><Button size="sm" variant="ghost" icon="download" onClick={() => downloadCsv('customers-template.csv', [['name', 'type', 'trn', 'email', 'phone', 'address', 'terms'], ['Example Developments LLC', 'customer', '100000000000003', 'accounts@example.ae', '+971 4 000 0000', 'Business Bay, Dubai', '30']])}>Template</Button></div>
        <ErrorNote error={err} />
        {res && (res.errors.length ? <Notice tone="bad"><strong>{res.errors.length} problem{res.errors.length > 1 ? 's' : ''} — nothing is imported until these are fixed.</strong><ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>{res.errors.slice(0, 12).map((e: any, i: number) => <li key={i}>Row {e.row}: {e.message}</li>)}</ul></Notice> : <Notice tone="good">{res.valid} customer{res.valid === 1 ? '' : 's'} ready to import.</Notice>)}
      </div>
    </Modal>
  );
}

export function CustomersList() {
  const { can } = useSession();
  const { reload } = useLookups();
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const [edit, setEdit] = useState<PartyForm | null>(null);
  const [imp, setImp] = useState(false);
  const res = useQuery<any[]>(`/api/parties${qs({ kind: 'customer', q })}`);
  const rows = (res.data ?? []).filter((p) => showInactive || p.isActive);
  const refresh = () => { res.reload(); void reload('parties'); };
  return (
    <div className="page">
      <PageHeader title="Customers" sub="Everyone you invoice. A TRN is shown on tax invoices when the customer is VAT-registered." actions={<>{can('import.run') && <Button icon="upload" onClick={() => setImp(true)}>Import</Button>}{can('masters.write') && <Button variant="primary" icon="plus" onClick={() => setEdit(blank)}>New customer</Button>}</>} />
      <div className="card flush">
        <div className="toolbar"><Field className="grow"><Input placeholder="Search name or code" value={q} onChange={(e) => setQ(e.target.value)} /></Field><Check checked={showInactive} onChange={setShowInactive} label="Show inactive" /></div>
        <Loading q={res}>
          <Table rows={rows} rowKey={(r) => r.id} onRowClick={(r) => nav(`/customers/${r.id}`)} empty={<Empty title="No customers yet" action={can('masters.write') ? <Button variant="primary" icon="plus" onClick={() => setEdit(blank)}>Add your first customer</Button> : undefined}>Customers appear here once you add them.</Empty>} cols={[
            { key: 'c', header: 'Code', render: (r) => <span className="mono">{r.code}</span> },
            { key: 'n', header: 'Name', render: (r) => <strong style={{ fontWeight: 500 }}>{r.name}</strong> },
            { key: 't', header: 'TRN', render: (r) => (r.trn ? <span className="mono">{r.trn}</span> : <span className="faint">Not registered</span>) },
            { key: 'p', header: 'Phone', render: (r) => <span className="muted">{r.phone ?? ''}</span> },
            { key: 'd', header: 'Terms', render: (r) => `${r.paymentTermsDays} days` },
            { key: 's', header: 'Status', render: (r) => <StatusBadge status={r.isActive ? 'active' : 'inactive'} /> },
          ]} />
        </Loading>
      </div>
      {edit && <CustomerModal initial={edit} onClose={() => setEdit(null)} onSaved={refresh} />}
      {imp && <ImportModal onClose={() => setImp(false)} onDone={refresh} />}
    </div>
  );
}

export function CustomerView() {
  const { id } = useParams();
  const nav = useNavigate();
  const { can } = useSession();
  const { reload } = useLookups();
  const [edit, setEdit] = useState<PartyForm | null>(null);
  const st = useQuery<any>(`/api/parties/${id}/statement`);
  const open = useQuery<any[]>(`/api/sales-docs${qs({ kind: 'TAX_INVOICE', customerId: id, open: 1 })}`);
  const full = useQuery<any[]>(`/api/parties${qs({ kind: 'customer' })}`);
  const p = full.data?.find((x) => x.id === id);
  if (!st.data) return <div className="page"><Loading q={st}><span /></Loading></div>;
  const s = st.data;
  const overdue = (open.data ?? []).filter((r) => r.dueDate && r.dueDate < todayStr()).reduce((t, r) => t + r.outstanding, 0);
  return (
    <div className="page">
      <PageHeader title={s.party.name} crumbs={[{ to: '/customers', label: 'Customers' }, { label: s.party.name }]} sub={<>{s.party.trn ? <>TRN <span className="mono">{s.party.trn}</span></> : 'Not VAT-registered'} · {s.party.code}</>}
        actions={<>
          {can('masters.write') && p && <Button icon="edit" onClick={() => setEdit({ id: p.id, kind: p.kind, name: p.name, trn: p.trn ?? '', email: p.email ?? '', phone: p.phone ?? '', address: p.address ?? '', paymentTermsDays: p.paymentTermsDays, isActive: p.isActive })}>Edit</Button>}
          {can('sales.create') && <Button icon="invoice" onClick={() => nav(`/sales/new?customer=${id}`)}>New invoice</Button>}
          {can('settle.create') && <Button variant="primary" icon="receipt" onClick={() => nav(`/receipts/new?customer=${id}`)}>Record receipt</Button>}
        </>} />
      <div className="grid c3 mb-24">
        <div className="stat"><div className="label">Balance owed</div><div className="value"><Money v={s.balance} /></div><div className="hint">Invoices less receipts and credit notes</div></div>
        <div className="stat"><div className="label">Overdue</div><div className={`value ${overdue > 0 ? 'neg' : ''}`}><Money v={overdue} /></div><div className="hint">{overdue > 0 ? 'Past the due date' : 'Nothing overdue'}</div></div>
        <div className="stat"><div className="label">Terms</div><div className="value">{p?.paymentTermsDays ?? 30} days</div><div className="hint">{[p?.email, p?.phone].filter(Boolean).join(' · ') || 'No contact details'}</div></div>
      </div>
      {(open.data ?? []).length > 0 && (
        <div className="card flush mb-24">
          <div className="card-head"><h3>Unpaid invoices</h3></div>
          <Table dense rows={open.data!} rowKey={(r) => r.id} onRowClick={(r) => nav(`/sales/${r.id}`)} cols={[
            { key: 'n', header: 'Invoice', render: (r) => <span className="mono">{r.docNo}</span> },
            { key: 'd', header: 'Date', render: (r) => fmtDate(r.docDate) },
            { key: 'u', header: 'Due', render: (r) => <span className={r.dueDate < todayStr() ? 'neg' : ''}>{fmtDate(r.dueDate)}</span> },
            { key: 'g', header: 'Total', align: 'r', render: (r) => <Money v={r.gross} /> },
            { key: 'o', header: 'Outstanding', align: 'r', render: (r) => <strong><Money v={r.outstanding} /></strong> },
          ]} />
        </div>
      )}
      <div className="card flush">
        <div className="card-head"><h3>Statement</h3><Button size="sm" icon="download" onClick={() => downloadCsv(`statement-${s.party.code}.csv`, [['Date', 'Voucher', 'Type', 'Narration', 'Debit', 'Credit', 'Balance'], ...s.rows.map((r: any) => [r.date, r.voucherNo, r.type, r.narration, aedNum(r.debit), aedNum(r.credit), aedNum(r.balance)])])}>Export CSV</Button></div>
        <Table dense rows={s.rows} rowKey={(r: any, i) => `${r.voucherNo}-${i}`} empty={<Empty title="No activity yet">Invoices and receipts will appear here.</Empty>} cols={[
          { key: 'd', header: 'Date', render: (r: any) => fmtDate(r.date) },
          { key: 'v', header: 'Voucher', render: (r: any) => <span className="mono">{r.voucherNo}</span> },
          { key: 't', header: 'Type', render: (r: any) => <Badge>{r.type}</Badge> },
          { key: 'n', header: 'Narration', render: (r: any) => <span className="muted">{r.narration}</span> },
          { key: 'db', header: 'Debit', align: 'r', render: (r: any) => aed(r.debit, { blank: true }) },
          { key: 'cr', header: 'Credit', align: 'r', render: (r: any) => aed(r.credit, { blank: true }) },
          { key: 'b', header: 'Balance', align: 'r', render: (r: any) => <strong>{aed(r.balance, { parens: true })}</strong> },
        ]} />
      </div>
      {edit && <CustomerModal initial={edit} onClose={() => setEdit(null)} onSaved={() => { st.reload(); full.reload(); void reload('parties'); }} />}
    </div>
  );
}
