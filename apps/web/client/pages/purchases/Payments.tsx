import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, qs, useQuery } from '../../lib/api';
import { aed, fmtDate, todayStr } from '../../lib/fmt';
import { suppliers, useLookups } from '../../lib/lookups';
import { useSession } from '../../lib/session';
import { PartyAdder } from '../../ui/QuickAddParty';
import { Button, Card, Combobox, DateInput, Empty, ErrorNote, Field, Input, Loading, LinkButton, Modal, Money, MoneyInput, Notice, PageHeader, ReasonModal, Select, Spinner, Stat, StatusBadge, Table, useToast } from '../../ui/kit';
import { METHOD_LABEL, newKey } from './util';

interface OpenBill { id: string; docNo: string; docDate: string; dueDate: string | null; supplierInvoiceNo: string | null; gross: number; outstanding: number }

/** Lets you decide which bills a payment settles. Whatever is not allocated stays "on account" for the supplier. */
function AllocTable({ bills, alloc, setAlloc }: { bills: OpenBill[]; alloc: Record<string, number>; setAlloc: (a: Record<string, number>) => void }) {
  return (
    <Table dense rows={bills} rowKey={(b) => b.id} empty={<div className="empty">This supplier has no unpaid bills.</div>} cols={[
      { key: 'no', header: 'Bill', render: (b) => <Link className="link mono" to={`/purchases/${b.id}`}>{b.docNo}</Link> },
      { key: 'inv', header: 'Their invoice', render: (b) => b.supplierInvoiceNo ?? '' },
      { key: 'due', header: 'Due', render: (b) => { const late = b.dueDate && b.dueDate < todayStr(); return <span className={late ? 'neg' : ''}>{fmtDate(b.dueDate)}{late ? ' · overdue' : ''}</span>; } },
      { key: 'tot', header: 'Bill total', align: 'r', render: (b) => aed(b.gross) },
      { key: 'out', header: 'Outstanding', align: 'r', render: (b) => <strong>{aed(b.outstanding)}</strong> },
      { key: 'pay', header: 'Pay now', align: 'r', width: 170, render: (b) => (
        <MoneyInput className="alloc-input" value={alloc[b.id] ?? null} placeholder="0.00" aria-label={`Amount to pay on ${b.docNo}`}
          onChange={(v) => { const n = { ...alloc }; if (!v) delete n[b.id]; else n[b.id] = Math.min(v, b.outstanding); setAlloc(n); }} />
      ) },
    ]} />
  );
}

const oldestFirst = (bills: OpenBill[]) => [...bills].sort((a, b) => (a.dueDate ?? a.docDate).localeCompare(b.dueDate ?? b.docDate));
function autoAllocate(bills: OpenBill[], amount: number): Record<string, number> {
  const out: Record<string, number> = {};
  let left = amount;
  for (const b of oldestFirst(bills)) { if (left <= 0) break; const take = Math.min(left, b.outstanding); out[b.id] = take; left -= take; }
  return out;
}

export function PaymentList() {
  const nav = useNavigate();
  const { can } = useSession();
  const q = useQuery<any[]>('/api/settlements?kind=payment');
  return (
    <div className="page">
      <PageHeader title="Payments" sub="Money paid to suppliers, matched against their bills." actions={can('settle.create') && <LinkButton to="/payments/new" variant="primary" icon="plus">New payment</LinkButton>} />
      <Card flush>
        {q.loading && !q.data ? <Spinner /> : q.error ? <div style={{ padding: 16 }}><ErrorNote error={q.error} /></div> : (
          <Table rows={q.data ?? []} rowKey={(r) => r.id} onRowClick={(r) => nav(`/payments/${r.id}`)}
            empty={<Empty title="No payments yet" action={can('settle.create') && <LinkButton to="/payments/new" icon="plus">Record a payment</LinkButton>}>Payments you record will appear here.</Empty>}
            cols={[
              { key: 'no', header: 'Number', render: (r) => <span className="mono">{r.docNo}</span> },
              { key: 'd', header: 'Date', render: (r) => fmtDate(r.settleDate) },
              { key: 's', header: 'Supplier', render: (r) => r.partyName },
              { key: 'm', header: 'Method', render: (r) => METHOD_LABEL[r.method] ?? r.method },
              { key: 'r', header: 'Reference', render: (r) => r.reference ?? '' },
              { key: 'a', header: 'Amount', align: 'r', render: (r) => <strong>{aed(r.amount)}</strong> },
              { key: 'u', header: 'On account', align: 'r', render: (r) => (r.unapplied > 0 && r.status === 'posted' ? <span className="neg">{aed(r.unapplied)}</span> : <span className="faint">—</span>) },
              { key: 'st', header: 'Status', render: (r) => <StatusBadge status={r.status} /> },
            ]} />
        )}
      </Card>
    </div>
  );
}

export function PaymentNew() {
  const nav = useNavigate();
  const toast = useToast();
  const [sp] = useSearchParams();
  const { parties, accounts } = useLookups();
  const key = useRef(newKey());
  const [supplierId, setSupplierId] = useState<string | null>(sp.get('supplier'));
  const [bankId, setBankId] = useState('');
  const [amount, setAmount] = useState<number | null>(null);
  const [date, setDate] = useState(todayStr());
  const [method, setMethod] = useState('bank_transfer');
  const [reference, setReference] = useState('');
  const [alloc, setAlloc] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bills = useQuery<OpenBill[]>(supplierId ? `/api/purchase-docs${qs({ kind: 'BILL', status: 'posted', supplierId, open: 1 })}` : null);
  const banks = accounts.filter((a) => a.isBank);
  const open = bills.data ?? [];
  const preBill = sp.get('bill');
  const primed = useRef(false);

  useEffect(() => {
    if (!bankId && banks[0]) setBankId(banks[0].id);
  }, [banks, bankId]);
  // arriving from a bill: pay that bill in full by default
  useEffect(() => {
    if (primed.current || !preBill || !bills.data) return;
    const b = bills.data.find((x) => x.id === preBill);
    if (b) { primed.current = true; setAmount(b.outstanding); setAlloc({ [b.id]: b.outstanding }); }
  }, [bills.data, preBill]);

  const allocated = useMemo(() => Object.values(alloc).reduce((t, n) => t + n, 0), [alloc]);
  const onAccount = (amount ?? 0) - allocated;

  const submit = async () => {
    setError(null);
    if (!supplierId) return setError('Choose a supplier.');
    if (!bankId) return setError('Choose the bank or cash account the money left from.');
    if (!amount || amount <= 0) return setError('Enter the amount paid.');
    if (onAccount < 0) return setError('You have allocated more than the payment amount.');
    setBusy(true);
    try {
      const r = await api.post('/api/settlements', {
        kind: 'payment', partyId: supplierId, bankAccountId: bankId, amount, date, method, reference: reference.trim() || null,
        allocations: Object.entries(alloc).filter(([, v]) => v > 0).map(([docId, v]) => ({ docId, amount: v })), idempotencyKey: key.current,
      });
      toast.ok(`Recorded ${r.docNo}`);
      nav(`/payments/${r.id}`, { replace: true });
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };

  return (
    <div className="page">
      <PageHeader crumbs={[{ to: '/payments', label: 'Payments' }, { label: 'New' }]} title="New payment" sub="Record money paid to a supplier and say which bills it settles." />
      <Card>
        <div className="form-grid">
          <Field label="Supplier" className="s6">
            <Combobox value={supplierId} onChange={(v) => { setSupplierId(v); setAlloc({}); }} placeholder="Choose a supplier" options={suppliers(parties).map((p) => ({ id: p.id, label: p.name }))} />
            <PartyAdder kind="supplier" count={suppliers(parties).filter((p) => p.isActive).length} onCreated={(p) => { setSupplierId(p.id); setAlloc({}); }} />
          </Field>
          <Field label="Paid from" className="s6">
            <Select value={bankId} onChange={(e) => setBankId(e.target.value)}>
              <option value="">Choose bank or cash account</option>
              {banks.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
            </Select>
          </Field>
          <Field label="Amount paid (AED)" className="s3"><MoneyInput value={amount} onChange={setAmount} placeholder="0.00" /></Field>
          <Field label="Date" className="s3"><DateInput value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label="Method" className="s3"><Select value={method} onChange={(e) => setMethod(e.target.value)}>{Object.entries(METHOD_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
          <Field label="Reference" className="s3"><Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Cheque or transfer no." /></Field>
        </div>
      </Card>

      {supplierId && (
        <Card flush className="mt-24">
          <div className="card-head">
            <h3>Which bills does this settle?</h3>
            <Button size="sm" icon="check" disabled={!amount || open.length === 0} onClick={() => setAlloc(autoAllocate(open, amount ?? 0))}>Allocate automatically (oldest first)</Button>
          </div>
          {bills.loading && !bills.data ? <Spinner /> : <AllocTable bills={open} alloc={alloc} setAlloc={setAlloc} />}
        </Card>
      )}

      <div className="grid c3 mt-24">
        <Stat label="Payment" value={`AED ${aed(amount ?? 0)}`} />
        <Stat label="Applied to bills" value={`AED ${aed(allocated)}`} />
        <Stat label="Left on account" value={`AED ${aed(Math.max(0, onAccount))}`} tone={onAccount < 0 ? 'neg' : undefined} hint={onAccount < 0 ? 'More than the payment' : onAccount > 0 ? 'Kept as an advance to this supplier' : undefined} />
      </div>
      {onAccount > 0 && <div className="mt-16"><Notice>AED {aed(onAccount)} is not matched to any bill. It is kept as a payment on account for this supplier — it reduces what you owe in the ledger, and you can apply it to a bill later from the payment page.</Notice></div>}
      <div className="mt-16"><ErrorNote error={error} /></div>
      <div className="sticky-actions"><Button variant="ghost" onClick={() => nav('/payments')}>Cancel</Button><Button variant="primary" loading={busy} onClick={submit}>Record payment</Button></div>
    </div>
  );
}

export function PaymentDetail() {
  const { id } = useParams();
  const nav = useNavigate();
  const toast = useToast();
  const { can } = useSession();
  const q = useQuery<any>(`/api/settlements/${id}`);
  const s = q.data;
  const [modal, setModal] = useState<'void' | 'allocate' | null>(null);
  if (q.loading && !s) return <div className="page"><Loading q={q}>{null}</Loading></div>;
  if (q.error || !s) return <div className="page"><PageHeader title="Payment" /><ErrorNote error={q.error ?? 'Not found'} /></div>;
  const isPosted = s.status === 'posted';
  return (
    <div className="page">
      <PageHeader
        crumbs={[{ to: '/payments', label: 'Payments' }, { label: s.docNo }]}
        title={<span>{s.docNo} <span style={{ verticalAlign: 'middle', marginLeft: 8 }}><StatusBadge status={s.status} /></span></span>}
        sub={`AED ${aed(s.amount)} paid to ${s.party?.name} on ${fmtDate(s.settleDate)}`}
        actions={<>
          {isPosted && s.unapplied > 0 && can('settle.create') && <Button icon="check" onClick={() => setModal('allocate')}>Apply remaining AED {aed(s.unapplied)}</Button>}
          {isPosted && can('settle.create') && <Button variant="danger" icon="undo" onClick={() => setModal('void')}>Void</Button>}
        </>}
      />
      <div className="view-grid">
        <Card flush>
          <div className="card-head"><h3>Bills settled</h3><span className="muted">AED {aed(s.amount - s.unapplied)}</span></div>
          <Table dense rows={s.allocations} rowKey={(a: any) => a.docId} empty={<div className="empty">Not matched to any bill — held on account.</div>} cols={[
            { key: 'b', header: 'Bill', render: (a: any) => <Link className="link mono" to={`/purchases/${a.docId}`}>{a.docNo}</Link> },
            { key: 'a', header: 'Amount', align: 'r', render: (a: any) => aed(a.amount) },
          ]} />
          {s.unapplied > 0 && isPosted && <div style={{ padding: 16 }}><Notice>AED {aed(s.unapplied)} is on account with {s.party?.name} and not yet matched to a bill.</Notice></div>}
        </Card>
        <Card>
          <h3>Details</h3>
          <dl className="kv" style={{ margin: 0 }}>
            <dt>Supplier</dt><dd><Link className="link" to={`/suppliers/${s.party?.id}`}>{s.party?.name}</Link></dd>
            <dt>Paid from</dt><dd>{s.bank?.code} · {s.bank?.name}</dd>
            <dt>Method</dt><dd>{METHOD_LABEL[s.method] ?? s.method}</dd>
            {s.reference && <><dt>Reference</dt><dd>{s.reference}</dd></>}
            {can('reports.read') && s.entryId && <><dt>Ledger entry</dt><dd><Link className="link" to={`/journals/${s.entryId}`}>View journal</Link></dd></>}
          </dl>
        </Card>
      </div>
      {modal === 'void' && <ReasonModal danger askReason title={`Void ${s.docNo}`} confirmLabel="Void payment" message="This posts a reversing entry and re-opens the bills it settled." onClose={() => setModal(null)}
        onConfirm={async (reason) => { await api.post(`/api/settlements/${id}/void`, { reason }); toast.ok('Voided'); q.reload(); }} />}
      {modal === 'allocate' && <ApplyRemaining settlement={s} onClose={() => setModal(null)} onDone={() => { toast.ok('Applied'); q.reload(); nav(`/payments/${id}`, { replace: true }); }} />}
    </div>
  );
}

function ApplyRemaining({ settlement, onClose, onDone }: { settlement: any; onClose: () => void; onDone: () => void }) {
  const bills = useQuery<OpenBill[]>(`/api/purchase-docs${qs({ kind: 'BILL', status: 'posted', supplierId: settlement.party.id, open: 1 })}`);
  const [alloc, setAlloc] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const total = Object.values(alloc).reduce((t, n) => t + n, 0);
  const go = async () => {
    setBusy(true); setErr(null);
    try { await api.post(`/api/settlements/${settlement.id}/allocate`, { allocations: Object.entries(alloc).filter(([, v]) => v > 0).map(([docId, amount]) => ({ docId, amount })) }); onDone(); onClose(); } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <Modal wide title="Apply the remaining amount" onClose={onClose} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={total <= 0 || total > settlement.unapplied} onClick={go}>Apply AED {aed(total)}</Button></>}>
      <div className="col">
        <div className="row"><span className="muted grow">Available to apply</span><strong>AED <Money v={settlement.unapplied} /></strong></div>
        <Button size="sm" icon="check" onClick={() => setAlloc(autoAllocate(bills.data ?? [], settlement.unapplied))}>Allocate automatically</Button>
        {bills.loading && !bills.data ? <Spinner /> : <AllocTable bills={bills.data ?? []} alloc={alloc} setAlloc={setAlloc} />}
        {total > settlement.unapplied && <Notice tone="bad">That is more than the AED {aed(settlement.unapplied)} available.</Notice>}
        <ErrorNote error={err} />
      </div>
    </Modal>
  );
}
