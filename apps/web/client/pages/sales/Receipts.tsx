import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, qs, useQuery } from '../../lib/api';
import { aed, fmtDate, todayStr } from '../../lib/fmt';
import { customers, useLookups } from '../../lib/lookups';
import { useSession } from '../../lib/session';
import { PartyAdder } from '../../ui/QuickAddParty';
import { Button, Card, Combobox, DateInput, Empty, ErrorNote, Field, Input, Loading, LinkButton, Modal, Money, MoneyInput, Notice, PageHeader, ReasonModal, Select, StatusBadge, Table, useToast } from '../../ui/kit';

const METHODS = [['bank_transfer', 'Bank transfer'], ['cheque', 'Cheque'], ['cash', 'Cash'], ['card', 'Card']] as const;
const methodLabel = (m: string) => METHODS.find((x) => x[0] === m)?.[1] ?? m;

/** Open invoices of one customer with an amount box per invoice. */
export function AllocTable({ customerId, value, onChange, available }: { customerId: string; value: Record<string, number>; onChange: (v: Record<string, number>) => void; available: number }) {
  const inv = useQuery<any[]>(`/api/sales-docs${qs({ kind: 'TAX_INVOICE', customerId, open: 1 })}`);
  const rows = [...(inv.data ?? [])].sort((a, b) => (a.dueDate ?? a.docDate).localeCompare(b.dueDate ?? b.docDate));
  const used = Object.values(value).reduce((t, v) => t + v, 0);
  const auto = () => {
    let left = available; const next: Record<string, number> = {};
    for (const r of rows) { const a = Math.min(left, r.outstanding); if (a > 0) { next[r.id] = a; left -= a; } }
    onChange(next);
  };
  return (
    <div>
      <div className="row mb-8"><h3 style={{ margin: 0 }}>Apply to invoices</h3><span className="grow" /><Button size="sm" variant="ghost" onClick={auto} disabled={!rows.length || available <= 0}>Allocate oldest first</Button><Button size="sm" variant="ghost" onClick={() => onChange({})}>Clear</Button></div>
      <Loading q={inv}>
        {rows.length === 0 ? <div className="muted">This customer has no unpaid invoices. The money will be held on account.</div> : (
          <Table dense rows={rows} rowKey={(r) => r.id} cols={[
            { key: 'n', header: 'Invoice', render: (r) => <Link className="link mono" to={`/sales/${r.id}`}>{r.docNo}</Link> },
            { key: 'd', header: 'Due', render: (r) => <span className={r.dueDate && r.dueDate < todayStr() ? 'neg' : ''}>{fmtDate(r.dueDate)}</span> },
            { key: 'o', header: 'Outstanding', align: 'r', render: (r) => <Money v={r.outstanding} /> },
            { key: 'a', header: 'Apply', align: 'r', width: 190, render: (r) => (
              <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                <Button size="sm" variant="ghost" onClick={() => onChange({ ...value, [r.id]: Math.min(r.outstanding, Math.max(0, available - (used - (value[r.id] ?? 0)))) })}>Full</Button>
                <div style={{ width: 110 }}><MoneyInput value={value[r.id] ?? null} onChange={(v) => { const n = { ...value }; if (v && v > 0) n[r.id] = Math.min(v, r.outstanding); else delete n[r.id]; onChange(n); }} placeholder="0.00" /></div>
              </div>
            ) },
          ]} />
        )}
      </Loading>
      <div className="row mt-8 small"><span className="grow muted">Applied</span><strong><Money v={used} /></strong></div>
      <div className="row small"><span className="grow muted">Held on account</span><strong><Money v={Math.max(0, available - used)} /></strong></div>
      {used > available && <div className="err small mt-8" style={{ color: 'var(--red)' }}>More is applied than the amount received.</div>}
      {available - used > 0 && <div className="small muted mt-8">Money received before an invoice exists is an <strong>advance</strong>. In the UAE, VAT on an advance is due when it is received — issue a tax invoice for it, then apply this receipt to that invoice.</div>}
    </div>
  );
}

export function ReceiptsList() {
  const { can } = useSession();
  const nav = useNavigate();
  const q = useQuery<any[]>('/api/settlements?kind=receipt');
  const rows = q.data ?? [];
  return (
    <div className="page">
      <PageHeader title="Receipts" sub="Money received from customers. Each receipt is applied to invoices; anything not applied is held on account." actions={can('settle.create') && <LinkButton to="/receipts/new" variant="primary" icon="plus">New receipt</LinkButton>} />
      <div className="card flush"><Loading q={q}>
        <Table rows={rows} rowKey={(r) => r.id} onRowClick={(r) => nav(`/receipts/${r.id}`)} empty={<Empty title="No receipts yet">Record a receipt when a customer pays.</Empty>} cols={[
          { key: 'n', header: 'Number', render: (r) => <span className="mono">{r.docNo}</span> },
          { key: 'd', header: 'Date', render: (r) => fmtDate(r.settleDate) },
          { key: 'c', header: 'Customer', render: (r) => r.partyName },
          { key: 'm', header: 'Method', render: (r) => <span className="muted">{methodLabel(r.method)}</span> },
          { key: 'r', header: 'Reference', render: (r) => <span className="muted">{r.reference ?? ''}</span> },
          { key: 'a', header: 'Amount', align: 'r', render: (r) => <strong><Money v={r.amount} /></strong> },
          { key: 'u', header: 'On account', align: 'r', render: (r) => (r.status === 'posted' ? <Money v={r.unapplied} blank /> : '') },
          { key: 's', header: 'Status', render: (r) => <StatusBadge status={r.status} /> },
        ]} />
      </Loading></div>
    </div>
  );
}

export function ReceiptNew() {
  const [sp] = useSearchParams();
  const nav = useNavigate();
  const toast = useToast();
  const { parties, accounts } = useLookups();
  const [customerId, setCustomerId] = useState<string | null>(sp.get('customer'));
  const [bankId, setBankId] = useState<string | null>(null);
  const [amount, setAmount] = useState<number | null>(null);
  const [date, setDate] = useState(todayStr());
  const [method, setMethod] = useState('bank_transfer');
  const [reference, setReference] = useState('');
  const [alloc, setAlloc] = useState<Record<string, number>>({});
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [key] = useState(() => crypto.randomUUID());
  const banks = useMemo(() => accounts.filter((a) => a.isBank), [accounts]);
  useEffect(() => { if (!bankId && banks.length) setBankId(banks[0].id); }, [banks, bankId]);

  // arriving from an invoice: pre-fill the amount and tick that invoice
  const pre = sp.get('invoice');
  const preInv = useQuery<any>(pre ? `/api/sales-docs/${pre}` : null);
  useEffect(() => { if (preInv.data && amount === null) { setAmount(preInv.data.outstanding); setAlloc({ [preInv.data.id]: preInv.data.outstanding }); } }, [preInv.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await api.post('/api/settlements', {
        kind: 'receipt', partyId: customerId, bankAccountId: bankId, amount, date, method, reference,
        allocations: Object.entries(alloc).map(([docId, a]) => ({ docId, amount: a })), idempotencyKey: key,
      });
      toast.ok(`Recorded ${r.docNo}`);
      nav(`/receipts/${r.id}`);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const ok = customerId && bankId && amount && amount > 0;
  return (
    <div className="page">
      <PageHeader title="New receipt" crumbs={[{ to: '/receipts', label: 'Receipts' }, { label: 'New' }]} />
      <Card>
        <div className="form-grid">
          <Field label="Customer" className="s6">
            <Combobox value={customerId} onChange={(v) => { setCustomerId(v); setAlloc({}); }} options={customers(parties).filter((p) => p.isActive).map((p) => ({ id: p.id, label: p.name }))} placeholder="Who paid?" />
            <PartyAdder kind="customer" count={customers(parties).filter((p) => p.isActive).length} onCreated={(p) => { setCustomerId(p.id); setAlloc({}); }} />
          </Field>
          <Field label="Amount received (AED)" className="s3"><MoneyInput value={amount} onChange={setAmount} placeholder="0.00" /></Field>
          <Field label="Date received" className="s3"><DateInput value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label="Deposited into" className="s4"><Select value={bankId ?? ''} onChange={(e) => setBankId(e.target.value)}>{banks.map((b) => <option key={b.id} value={b.id}>{b.code} · {b.name}</option>)}</Select></Field>
          <Field label="Method" className="s4"><Select value={method} onChange={(e) => setMethod(e.target.value)}>{METHODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
          <Field label="Reference" className="s4"><Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Transfer / cheque number" /></Field>
        </div>
      </Card>
      {customerId && (
        <div className="card mt-16"><AllocTable customerId={customerId} value={alloc} onChange={setAlloc} available={amount ?? 0} /></div>
      )}
      <div className="mt-16"><ErrorNote error={err} /></div>
      <div className="sticky-actions"><Button variant="ghost" onClick={() => nav(-1)}>Cancel</Button><Button variant="primary" disabled={!ok || Object.values(alloc).reduce((t, v) => t + v, 0) > (amount ?? 0)} loading={busy} onClick={save}>Record receipt</Button></div>
    </div>
  );
}

export function ReceiptView() {
  const { id } = useParams();
  const nav = useNavigate();
  const toast = useToast();
  const { can } = useSession();
  const q = useQuery<any>(`/api/settlements/${id}`);
  const [modal, setModal] = useState<null | 'void' | 'alloc'>(null);
  const [alloc, setAlloc] = useState<Record<string, number>>({});
  const [err, setErr] = useState<string | null>(null);
  const d = q.data;
  if (!d) return <div className="page"><Loading q={q}><span /></Loading></div>;
  const applyNow = async () => {
    setErr(null);
    try { await api.post(`/api/settlements/${id}/allocate`, { allocations: Object.entries(alloc).map(([docId, amount]) => ({ docId, amount })) }); toast.ok('Applied'); setModal(null); setAlloc({}); q.reload(); } catch (e: any) { setErr(e.message); }
  };
  return (
    <div className="page">
      <PageHeader
        title={<span className="row" style={{ gap: 14 }}><span>{d.docNo}</span><StatusBadge status={d.status} /></span>}
        crumbs={[{ to: '/receipts', label: 'Receipts' }, { label: d.docNo }]} sub={`${d.party.name} · ${fmtDate(d.settleDate)}`}
        actions={d.status === 'posted' && can('settle.create') && <>{d.unapplied > 0 && <Button variant="primary" onClick={() => setModal('alloc')}>Apply to invoices</Button>}<Button variant="danger" icon="undo" onClick={() => setModal('void')}>Void</Button></>}
      />
      <div className="grid c3 mb-24">
        <Card><dl className="kv"><dt>Customer</dt><dd><Link className="link" to={`/customers/${d.party.id}`}>{d.party.name}</Link></dd><dt>Deposited into</dt><dd>{d.bank.code} · {d.bank.name}</dd><dt>Method</dt><dd>{methodLabel(d.method)}</dd><dt>Reference</dt><dd>{d.reference ?? '—'}</dd></dl></Card>
        <Card><dl className="kv"><dt>Amount</dt><dd><strong><Money v={d.amount} /></strong></dd><dt>Applied</dt><dd><Money v={d.amount - d.unapplied} /></dd><dt>On account</dt><dd><Money v={d.unapplied} /></dd></dl></Card>
        <Card><dl className="kv"><dt>Ledger entry</dt><dd><span className="mono">{d.docNo}</span></dd></dl><div className="small muted mt-8">Voiding posts a reversing entry and releases the invoices it was applied to.</div></Card>
      </div>
      <div className="card flush">
        <div className="card-head"><h3>Applied to</h3></div>
        <Table rows={d.allocations} rowKey={(r: any) => r.docId} empty={<div className="empty">Nothing applied — the full amount is held on account.</div>} cols={[
          { key: 'n', header: 'Invoice', render: (r: any) => <Link className="link mono" to={`/sales/${r.docId}`}>{r.docNo}</Link> },
          { key: 'a', header: 'Amount', align: 'r', render: (r: any) => <Money v={r.amount} /> },
        ]} />
      </div>
      {modal === 'void' && <ReasonModal title={`Void ${d.docNo}?`} confirmLabel="Void receipt" danger askReason onClose={() => setModal(null)} message="The bank entry is reversed and the invoices it paid become outstanding again." onConfirm={async (reason) => { await api.post(`/api/settlements/${id}/void`, { reason }); toast.ok('Voided'); q.reload(); }} />}
      {modal === 'alloc' && (
        <Modal title="Apply to invoices" wide onClose={() => setModal(null)} footer={<><Button variant="ghost" onClick={() => setModal(null)}>Cancel</Button><Button variant="primary" disabled={!Object.keys(alloc).length} onClick={applyNow}>Apply</Button></>}>
          <div className="col"><AllocTable customerId={d.party.id} value={alloc} onChange={setAlloc} available={d.unapplied} /><ErrorNote error={err} /></div>
        </Modal>
      )}
    </div>
  );
}
