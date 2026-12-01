import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, qs, useQuery } from '../../lib/api';
import { addDays, aed, todayStr } from '../../lib/fmt';
import { customers, useLookups } from '../../lib/lookups';
import { useSession } from '../../lib/session';
import { Button, Card, Combobox, DateInput, ErrorNote, Field, Input, Loading, Notice, PageHeader, TextArea, useToast } from '../../ui/kit';
import { blankLine, computeTotals, LinesEditor, type LineVal } from '../../ui/LinesEditor';
import { PartyAdder } from '../../ui/QuickAddParty';
import { ProjectAdder } from '../../ui/QuickAddMore';
import { useInvoiceBranding } from './branding';
import type { SalesKind } from './SalesList';

const TITLES: Record<SalesKind, string> = { TAX_INVOICE: 'tax invoice', PROFORMA: 'proforma invoice', CREDIT_NOTE: 'credit note' };

export function SalesEditor() {
  const { id } = useParams();
  const [sp] = useSearchParams();
  const nav = useNavigate();
  const toast = useToast();
  const { can } = useSession();
  const { accounts, taxCodes, parties, projects } = useLookups();
  const editing = !!id;
  const existing = useQuery<any>(id ? `/api/sales-docs/${id}` : null);

  const [kind, setKind] = useState<SalesKind>((sp.get('kind') as SalesKind) || 'TAX_INVOICE');
  const [customerId, setCustomerId] = useState<string | null>(sp.get('customer'));
  const [projectId, setProjectId] = useState<string | null>(sp.get('project'));
  const [docDate, setDocDate] = useState(todayStr());
  const [dueDate, setDueDate] = useState('');
  const [supplyDate, setSupplyDate] = useState('');
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const [terms, setTerms] = useState('');
  const [originalDocId, setOriginalDocId] = useState<string | null>(sp.get('original'));
  const [lines, setLines] = useState<LineVal[]>([blankLine()]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<'draft' | 'post' | null>(null);
  const key = useRef(crypto.randomUUID());
  const loaded = useRef(false);

  // the company's "simple" layout calls these fields Narration and Payment mode; a NEW document starts with the company's default payment mode
  const brand = useInvoiceBranding();
  const simple = brand.style === 'simple';
  const prefilled = useRef(false);
  useEffect(() => {
    if (editing || !brand.ready || prefilled.current) return;
    prefilled.current = true;
    if (brand.paymentMode && kind !== 'CREDIT_NOTE') setTerms((t) => t || brand.paymentMode);
  }, [editing, brand.ready, brand.paymentMode, kind]);

  // defaults for the first line: contract revenue + standard-rated
  useEffect(() => {
    if (editing || !accounts.length || !taxCodes.length) return;
    setLines((ls) => (ls.length === 1 && !ls[0].accountId && !ls[0].taxCodeId
      ? [{ ...ls[0], accountId: accounts.find((a) => a.code === '4010')?.id ?? accounts.find((a) => a.type === 'Revenue' && a.isPostable)?.id ?? null, taxCodeId: taxCodes.find((t) => t.code === 'SR')?.id ?? null }]
      : ls));
  }, [editing, accounts, taxCodes]);

  // load an existing draft into the form
  useEffect(() => {
    const d = existing.data;
    if (!d || loaded.current) return;
    loaded.current = true;
    setKind(d.kind); setCustomerId(d.customerId); setProjectId(d.projectId); setDocDate(d.docDate); setDueDate(d.dueDate ?? ''); setSupplyDate(d.supplyDate ?? '');
    setReference(d.reference ?? ''); setNotes(d.notes ?? ''); setTerms(d.terms ?? ''); setOriginalDocId(d.originalDocId ?? null);
    setLines(d.lines.map((l: any) => ({ description: l.description, quantity: Number(l.quantity), unitPrice: l.unitPrice, accountId: l.accountId, taxCodeId: l.taxCodeId, projectId: l.projectId, vehicleId: null })));
  }, [existing.data]);

  // credit notes: pick the invoice being credited
  const origList = useQuery<any[]>(kind === 'CREDIT_NOTE' && customerId ? `/api/sales-docs${qs({ kind: 'TAX_INVOICE', status: 'posted', customerId })}` : null);
  const orig = useQuery<any>(kind === 'CREDIT_NOTE' && originalDocId ? `/api/sales-docs/${originalDocId}` : null);
  useEffect(() => { if (kind === 'CREDIT_NOTE' && orig.data && !customerId) setCustomerId(orig.data.customerId); }, [orig.data, kind, customerId]);

  const customer = parties.find((p) => p.id === customerId);
  useEffect(() => { if (!editing && customer && !dueDate) setDueDate(addDays(docDate, customer.paymentTermsDays)); }, [customer?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const totals = useMemo(() => computeTotals(lines, taxCodes), [lines, taxCodes]);

  const valid = customerId && lines.every((l) => l.description.trim() && l.unitPrice !== null && l.accountId && l.taxCodeId) && (kind !== 'CREDIT_NOTE' || (originalDocId && notes.trim().length >= 3));
  // Plain-words list of what stops the buttons working, so a greyed-out Save is never a mystery.
  const missing: string[] = [];
  if (!customerId) missing.push(kind === 'CREDIT_NOTE' ? 'Choose the customer' : 'Choose the customer (not in the list? use "Add a new customer" under the field)');
  lines.forEach((l, i) => {
    const m = [!l.description.trim() && 'a description', l.unitPrice === null && 'a unit price', !l.accountId && 'a revenue account', !l.taxCodeId && 'a tax code'].filter(Boolean);
    if (m.length) missing.push(`Item ${i + 1}: add ${m.join(', ')}`);
  });
  if (kind === 'CREDIT_NOTE') {
    if (!originalDocId) missing.push('Choose the invoice this credit note applies to');
    if (notes.trim().length < 3) missing.push('Write the reason for the credit note');
  }
  const noInvoicesToCredit = kind === 'CREDIT_NOTE' && !!customerId && !originalDocId && !origList.loading && (origList.data ?? []).length === 0;

  const save = async (post: boolean) => {
    setErr(null); setBusy(post ? 'post' : 'draft');
    const body = {
      kind, customerId, projectId, docDate, dueDate: dueDate || null, supplyDate: supplyDate || null, reference, notes, terms, originalDocId: kind === 'CREDIT_NOTE' ? originalDocId : null,
      lines: lines.map((l) => ({ description: l.description.trim(), quantity: l.quantity, unitPrice: l.unitPrice, accountId: l.accountId, taxCodeId: l.taxCodeId, projectId: l.projectId })),
      postNow: post, ...(editing ? {} : { idempotencyKey: key.current }),
    };
    try {
      const r = editing ? await api.put(`/api/sales-docs/${id}`, body) : await api.post('/api/sales-docs', body);
      toast.ok(post ? `Posted ${r.docNo ?? ''}`.trim() : 'Saved');
      nav(`/sales/${r.id}`);
    } catch (e: any) { setErr(e.message); } finally { setBusy(null); }
  };

  if (editing && !existing.data) return <div className="page"><Loading q={existing}><span /></Loading></div>;
  const canPost = can('sales.post') && kind !== 'PROFORMA';
  const title = `${editing ? 'Edit' : 'New'} ${TITLES[kind]}`;

  return (
    <div className="page">
      <PageHeader title={title} crumbs={[{ to: kind === 'PROFORMA' ? '/proformas' : kind === 'CREDIT_NOTE' ? '/credit-notes' : '/sales', label: kind === 'PROFORMA' ? 'Proformas' : kind === 'CREDIT_NOTE' ? 'Credit notes' : 'Invoices' }, { label: title }]} />
      {kind === 'PROFORMA' && <div className="mb-16"><Notice>A proforma is a request for payment, <strong>not a tax invoice</strong>. It has its own number series and posts nothing to your accounts or VAT. Convert it to a tax invoice when the work is billed.</Notice></div>}
      {kind === 'CREDIT_NOTE' && <div className="mb-16"><Notice>A credit note reduces an invoice and the VAT on it. It cannot be larger than what is still creditable on the invoice.</Notice></div>}

      <Card>
        <div className="form-grid">
          <Field label="Customer" className="s4">
            <Combobox value={customerId} onChange={setCustomerId} options={customers(parties).filter((p) => p.isActive).map((p) => ({ id: p.id, label: p.name, sub: p.trn ? `TRN ${p.trn}` : undefined }))} placeholder="Choose a customer" disabled={kind === 'CREDIT_NOTE' && !!originalDocId} />
            {kind !== 'CREDIT_NOTE' && !editing && <PartyAdder kind="customer" count={customers(parties).filter((p) => p.isActive).length} onCreated={(p) => setCustomerId(p.id)} />}
          </Field>
          <Field label="Project" className="s4">
            <Combobox value={projectId} onChange={setProjectId} allowClear options={projects.filter((p) => p.status === 'active' || p.id === projectId).map((p) => ({ id: p.id, label: p.code, sub: p.name }))} placeholder="No project" />
            {!editing && <ProjectAdder count={projects.filter((p) => p.status === 'active').length} onCreated={(p) => setProjectId(p.id)} />}
          </Field>
          <Field label="Reference / PO" className="s4"><Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Client PO, milestone..." /></Field>
          {kind === 'CREDIT_NOTE' && (
            <Field label="Invoice being credited" className="s6" error={!originalDocId ? 'Choose the invoice this credit note applies to' : undefined}>
              <Combobox value={originalDocId} onChange={setOriginalDocId} options={(origList.data ?? []).map((d) => ({ id: d.id, label: d.docNo, sub: `${aed(d.gross)} · ${d.docDate}` }))} placeholder={customerId ? 'Choose an invoice' : 'Choose the customer first'} />
            </Field>
          )}
          <Field label={kind === 'PROFORMA' ? 'Proforma date' : 'Invoice date'} className="s3"><DateInput value={docDate} onChange={(e) => setDocDate(e.target.value)} /></Field>
          <Field label="Due date" className="s3" hint={customer ? `${customer.paymentTermsDays}-day terms` : undefined}><DateInput value={dueDate} onChange={(e) => setDueDate(e.target.value)} /></Field>
          <Field label="Supply date" className="s3" hint="Only if different from the invoice date"><DateInput value={supplyDate} onChange={(e) => setSupplyDate(e.target.value)} /></Field>
        </div>
      </Card>

      <div className="card mt-16">
        <h3>Items</h3>
        <LinesEditor lines={lines} onChange={setLines} mode="sales" />
        <div className="small muted mt-16">
          VAT is worked out per line. Choose <strong>Disbursement</strong> for costs you paid on the client's behalf (for example DEWA connection fees) — they are passed through at cost, are not revenue, and carry no VAT.
        </div>
      </div>

      <div className="grid c2 mt-16">
        <Card><Field label={kind === 'CREDIT_NOTE' ? 'Reason for the credit note (required)' : simple ? 'Narration' : 'Notes shown on the document'} hint={kind === 'CREDIT_NOTE' ? 'Printed on the credit note — for example "scope reduced", "goods returned", "price correction".' : undefined}><TextArea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={kind === 'CREDIT_NOTE' ? 'Why is this invoice being credited?' : simple ? 'e.g. 100% against the invoice amount' : 'Scope, milestone, bank transfer instructions...'} /></Field></Card>
        <Card><Field label={simple ? 'Payment mode' : 'Payment terms'}><TextArea value={terms} onChange={(e) => setTerms(e.target.value)} placeholder={simple ? 'e.g. Cheque to <company name>' : 'e.g. 50% advance, balance on handover'} /></Field></Card>
      </div>

      {noInvoicesToCredit && <div className="mt-16"><Notice tone="warn">This customer has <strong>no posted invoices</strong> to credit. Post the invoice first (Invoices), then come back and create the credit note.</Notice></div>}
      {missing.length > 0 && (
        <div className="mt-16"><Notice>
          <strong>Before you can save:</strong>
          <ul style={{ margin: '6px 0 0 18px', padding: 0 }}>{missing.map((m) => <li key={m}>{m}</li>)}</ul>
        </Notice></div>
      )}
      <ErrorNote error={err} />
      <div className="sticky-actions">
        <span className="grow muted">Total <strong style={{ color: 'var(--ink)' }}>AED {aed(totals.gross)}</strong></span>
        <Button variant="ghost" onClick={() => nav(-1)}>Cancel</Button>
        <Button variant={canPost ? 'secondary' : 'primary'} disabled={!valid || busy !== null} loading={busy === 'draft'} onClick={() => save(false)}>{kind === 'PROFORMA' ? 'Save proforma' : 'Save draft'}</Button>
        {canPost && <Button variant="primary" disabled={!valid || busy !== null} loading={busy === 'post'} onClick={() => save(true)}>Save &amp; post</Button>}
      </div>
    </div>
  );
}
