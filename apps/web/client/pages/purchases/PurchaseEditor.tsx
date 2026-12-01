import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, qs, useQuery } from '../../lib/api';
import { aed, addDays, fmtDate, todayStr } from '../../lib/fmt';
import { suppliers, useLookups } from '../../lib/lookups';
import { useSession } from '../../lib/session';
import { PartyAdder } from '../../ui/QuickAddParty';
import { ProjectAdder, VehicleAdder } from '../../ui/QuickAddMore';
import { blankLine, computeTotals, LinesEditor, type LineVal } from '../../ui/LinesEditor';
import { Button, Card, Combobox, DateInput, ErrorNote, Field, Input, Loading, Notice, PageHeader, Select, TextArea, useToast } from '../../ui/kit';
import { TrnInput } from '../../ui/TrnInput';
import { cleanTrn, docPath, KIND_LABEL, newKey, trnOk } from './util';

type Kind = 'BILL' | 'DEBIT_NOTE' | 'EXPENSE';

const toLines = (ls: any[]): LineVal[] =>
  ls.map((l) => ({ description: l.description, quantity: Number(l.quantity), unitPrice: l.unitPrice, accountId: l.accountId, taxCodeId: l.taxCodeId, projectId: l.projectId ?? null, vehicleId: l.vehicleId ?? null }));

export function PurchaseEditor({ forcedKind }: { forcedKind?: Kind }) {
  const { id } = useParams();
  const [sp] = useSearchParams();
  const nav = useNavigate();
  const toast = useToast();
  const { can, company } = useSession();
  const { parties, accounts, projects, taxCodes, vehicles: vehiclesList } = useLookups();
  const editing = !!id;
  const existing = useQuery<any>(editing ? `/api/purchase-docs/${id}` : null);
  const originalId = sp.get('original');
  const original = useQuery<any>(!editing && originalId ? `/api/purchase-docs/${originalId}` : null);

  const kind: Kind = (existing.data?.kind as Kind) ?? forcedKind ?? ((sp.get('kind') as Kind) || 'BILL');
  const key = useRef(newKey());

  const [supplierId, setSupplierId] = useState<string | null>(null);
  const [invoiceNo, setInvoiceNo] = useState('');
  const [trn, setTrn] = useState('');
  const [payee, setPayee] = useState('');
  const [paidFrom, setPaidFrom] = useState(sp.get('paidFrom') ?? ''); // the petty cash screen opens a spend with its box already chosen
  const [docDate, setDocDate] = useState(todayStr());
  const [dueDate, setDueDate] = useState('');
  const [projectId, setProjectId] = useState<string | null>(null);
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const [originalDocId, setOriginalDocId] = useState<string | null>(originalId);
  const [lines, setLines] = useState<LineVal[]>([blankLine()]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);

  // load an existing draft
  useEffect(() => {
    const d = existing.data;
    if (!d) return;
    setSupplierId(d.supplierId); setInvoiceNo(d.supplierInvoiceNo ?? ''); setTrn(d.supplierTrn ?? ''); setPayee(d.payee ?? ''); setPaidFrom(d.paidFromAccountId ?? '');
    setDocDate(d.docDate); setDueDate(d.dueDate ?? ''); setProjectId(d.projectId); setReference(d.reference ?? ''); setNotes(d.notes ?? ''); setOriginalDocId(d.originalDocId);
    setLines(d.lines.length ? toLines(d.lines) : [blankLine()]);
  }, [existing.data]);

  // a debit note starts from the bill it corrects
  useEffect(() => {
    const o = original.data;
    if (!o) return;
    setSupplierId(o.supplierId); setTrn(o.supplierTrn ?? ''); setInvoiceNo(`DN-${o.supplierInvoiceNo ?? ''}`); setLines(toLines(o.lines)); setProjectId(o.projectId);
  }, [original.data]);

  const supplierList = useMemo(() => suppliers(parties).filter((p) => p.isActive || p.id === supplierId), [parties, supplierId]);
  const banks = accounts.filter((a) => a.isBank);
  const totals = computeTotals(lines, taxCodes);
  const needsSupplier = kind !== 'EXPENSE';

  const pickSupplier = (pid: string | null, justCreated?: { id: string; trn: string | null; name: string; paymentTermsDays: number }) => {
    setSupplierId(pid);
    const p = justCreated ?? parties.find((x) => x.id === pid); // a supplier added a moment ago may not be in `parties` yet
    if (p) { setTrn(p.trn ?? ''); if (kind !== 'DEBIT_NOTE') setDueDate(addDays(docDate, p.paymentTermsDays)); if (kind === 'EXPENSE' && !payee) setPayee(p.name); }
  };

  // For debit notes without a pre-selected bill: let the user choose among that supplier's posted bills
  const bills = useQuery<any[]>(kind === 'DEBIT_NOTE' && supplierId && !originalId ? `/api/purchase-docs${qs({ kind: 'BILL', status: 'posted', supplierId })}` : null);

  const problems = (): string[] => {
    const p: string[] = [];
    if (needsSupplier && !supplierId) p.push('Choose a supplier (not in the list? use "Add a new supplier" under the field).');
    if (kind === 'BILL' && !invoiceNo.trim()) p.push("Enter the supplier's invoice number.");
    if (kind === 'DEBIT_NOTE' && !originalDocId) p.push('Choose the bill this debit note corrects.');
    if (kind === 'EXPENSE' && !paidFrom) p.push('Choose the bank or cash account the money came from.');
    if (kind === 'EXPENSE' && !payee.trim() && !supplierId) p.push('Say who was paid.');
    if (!trnOk(trn)) p.push('The supplier TRN must be 15 digits.');
    for (const [i, l] of lines.entries()) {
      if (!l.description.trim()) p.push(`Line ${i + 1}: add a description.`);
      if (l.unitPrice === null) p.push(`Line ${i + 1}: enter a price.`);
      if (!l.accountId) p.push(`Line ${i + 1}: choose an account.`);
      if (!l.taxCodeId) p.push(`Line ${i + 1}: choose a tax treatment.`);
    }
    return p;
  };
  const validate = (): string | null => problems()[0] ?? null;

  const save = async (post: boolean) => {
    const v = validate();
    if (v) { setError(v); return; }
    setBusy(true); setError(null); setWarnings([]);
    const body = {
      kind, supplierId: supplierId ?? null, supplierInvoiceNo: invoiceNo.trim() || null, supplierTrn: cleanTrn(trn) || null, payee: payee.trim() || null,
      paidFromAccountId: kind === 'EXPENSE' ? paidFrom : null, docDate, dueDate: dueDate || null, projectId, reference: reference.trim() || null, notes: notes.trim() || null,
      originalDocId: kind === 'DEBIT_NOTE' ? originalDocId : null,
      lines: lines.map((l) => ({ description: l.description.trim(), quantity: l.quantity, unitPrice: l.unitPrice ?? 0, accountId: l.accountId, taxCodeId: l.taxCodeId, projectId: l.projectId, vehicleId: l.vehicleId ?? null })),
      postNow: post,
    };
    try {
      const r = editing ? await api.put(`/api/purchase-docs/${id}`, body) : await api.post('/api/purchase-docs', { ...body, idempotencyKey: key.current });
      toast.ok(post ? `Posted ${r.docNo ?? ''}`.trim() : 'Draft saved');
      nav(docPath(kind, r.id ?? id!), { replace: true });
    } catch (e: any) {
      setError(e.message);
      // surface the warnings the server computed even when it refused
    } finally { setBusy(false); }
  };

  // live warning: a "no VAT" supplier treatment while the supplier has a TRN
  const liveWarnings = useMemo(() => {
    if (!trn || !trnOk(trn)) return [] as string[];
    return lines.flatMap((l) => {
      const t = taxCodes.find((x) => x.id === l.taxCodeId);
      return t && (t.treatment === 'unregistered' || t.treatment === 'oos') ? [`"${l.description || 'Line'}" is coded ${t.code}, but this supplier has a TRN. Registered suppliers normally charge 5% VAT — check the invoice.`] : [];
    });
  }, [lines, trn, taxCodes]);

  if (editing && existing.loading && !existing.data) return <div className="page"><Loading q={existing}>{null}</Loading></div>;
  if (editing && existing.error) return <div className="page"><PageHeader title="Edit" /><ErrorNote error={existing.error} /></div>;
  if (editing && existing.data && existing.data.status !== 'draft') {
    return <div className="page"><PageHeader title="Cannot edit" /><Notice tone="warn">This {KIND_LABEL[kind].toLowerCase()} is {existing.data.status} and can no longer be edited. Void it and enter a new one if something is wrong.</Notice></div>;
  }

  const titleBase = KIND_LABEL[kind];
  const listPath = kind === 'EXPENSE' ? '/expenses' : '/purchases';
  return (
    <div className="page">
      <PageHeader
        crumbs={[{ to: listPath, label: kind === 'EXPENSE' ? 'Expenses' : 'Supplier bills' }, { label: editing ? 'Edit draft' : 'New' }]}
        title={`${editing ? 'Edit' : 'New'} ${titleBase.toLowerCase()}`}
        sub={company ? `Recorded in ${company.name}` : undefined}
      />
      <Card>
        <div className="form-grid">
          {needsSupplier ? (
            <Field label="Supplier" className="s6">
              <Combobox value={supplierId} onChange={(v) => pickSupplier(v)} placeholder="Choose a supplier" options={supplierList.map((p) => ({ id: p.id, label: p.name, sub: p.trn ? `TRN ${p.trn}` : 'no TRN' }))} />
              <PartyAdder kind="supplier" count={supplierList.length} onCreated={(p) => pickSupplier(p.id, p)} />
            </Field>
          ) : (
            <>
              <Field label="Paid to" className="s4"><Input value={payee} onChange={(e) => setPayee(e.target.value)} placeholder="DEWA, ENOC, Dubai Municipality…" /></Field>
              <Field label="Supplier (optional)" className="s4" hint="Link a supplier if you have a tax invoice from them."><Combobox value={supplierId} onChange={(v) => pickSupplier(v)} allowClear placeholder="None" options={suppliers(parties).map((p) => ({ id: p.id, label: p.name, sub: p.trn ? `TRN ${p.trn}` : '' }))} /></Field>
            </>
          )}
          {kind === 'EXPENSE' && (
            <Field label="Paid from" className="s4">
              <Select value={paidFrom} onChange={(e) => setPaidFrom(e.target.value)}>
                <option value="">Choose bank or cash account</option>
                {banks.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
              </Select>
            </Field>
          )}
          {kind !== 'EXPENSE' && <Field label={kind === 'DEBIT_NOTE' ? "Supplier's credit note no." : "Supplier's invoice no."} className="s3"><Input value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} placeholder="As printed on their invoice" /></Field>}
          <Field label="Supplier TRN" className="s3" hint="Needed to claim input VAT."><TrnInput value={trn} onChange={setTrn} /></Field>
          <Field label="Date" className="s3"><DateInput value={docDate} onChange={(e) => setDocDate(e.target.value)} /></Field>
          {kind !== 'EXPENSE' && <Field label="Due date" className="s3"><DateInput value={dueDate} onChange={(e) => setDueDate(e.target.value)} /></Field>}
          <Field label="Project" className="s3">
            <Combobox value={projectId} onChange={setProjectId} allowClear placeholder="None" options={projects.filter((p) => p.status === 'active' || p.id === projectId).map((p) => ({ id: p.id, label: p.code, sub: p.name }))} />
            {!editing && <ProjectAdder count={projects.filter((p) => p.status === 'active').length} onCreated={(p) => setProjectId(p.id)} />}
          </Field>
          <Field label="Reference" className="s3"><Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="PO number, job note…" /></Field>
          {kind === 'DEBIT_NOTE' && (
            <Field label="Corrects bill" className="s6">
              {originalId ? <Input readOnly value={original.data ? `${original.data.docNo} · ${fmtDate(original.data.docDate)} · AED ${aed(original.data.gross)}` : '…'} /> : (
                <Select value={originalDocId ?? ''} onChange={(e) => setOriginalDocId(e.target.value || null)} disabled={!supplierId}>
                  <option value="">{supplierId ? 'Choose a posted bill' : 'Choose a supplier first'}</option>
                  {(bills.data ?? []).map((b: any) => <option key={b.id} value={b.id}>{b.docNo} · {b.supplierInvoiceNo} · AED {aed(b.gross)}</option>)}
                </Select>
              )}
            </Field>
          )}
        </div>
      </Card>

      <div className="mt-24">
        <details className="help-details mb-16">
          <summary><span className="badge blue">Help</span> What does "no VAT" mean on a purchase?</summary>
          <div className="help-body">
            <p className="muted" style={{ marginTop: 0 }}>Choose the reason, because each is reported differently. Never pick a no-VAT treatment just because the invoice shows no VAT.</p>
            <dl style={{ margin: 0 }}>
              <dt>NV-UNREG — supplier is not VAT-registered</dt><dd>Small suppliers (under AED 375,000 a year) charge no VAT. The full amount is the cost; no input VAT is claimed. Typical for cleaners and water suppliers. If the supplier shows a TRN, they are registered — use Standard 5%.</dd>
              <dt>OOS — outside the VAT system</dt><dd>Salaries, traffic fines, government fees and similar items that are not a taxable supply.</dd>
              <dt>DISB — disbursement</dt><dd>Something you paid in the client's name and will pass on at cost (for example a DEWA connection fee). It is held in a clearing account until it is re-billed, and is not your revenue or your expense.</dd>
              <dt>SR — Standard 5%</dt><dd>The normal case with a valid tax invoice. Needs the supplier's TRN so the input VAT can be claimed.</dd>
            </dl>
          </div>
        </details>
        <Card>
          <LinesEditor lines={lines} onChange={setLines} mode="purchase" vehicles={can('vehicles.read')} />
          {can('vehicles.read') && <div className="mt-16"><VehicleAdder count={vehiclesList.length} /></div>}
        </Card>
      </div>

      <div className="grid c2 mt-24">
        <Field label="Notes (internal)"><TextArea value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
        <div className="col">
          {problems().length > 0 && <Notice><strong>Before you can save:</strong><ul style={{ margin: '6px 0 0 18px', padding: 0 }}>{problems().map((m) => <li key={m}>{m}</li>)}</ul></Notice>}
          {[...liveWarnings, ...warnings].map((w, i) => <Notice key={i} tone="warn">{w}</Notice>)}
          <ErrorNote error={error} />
          {kind === 'BILL' && <Notice>After saving you can attach the supplier's tax invoice (PDF or photo) as evidence — a bill with input VAT should always have one.</Notice>}
        </div>
      </div>

      <div className="sticky-actions no-print">
        <Button variant="ghost" onClick={() => nav(listPath)}>Cancel</Button>
        <Button loading={busy} onClick={() => save(false)}>Save draft</Button>
        {can('purchases.post') && <Button variant="primary" loading={busy} onClick={() => save(true)}>Save &amp; post · AED {aed(totals.gross)}</Button>}
      </div>
    </div>
  );
}
