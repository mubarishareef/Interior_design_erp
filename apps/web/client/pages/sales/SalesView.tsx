import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, useQuery } from '../../lib/api';
import { aed, fmtDate, todayStr } from '../../lib/fmt';
import { useLookups } from '../../lib/lookups';
import { useSession } from '../../lib/session';
import { Button, Card, DateInput, ErrorNote, Field, Input, Loading, Modal, Money, MoneyInput, Notice, PageHeader, ReasonModal, Select, StatusBadge, useToast } from '../../ui/kit';
import { AllocTable } from './Receipts';
import { BrandImg, dmy, useInvoiceBranding } from './branding';
import { dirhamsInWords } from './words';

/** Use a credit note's leftover balance against other unpaid invoices of the same customer. */
function ApplyCreditModal({ cn, onClose, onDone }: { cn: any; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [alloc, setAlloc] = useState<Record<string, number>>({});
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const total = Object.values(alloc).reduce((t, v) => t + v, 0);
  const go = async () => {
    setBusy(true); setErr(null);
    try {
      await api.post(`/api/sales-docs/${cn.id}/apply-credit`, { allocations: Object.entries(alloc).map(([docId, amount]) => ({ docId, amount })) });
      toast.ok('Credit applied'); onDone();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <Modal title={`Apply ${cn.docNo} to invoices`} wide onClose={onClose} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={total <= 0 || total > cn.creditUnapplied} onClick={go}>Apply AED {aed(total)}</Button></>}>
      <div className="col">
        <div className="muted">Unused credit: <strong><Money v={cn.creditUnapplied} /></strong>. Choose which of {cn.customer.name}'s unpaid invoices it should reduce.</div>
        <AllocTable customerId={cn.customerId} value={alloc} onChange={setAlloc} available={cn.creditUnapplied} />
        <ErrorNote error={err} />
      </div>
    </Modal>
  );
}

/** Pay the customer back against a credit note's leftover balance. */
function RefundModal({ cn, onClose, onDone }: { cn: any; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const { accounts } = useLookups();
  const banks = accounts.filter((a) => a.isBank);
  const [bank, setBank] = useState(banks[0]?.id ?? '');
  const [amount, setAmount] = useState<number | null>(cn.creditUnapplied);
  const [date, setDate] = useState(todayStr());
  const [method, setMethod] = useState('bank_transfer');
  const [ref, setRef] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [key] = useState(() => crypto.randomUUID());
  useEffect(() => { if (!bank && banks.length) setBank(banks[0].id); }, [banks, bank]);
  const go = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await api.post(`/api/sales-docs/${cn.id}/refund`, { bankAccountId: bank, amount, date, method, reference: ref || null, idempotencyKey: key });
      toast.ok(`Refund ${r.docNo} recorded`); onDone();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <Modal title={`Refund to ${cn.customer.name}`} onClose={onClose} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!amount || amount <= 0 || amount > cn.creditUnapplied || !bank} onClick={go}>Record refund</Button></>}>
      <div className="col">
        <Notice>Use this when you have paid the customer back. It reduces the credit note's unused balance and takes the money out of the bank. Credit available: <strong><Money v={cn.creditUnapplied} /></strong>.</Notice>
        <div className="form-grid">
          <Field label="Amount refunded (AED)" className="s6"><MoneyInput value={amount} onChange={setAmount} /></Field>
          <Field label="Date paid" className="s6"><DateInput value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label="Paid from" className="s6"><Select value={bank} onChange={(e) => setBank(e.target.value)}>{banks.map((b) => <option key={b.id} value={b.id}>{b.code} · {b.name}</option>)}</Select></Field>
          <Field label="Method" className="s6"><Select value={method} onChange={(e) => setMethod(e.target.value)}><option value="bank_transfer">Bank transfer</option><option value="cheque">Cheque</option><option value="cash">Cash</option><option value="card">Card</option></Select></Field>
          <Field label="Reference" className="s12"><Input value={ref} onChange={(e) => setRef(e.target.value)} placeholder="Transfer or cheque number" /></Field>
        </div>
        <ErrorNote error={err} />
      </div>
    </Modal>
  );
}

/** Stamp and signature side by side, bottom-right, above "For <company>"; the receiver's line bottom-left. Shared by both layouts. */
function SignBlock({ co, brand, seal }: { co: any; brand: ReturnType<typeof useInvoiceBranding>; seal: boolean }) {
  return (
    <div className="p-sign">
      <div className="p-sign-recv">Receiver's signature:</div>
      <div className="p-sign-co">
        <div className="p-sign-imgs">
          {seal && brand.has('stamp') && <BrandImg className="p-stamp-img" src={brand.url('stamp')} alt="Company stamp" />}
          {seal && brand.has('signature') && <BrandImg className="p-signature-img" src={brand.url('signature')} alt="Signature" />}
        </div>
        <div>For {co.legalName ?? co.name}</div>
      </div>
    </div>
  );
}

/** The layout the client's paper invoices use: one bordered box, SL NO / Description / Amount / VAT / Total Amount, Narration and Payment mode. */
function SimplePaper({ d, co, brand, stamp }: { d: any; co: any; brand: ReturnType<typeof useInvoiceBranding>; stamp: string[] | null }) {
  const isCn = d.kind === 'CREDIT_NOTE', isPf = d.kind === 'PROFORMA';
  const words = dirhamsInWords(d.gross).toUpperCase();
  const narration = isCn
    ? [d.original ? `Credit against invoice ${d.original.docNo}.` : '', d.notes].filter(Boolean).join(' ')
    : d.notes;
  const paymentMode = d.terms || brand.paymentMode;
  return (
    <div className="paper simple">
      {stamp && <div className={`stamp ${stamp[0]}`}>{stamp[1]}</div>}
      {brand.has('logo') && <BrandImg className="p-logo" src={brand.url('logo')} alt={co.legalName ?? co.name} />}
      <div className="s-title">{KIND_TITLE[d.kind].toUpperCase()}</div>
      <div className="s-box">
        <div className="s-head">
          <div>
            <div className="s-co">{co.legalName ?? co.name}</div>
            {co.address && <div className="s-line">{co.address}</div>}
            {co.trn && <div className="s-line s-bold">VAT No: {co.trn}</div>}
          </div>
          <div className="s-right">
            <div className="s-bold">INVOICE NO: {d.docNo ?? 'Draft'}</div>
            <div className="s-bold">DATE: {dmy(d.docDate)}</div>
          </div>
        </div>
        <div className="s-to">
          <div className="s-bold">INVOICE TO: {d.customer.name}</div>
          {d.customer.address && <div className="s-line">{d.customer.address}</div>}
          {d.customer.trn && <div className="s-bold">VAT: {d.customer.trn}</div>}
        </div>
        <table className="s-table">
          <thead><tr><th style={{ width: 54 }}>SL NO</th><th>DESCRIPTION</th><th className="r" style={{ width: 96 }}>AMOUNT</th><th className="r" style={{ width: 84 }}>VAT</th><th className="r" style={{ width: 104 }}>TOTAL AMOUNT</th></tr></thead>
          <tbody>
            {d.lines.map((l: any) => (
              <tr key={l.lineNo}>
                <td className="c">{String(l.lineNo).padStart(2, '0')}</td><td>{l.description}</td>
                <td className="r">{aed(l.net)}</td><td className="r">{aed(l.vat)}</td><td className="r">{aed(l.net + l.vat)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr><td colSpan={4} className="r s-bold">TOTAL AMOUNT</td><td className="r s-bold">{aed(d.gross)}</td></tr></tfoot>
        </table>
        <div className="s-words">{words}{words.endsWith('.') ? '' : '.'}</div>
        <div className="s-notes">
          <div><strong>Narration:</strong> {narration}</div>
          {paymentMode && <div style={{ marginTop: 8 }}><strong>Payment mode:</strong> {paymentMode}</div>}
          {isPf && <div style={{ marginTop: 10, fontWeight: 600 }}>This is a proforma invoice. It is not a tax invoice and cannot be used to claim input VAT.</div>}
        </div>
      </div>
      <SignBlock co={co} brand={brand} seal={d.status !== 'draft'} />
      <div className="s-foot">{[co.address, co.phone, co.invoiceFooter].filter(Boolean).join(' · ')}</div>
    </div>
  );
}

const KIND_TITLE: Record<string, string> = { TAX_INVOICE: 'Tax Invoice', PROFORMA: 'Proforma Invoice', CREDIT_NOTE: 'Credit Note' };
const LIST: Record<string, [string, string]> = { TAX_INVOICE: ['/sales', 'Invoices'], PROFORMA: ['/proformas', 'Proformas'], CREDIT_NOTE: ['/credit-notes', 'Credit notes'] };

export function SalesView() {
  const { id } = useParams();
  const nav = useNavigate();
  const toast = useToast();
  const { can } = useSession();
  const q = useQuery<any>(`/api/sales-docs/${id}`);
  const [modal, setModal] = useState<null | 'post' | 'void' | 'delete' | 'apply' | 'refund'>(null);
  const [busy, setBusy] = useState(false);
  const brand = useInvoiceBranding(); // layout, default payment mode, logo / stamp / signature
  const d = q.data;

  const run = async (fn: () => Promise<any>, ok?: string, then?: (r: any) => void) => {
    setBusy(true);
    try { const r = await fn(); if (ok) toast.ok(ok); q.reload(); then?.(r); } catch (e: any) { toast.error(e.message); } finally { setBusy(false); }
  };

  if (!d) return <div className="page"><Loading q={q}><span /></Loading></div>;
  const isInv = d.kind === 'TAX_INVOICE', isPf = d.kind === 'PROFORMA', isCn = d.kind === 'CREDIT_NOTE';
  const editable = d.status === 'draft' || (isPf && d.status === 'sent');
  const paid = isInv && d.status === 'posted' && d.outstanding === 0;
  const co = d.company;
  const [listTo, listLabel] = LIST[d.kind];
  const title = d.docNo ?? `Draft ${KIND_TITLE[d.kind].toLowerCase()}`;

  const stamp = d.status === 'void' ? ['void', 'Void'] : paid ? ['paid', 'Paid'] : isPf ? ['proforma', 'Not a tax invoice'] : d.status === 'draft' ? ['proforma', 'Draft'] : null;

  return (
    <div className="page">
      <PageHeader
        title={<span className="row" style={{ gap: 14 }}>{title} <StatusBadge status={d.status} /></span>}
        crumbs={[{ to: listTo, label: listLabel }, { label: title }]}
        sub={`${d.customer.name} · ${fmtDate(d.docDate)}`}
        actions={<>
          <Button icon="print" onClick={() => window.print()}>Print / PDF</Button>
          {editable && can('sales.create') && <Button icon="edit" onClick={() => nav(`/sales/${id}/edit`)}>Edit</Button>}
          {isPf && d.status === 'draft' && can('sales.create') && <Button icon="send" onClick={() => run(() => api.post(`/api/sales-docs/${id}/send`), 'Marked as sent')}>Mark sent</Button>}
          {isPf && editable && !d.convertedToId && can('sales.create') && <Button variant="primary" icon="arrow" loading={busy} onClick={() => run(() => api.post(`/api/sales-docs/${id}/convert`, {}), 'Tax invoice draft created', (r) => nav(`/sales/${r.id}`))}>Convert to tax invoice</Button>}
          {!isPf && d.status === 'draft' && can('sales.post') && <Button variant="primary" icon="check" onClick={() => setModal('post')}>Post</Button>}
        </>}
      />

      {d.status === 'draft' && !isPf && <div className="mb-16"><Notice tone="warn">This is a draft. It has no number and nothing has been posted to the accounts or VAT yet.{!can('sales.post') && ' An accountant will review and post it.'}</Notice></div>}
      {isPf && d.convertedToId && d.status !== 'converted' && <div className="mb-16"><Notice>A tax invoice is being prepared from this proforma. <Link className="link" to={`/sales/${d.convertedToId}`}>Open the draft invoice</Link>.</Notice></div>}
      {isPf && d.status === 'converted' && <div className="mb-16"><Notice tone="good">This proforma was converted and is now locked. <Link className="link" to={`/sales/${d.convertedToId}`}>View the tax invoice</Link>.</Notice></div>}
      {d.convertedFromId && <div className="mb-16"><Notice>Created from proforma <Link className="link" to={`/sales/${d.convertedFromId}`}>view proforma</Link>.</Notice></div>}

      <div className="view-grid">
        <div className="paper-wrap">
          {brand.style === 'simple' ? <SimplePaper d={d} co={co} brand={brand} stamp={stamp} /> : (
          <div className="paper">
            {stamp && <div className={`stamp ${stamp[0]}`}>{stamp[1]}</div>}
            <div className="p-head">
              <div>
                {brand.has('logo') && <BrandImg className="p-logo" src={brand.url('logo')} alt={co.legalName ?? co.name} />}
                <div className="p-co">{co.legalName ?? co.name}</div>
                <div className="p-sub">{co.address}{co.address && <br />}{[co.phone, co.email].filter(Boolean).join(' · ')}<br />{co.trn && <>TRN {co.trn}</>}</div>
              </div>
              <div>
                <div className="p-title">{KIND_TITLE[d.kind]}</div>
                <div className="p-sub right">{d.docNo ? <>No. <strong>{d.docNo}</strong></> : 'No number until posted'}<br />Date {fmtDate(d.docDate)}{d.dueDate && !isCn && <><br />Due {fmtDate(d.dueDate)}</>}{d.supplyDate && <><br />Supply date {fmtDate(d.supplyDate)}</>}</div>
              </div>
            </div>
            <hr className="p-rule" />
            <div className="p-meta">
              <div>
                <h5>Bill to</h5>
                <strong>{d.customer.name}</strong>
                <div className="p-sub">{d.customer.address}{d.customer.address && <br />}{d.customer.trn ? <>TRN {d.customer.trn}</> : 'TRN not provided'}</div>
              </div>
              <div>
                <h5>Details</h5>
                <div className="p-sub" style={{ marginTop: 0 }}>
                  {d.project && <>Project: {d.project.code} · {d.project.name}<br /></>}
                  {d.reference && <>Reference: {d.reference}<br /></>}
                  {d.original && <>Credit against invoice {d.original.docNo}<br /></>}
                  Currency: UAE Dirham (AED)
                </div>
              </div>
            </div>

            <table style={{ marginTop: 22 }}>
              <thead><tr><th style={{ width: 24 }}>#</th><th>Description</th><th className="r">Qty</th><th className="r">Unit price</th><th className="r">Net</th><th className="r">VAT</th><th className="r">VAT amt</th><th className="r">Total</th></tr></thead>
              <tbody>
                {d.lines.map((l: any) => (
                  <tr key={l.lineNo}>
                    <td>{l.lineNo}</td><td>{l.description}</td><td className="r">{Number(l.quantity)}</td><td className="r">{aed(l.unitPrice)}</td>
                    <td className="r">{aed(l.net)}</td><td className="r">{l.rateBp ? `${l.rateBp / 100}%` : l.taxCode}</td><td className="r">{aed(l.vat)}</td><td className="r">{aed(l.net + l.vat)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="p-totals">
              <div><span>Total before VAT</span><span>{aed(d.net)}</span></div>
              <div><span>VAT</span><span>{aed(d.vat)}</span></div>
              <div className="grand"><span>{isCn ? 'Credit total' : isPf ? 'Amount requested' : 'Total due'}</span><span>AED {aed(d.gross)}</span></div>
            </div>
            <div className="p-sub" style={{ marginTop: 14 }}>{dirhamsInWords(d.gross)}</div>
            {d.notes && <div style={{ marginTop: 22, whiteSpace: 'pre-wrap' }}><div className="p-sub"><strong>{isCn ? 'Reason for this credit note' : 'Notes'}</strong></div>{d.notes}</div>}
            {d.terms && <div style={{ marginTop: 14, whiteSpace: 'pre-wrap' }}><div className="p-sub"><strong>Payment terms</strong></div>{d.terms}</div>}
            {co.bankDetails && isInv && <div style={{ marginTop: 14 }}><div className="p-sub"><strong>Bank details</strong></div>{co.bankDetails}</div>}
            {isPf && <div style={{ marginTop: 18, fontWeight: 600 }}>This is a proforma invoice. It is not a tax invoice and cannot be used to claim input VAT.</div>}
            {(brand.has('stamp') || brand.has('signature')) && d.status !== 'draft' && <SignBlock co={co} brand={brand} seal />}
            <div className="p-foot">{co.invoiceFooter ?? ' '}{co.invoiceFooter ? ' · ' : ''}{co.legalName ?? co.name}{co.trn ? ` · TRN ${co.trn}` : ''}</div>
          </div>
          )}
        </div>

        <div className="col gap-16 no-print">
          <Card>
            <h3>Summary</h3>
            <dl className="kv small">
              <dt>Status</dt><dd><StatusBadge status={d.status} /></dd>
              <dt>Total</dt><dd><Money v={d.gross} /></dd>
              {isInv && d.status === 'posted' && <><dt>Received</dt><dd><Money v={d.gross - (d.outstanding ?? 0)} /></dd><dt>Outstanding</dt><dd><strong><Money v={d.outstanding} /></strong></dd></>}
              {d.entryId && <><dt>Ledger entry</dt><dd><Link className="link" to={`/journals/${d.entryId}`}>{d.docNo}</Link></dd></>}
              {d.original && <><dt>Credits</dt><dd><Link className="link" to={`/sales/${d.original.id}`}>{d.original.docNo}</Link></dd></>}
            </dl>
          </Card>

          {isInv && d.status === 'posted' && (
            <Card>
              <h3>Next steps</h3>
              <div className="col gap-8">
                {can('settle.create') && !paid && <Button variant="primary" icon="receipt" onClick={() => nav(`/receipts/new?customer=${d.customerId}&invoice=${d.id}`)}>Record a receipt</Button>}
                {can('sales.create') && <Button icon="credit" onClick={() => nav(`/sales/new?kind=CREDIT_NOTE&original=${d.id}&customer=${d.customerId}`)}>Issue a credit note</Button>}
              </div>
            </Card>
          )}

          {isCn && d.status === 'posted' && (
            <Card>
              <h3>Unused credit</h3>
              <div className="display" style={{ fontSize: 28 }}><Money v={d.creditUnapplied} /></div>
              <div className="small muted mt-8">
                {d.creditUnapplied > 0
                  ? 'The customer has credit waiting. Use it against another invoice they owe, or pay it back.'
                  : 'All of this credit has been used.'}
              </div>
              {d.creditUnapplied > 0 && (can('sales.post') || can('settle.create')) && (
                <div className="col gap-8 mt-16">
                  {can('sales.post') && <Button variant="primary" icon="invoice" onClick={() => setModal('apply')}>Apply to invoices</Button>}
                  {can('settle.create') && <Button icon="bank" onClick={() => setModal('refund')}>Refund to customer</Button>}
                </div>
              )}
            </Card>
          )}

          {d.applied.length > 0 && (
            <Card>
              <h3>{isCn ? 'How this credit was used' : 'Receipts & credits applied'}</h3>
              <div className="col gap-8 small">
                {d.applied.map((a: any, i: number) => {
                  const label: Record<string, string> = { receipt: 'Receipt', refund: 'Refund to customer', credit_note: 'Credit note', applied_to: 'Applied to invoice' };
                  const to = a.source === 'receipt' || a.source === 'refund' ? `/receipts/${a.sourceId}` : `/sales/${a.sourceId}`;
                  return (
                    <div key={i} className="row">
                      <div className="grow">
                        <Link className="link mono" to={to}>{a.receiptNo}</Link>
                        <div className="muted">{fmtDate(a.date)} · {label[a.source] ?? a.source}</div>
                      </div>
                      <Money v={a.amount} />
                    </div>
                  );
                })}
              </div>
            </Card>
          )}

          {(d.status === 'posted' && can('sales.post')) || (editable && can('sales.create')) ? (
            <Card>
              <h3>Manage</h3>
              <div className="col gap-8">
                {d.status === 'posted' && can('sales.post') && <Button variant="danger" icon="undo" onClick={() => setModal('void')}>Void this {isCn ? 'credit note' : 'invoice'}</Button>}
                {editable && can('sales.create') && <Button variant="danger" icon="trash" onClick={() => setModal('delete')}>Delete this {isPf ? 'proforma' : 'draft'}</Button>}
                {d.status === 'posted' && <div className="small muted">Posted documents are never edited or deleted. Voiding posts a reversing entry and keeps the number.</div>}
              </div>
            </Card>
          ) : null}
        </div>
      </div>

      {modal === 'post' && (
        <ReasonModal title={`Post this ${KIND_TITLE[d.kind].toLowerCase()}?`} confirmLabel="Post" onClose={() => setModal(null)}
          message={<>It will be numbered now, posted to the accounts and included in the VAT return. After posting it cannot be edited — only voided. Total <strong>AED {aed(d.gross)}</strong>.</>}
          onConfirm={async () => { const r = await api.post(`/api/sales-docs/${id}/post`); toast.ok(`Posted ${r.docNo}`); q.reload(); }} />
      )}
      {modal === 'void' && (
        <ReasonModal title={`Void ${d.docNo}?`} confirmLabel="Void" danger askReason onClose={() => setModal(null)}
          message="A reversing entry is posted and the VAT is removed from the return. The number stays on record. If receipts or credit notes are applied, reverse those first."
          onConfirm={async (reason) => { await api.post(`/api/sales-docs/${id}/void`, { reason }); toast.ok('Voided'); q.reload(); }} />
      )}
      {modal === 'apply' && <ApplyCreditModal cn={d} onClose={() => setModal(null)} onDone={() => { setModal(null); q.reload(); }} />}
      {modal === 'refund' && <RefundModal cn={d} onClose={() => setModal(null)} onDone={() => { setModal(null); q.reload(); }} />}
      {modal === 'delete' && (
        <ReasonModal title="Delete this draft?" confirmLabel="Delete" danger onClose={() => setModal(null)} message="Nothing was posted, so this just removes the draft."
          onConfirm={async () => { await api.del(`/api/sales-docs/${id}`); toast.ok('Deleted'); nav(listTo); }} />
      )}
    </div>
  );
}
