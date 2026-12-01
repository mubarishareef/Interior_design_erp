import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, qs, useQuery } from '../../lib/api';
import { aed, aedNum, downloadCsv, fmtDate, todayStr } from '../../lib/fmt';
import { suppliers, useLookups, type Party } from '../../lib/lookups';
import { useSession } from '../../lib/session';
import { Badge, Button, Card, Check, Empty, ErrorNote, Field, Input, Loading, Modal, Money, Notice, PageHeader, Select, Spinner, Stat, StatusBadge, Table, TextArea, useToast } from '../../ui/kit';
import { TrnInput } from '../../ui/TrnInput';
import { ImportModal } from './ImportModal';
import { cleanTrn, trnOk } from './util';

function SupplierModal({ party, onClose }: { party: Party | null; onClose: () => void }) {
  const { reload } = useLookups();
  const toast = useToast();
  const [f, setF] = useState({
    kind: party?.kind ?? 'supplier', name: party?.name ?? '', trn: party?.trn ?? '', email: party?.email ?? '', phone: party?.phone ?? '', address: party?.address ?? '',
    terms: String(party?.paymentTermsDays ?? 30), active: party?.isActive ?? true,
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (k: keyof typeof f, v: string | boolean) => setF((p) => ({ ...p, [k]: v }));
  const save = async () => {
    setErr(null);
    if (!f.name.trim()) return setErr('Enter the supplier name.');
    if (!trnOk(f.trn)) return setErr('The TRN must be 15 digits.');
    const terms = Number(f.terms);
    if (!Number.isInteger(terms) || terms < 0 || terms > 365) return setErr('Payment terms must be between 0 and 365 days.');
    setBusy(true);
    const body = { kind: f.kind, name: f.name.trim(), trn: cleanTrn(f.trn) || null, email: f.email.trim() || null, phone: f.phone.trim() || null, address: f.address.trim() || null, paymentTermsDays: terms, isActive: f.active };
    try {
      if (party) await api.put(`/api/parties/${party.id}`, body); else await api.post('/api/parties', body);
      await reload('parties'); toast.ok(party ? 'Supplier updated' : 'Supplier added'); onClose();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <Modal title={party ? 'Edit supplier' : 'New supplier'} onClose={onClose} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={save}>Save</Button></>}>
      <div className="form-grid">
        <Field label="Name" className="s8"><Input autoFocus value={f.name} onChange={(e) => set('name', e.target.value)} /></Field>
        <Field label="Type" className="s4"><Select value={f.kind} onChange={(e) => set('kind', e.target.value)}><option value="supplier">Supplier</option><option value="both">Supplier and customer</option></Select></Field>
        <Field label="TRN" className="s6" hint="Leave empty if the supplier is not VAT-registered." ><TrnInput value={f.trn} onChange={(v) => set('trn', v)} /></Field>
        <Field label="Payment terms (days)" className="s6"><Input value={f.terms} inputMode="numeric" onChange={(e) => set('terms', e.target.value)} /></Field>
        <Field label="Email" className="s6"><Input type="email" value={f.email} onChange={(e) => set('email', e.target.value)} /></Field>
        <Field label="Phone" className="s6"><Input value={f.phone} onChange={(e) => set('phone', e.target.value)} /></Field>
        <Field label="Address"><TextArea value={f.address} onChange={(e) => set('address', e.target.value)} /></Field>
        <Check checked={f.active} onChange={(v) => set('active', v)} label="Active (can be chosen on new bills)" />
        <ErrorNote error={err} />
      </div>
    </Modal>
  );
}

export function SupplierList() {
  const nav = useNavigate();
  const { can } = useSession();
  const { parties, ready, reload } = useLookups();
  const [q, setQ] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const [edit, setEdit] = useState<Party | 'new' | null>(null);
  const [imp, setImp] = useState(false);
  const rows = useMemo(() => suppliers(parties).filter((p) => (showInactive || p.isActive) && (!q || `${p.name} ${p.code} ${p.trn ?? ''}`.toLowerCase().includes(q.toLowerCase()))), [parties, q, showInactive]);
  return (
    <div className="page">
      <PageHeader title="Suppliers" sub="Who you buy from. A supplier's TRN decides whether you can claim the VAT on their invoices."
        actions={<>
          {can('import.run') && <Button icon="upload" onClick={() => setImp(true)}>Import</Button>}
          {can('masters.write') && <Button variant="primary" icon="plus" onClick={() => setEdit('new')}>New supplier</Button>}
        </>} />
      <Card flush>
        <div className="filter-bar">
          <Input className="search" placeholder="Search name, code or TRN…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search suppliers" />
          <Check checked={showInactive} onChange={setShowInactive} label="Show inactive" />
        </div>
        {!ready ? <Spinner /> : (
          <Table rows={rows} rowKey={(p) => p.id} onRowClick={(p) => nav(`/suppliers/${p.id}`)}
            empty={<Empty title="No suppliers yet" action={can('masters.write') && <Button icon="plus" onClick={() => setEdit('new')}>Add your first supplier</Button>}>{q ? 'No supplier matches your search.' : 'Add the companies you buy from.'}</Empty>}
            cols={[
              { key: 'c', header: 'Code', render: (p) => <span className="mono">{p.code}</span> },
              { key: 'n', header: 'Name', render: (p) => <strong>{p.name}</strong> },
              { key: 't', header: 'TRN', render: (p) => (p.trn ? <span className="mono">{p.trn}</span> : <Badge tone="yellow">Not registered</Badge>) },
              { key: 'ct', header: 'Contact', render: (p) => <span className="small muted">{[p.phone, p.email].filter(Boolean).join(' · ')}</span> },
              { key: 'tm', header: 'Terms', align: 'r', render: (p) => `${p.paymentTermsDays} days` },
              { key: 's', header: '', render: (p) => (p.isActive ? null : <StatusBadge status="inactive" />) },
              { key: 'e', header: '', align: 'r', render: (p) => can('masters.write') && <Button size="sm" variant="ghost" icon="edit" aria-label={`Edit ${p.name}`} onClick={(e) => { e.stopPropagation(); setEdit(p); }} /> },
            ]} />
        )}
      </Card>
      {edit && <SupplierModal party={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
      {imp && <ImportModal title="Import suppliers" endpoint="/api/import/parties" columns="name, type (supplier), trn, email, phone, address, terms"
        example={[['name', 'type', 'trn', 'email', 'phone', 'address', 'terms'], ['Gulf Timber Trading LLC', 'supplier', '100999888700003', 'accounts@gulftimber.example', '+971 4 000 0000', 'Al Quoz, Dubai', '30']]}
        onClose={() => setImp(false)} onDone={() => void reload('parties')} />}
    </div>
  );
}

export function SupplierDetail() {
  const { id } = useParams();
  const nav = useNavigate();
  const { can } = useSession();
  const { parties, ready } = useLookups();
  const [edit, setEdit] = useState(false);
  const party = parties.find((p) => p.id === id);
  const stmt = useQuery<any>(id && can('sales.read') ? `/api/parties/${id}/statement` : null);
  const bills = useQuery<any[]>(id ? `/api/purchase-docs${qs({ kind: 'BILL', status: 'posted', supplierId: id, open: 1 })}` : null);
  if (!ready) return <div className="page"><Spinner /></div>;
  if (!party) return <div className="page"><PageHeader title="Supplier not found" /><Notice tone="warn">That supplier does not exist in this company.</Notice></div>;
  const owed = (bills.data ?? []).reduce((t, b) => t + (b.outstanding ?? 0), 0);
  const overdue = (bills.data ?? []).filter((b) => b.dueDate && b.dueDate < todayStr()).reduce((t, b) => t + b.outstanding, 0);
  const exportCsv = () => downloadCsv(`statement-${party.code}.csv`, [['Date', 'Voucher', 'Description', 'Reference', 'Debit', 'Credit', 'Balance owed'], ...(stmt.data?.rows ?? []).map((r: any) => [r.date, r.voucherNo, r.narration, r.reference, aedNum(r.debit), aedNum(r.credit), aedNum(r.balance)])]);
  return (
    <div className="page">
      <PageHeader crumbs={[{ to: '/suppliers', label: 'Suppliers' }, { label: party.code }]} title={party.name}
        sub={party.trn ? `TRN ${party.trn}` : 'Not VAT-registered — no input VAT can be claimed on their invoices.'}
        actions={<>
          {can('purchases.create') && <Button icon="plus" onClick={() => nav('/purchases/new')}>New bill</Button>}
          {can('masters.write') && <Button icon="edit" onClick={() => setEdit(true)}>Edit</Button>}
        </>} />
      <div className="grid c4 mb-24">
        <Stat label="We owe them" value={`AED ${aed(owed)}`} hint={`${(bills.data ?? []).length} unpaid bill${(bills.data ?? []).length === 1 ? '' : 's'}`} />
        <Stat label="Overdue" value={`AED ${aed(overdue)}`} tone={overdue > 0 ? 'neg' : undefined} />
        <Stat label="Ledger balance" value={stmt.data ? `AED ${aed(stmt.data.balance)}` : '—'} hint="Includes payments on account" />
        <Stat label="Payment terms" value={`${party.paymentTermsDays} days`} hint={[party.phone, party.email].filter(Boolean).join(' · ') || undefined} />
      </div>
      <div className="col gap-24">
        <Card flush>
          <div className="card-head"><h3>Unpaid bills</h3>{can('settle.create') && owed > 0 && <Link className="btn primary sm" to={`/payments/new?supplier=${party.id}`}>Pay this supplier</Link>}</div>
          {bills.loading && !bills.data ? <Spinner /> : (
            <Table dense rows={bills.data ?? []} rowKey={(b) => b.id} empty={<div className="empty">No unpaid bills.</div>} cols={[
              { key: 'n', header: 'Bill', render: (b) => <Link className="link mono" to={`/purchases/${b.id}`}>{b.docNo}</Link> },
              { key: 'i', header: 'Their invoice', render: (b) => b.supplierInvoiceNo },
              { key: 'd', header: 'Date', render: (b) => fmtDate(b.docDate) },
              { key: 'du', header: 'Due', render: (b) => <span className={b.dueDate < todayStr() ? 'neg' : ''}>{fmtDate(b.dueDate)}</span> },
              { key: 'g', header: 'Total', align: 'r', render: (b) => aed(b.gross) },
              { key: 'o', header: 'Outstanding', align: 'r', render: (b) => <strong>{aed(b.outstanding)}</strong> },
            ]} />
          )}
        </Card>
        <Card flush>
          <div className="card-head"><h3>Statement</h3>{stmt.data && stmt.data.rows.length > 0 && <Button size="sm" icon="download" onClick={exportCsv}>Export CSV</Button>}</div>
          {!can('sales.read') ? <div style={{ padding: 16 }}><Notice>The ledger statement needs the sales-read permission.</Notice></div> : stmt.loading && !stmt.data ? <Spinner /> : stmt.error ? <div style={{ padding: 16 }}><ErrorNote error={stmt.error} /></div> : (
            <Table dense rows={stmt.data?.rows ?? []} rowKey={(_: any, i) => String(i)} empty={<div className="empty">No transactions yet.</div>} cols={[
              { key: 'd', header: 'Date', render: (r: any) => fmtDate(r.date) },
              { key: 'v', header: 'Voucher', render: (r: any) => <span className="mono">{r.voucherNo}</span> },
              { key: 'n', header: 'Description', render: (r: any) => r.narration },
              { key: 'dr', header: 'Paid / credited', align: 'r', render: (r: any) => aed(r.debit, { blank: true }) },
              { key: 'cr', header: 'Billed', align: 'r', render: (r: any) => aed(r.credit, { blank: true }) },
              { key: 'b', header: 'Balance owed', align: 'r', render: (r: any) => <strong><Money v={r.balance} /></strong> },
            ]} />
          )}
        </Card>
      </div>
      {edit && <SupplierModal party={party} onClose={() => setEdit(false)} />}
    </div>
  );
}
