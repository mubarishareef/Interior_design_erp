import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  PostingError, buildCustomerRefundVoucher, buildSalesVoucher, convertProformaToInvoice, docTotals, lineAmounts, reverseVoucher,
  type DocLine, type PostingContext,
} from '@interior-books/engine';
import { conflict, notFound, parse, unprocessable, type Ctx } from '../context';
import type { Routes } from '../http';
import { audit, loadPostingContext, loadVoucher, nextNo, postVoucher, today } from '../ledger';
import { nextSalesNo } from './numbering';
import { assertNotPettyFund } from './petty';
import { docLine, idem, isoDate, optText, round4, text, uuid, type DocLineIn } from '../schemas';

const SALES_TREATMENTS = new Set(['standard', 'zero', 'exempt', 'oos', 'disbursement']);

const toEngine = (l: DocLineIn): DocLine => ({
  description: l.description, quantity: round4(l.quantity), unitPrice: l.unitPrice, accountId: l.accountId,
  taxCodeId: l.taxCodeId, projectId: l.projectId ?? undefined, vehicleId: l.vehicleId ?? undefined,
});

async function loadDoc(c: Ctx, id: string, lock = false) {
  const d = (await c.q(`select * from sales_docs where id = $1 ${lock ? 'for update' : ''}`, [id]))[0];
  if (!d) throw notFound('Document not found');
  return d;
}

async function dbLines(c: Ctx, docId: string): Promise<DocLine[]> {
  const rows = await c.q(
    // a line without its own project inherits the document's project, so job costing never silently loses a posting
    `select l.description, l.quantity, l.unit_price, l.account_id, l.tax_code_id, coalesce(l.project_id, d.project_id) as project_id
       from sales_doc_lines l join sales_docs d on d.id = l.doc_id where l.doc_id = $1 order by l.line_no`,
    [docId],
  );
  return rows.map((l: any) => ({
    description: l.description, quantity: Number(l.quantity), unitPrice: l.unitPrice, accountId: l.accountId,
    taxCodeId: l.taxCodeId, projectId: l.projectId ?? undefined,
  }));
}

/** Check references belong to this company and are usable on a sales document; compute and store the lines. */
async function writeLines(c: Ctx, pc: PostingContext, docId: string, lines: DocLineIn[]) {
  if (lines.length === 0) throw unprocessable('Add at least one line');
  await c.q('delete from sales_doc_lines where doc_id = $1', [docId]);
  let n = 1;
  for (const l of lines) {
    const tc = pc.taxCodes.find((t) => t.id === l.taxCodeId);
    if (!tc) throw unprocessable('Unknown tax code');
    if (!SALES_TREATMENTS.has(tc.treatment)) throw unprocessable(`Tax code ${tc.code} cannot be used on a sales document`);
    const acc = pc.accounts.find((a) => a.id === l.accountId);
    if (!acc || !acc.isPostable || acc.type !== 'Revenue') throw unprocessable('Each line needs a postable revenue account');
    const { net, vat } = lineAmounts(toEngine(l), tc);
    await c.q(
      `insert into sales_doc_lines (company_id, doc_id, line_no, description, quantity, unit_price, account_id, tax_code_id, project_id, net, vat)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [c.companyId, docId, n++, l.description, round4(l.quantity), l.unitPrice, l.accountId, l.taxCodeId, l.projectId ?? null, net, vat],
    );
  }
  const t = docTotals(lines.map(toEngine), pc);
  await c.q('update sales_docs set net=$2, vat=$3, gross=$4 where id=$1', [docId, t.net, t.vat, t.gross]);
  return t;
}

/** What is left to credit on a posted invoice (control 8: a credit note cannot exceed the original). */
async function creditable(c: Ctx, originalId: string, excludeId?: string) {
  const o = (await c.q(`select gross, status, kind, customer_id, doc_date from sales_docs where id = $1 for update`, [originalId]))[0]; // lock: two credit notes cannot both pass the cap
  if (!o || o.kind !== 'TAX_INVOICE' || o.status !== 'posted') throw unprocessable('A credit note must reference a posted tax invoice');
  const used = (
    await c.q(
      `select coalesce(sum(gross),0) as s from sales_docs where original_doc_id = $1 and kind = 'CREDIT_NOTE' and status = 'posted' and ($2::uuid is null or id <> $2)`,
      [originalId, excludeId ?? null],
    )
  )[0].s;
  // What is still creditable PER TAX CODE: a credit note may only reverse value (and therefore VAT) that the invoice really carried
  const carried = await c.q('select tax_code_id, sum(net) as n from sales_doc_lines where doc_id = $1 group by tax_code_id', [originalId]);
  const credited = await c.q(
    `select l.tax_code_id, sum(l.net) as n from sales_doc_lines l join sales_docs d on d.id = l.doc_id
      where d.original_doc_id = $1 and d.kind = 'CREDIT_NOTE' and d.status = 'posted' and ($2::uuid is null or d.id <> $2) group by l.tax_code_id`,
    [originalId, excludeId ?? null],
  );
  const byCode = new Map<string, number>(carried.map((x: any) => [x.taxCodeId, Number(x.n)]));
  for (const x of credited) byCode.set(x.taxCodeId, (byCode.get(x.taxCodeId) ?? 0) - Number(x.n));
  return { remaining: o.gross - used, customerId: o.customerId as string, docDate: o.docDate as string, byCode };
}

/** Every rule a credit note must satisfy against its invoice. `lines` are the engine lines of the credit note. */
function checkCredit(cr: Awaited<ReturnType<typeof creditable>>, cn: { customerId: string; docDate: string; notes?: string | null }, lines: DocLine[], pc: PostingContext) {
  if (cr.customerId !== cn.customerId) throw unprocessable('The credit note customer differs from the invoice customer');
  if (cn.docDate < cr.docDate) throw unprocessable('A credit note cannot be dated before the invoice it credits');
  if (!(cn.notes ?? '').trim()) throw unprocessable('A credit note needs a reason (for example "scope reduced" or "goods returned") — it is printed on the document');
  const totals = docTotals(lines, pc);
  if (totals.gross > cr.remaining) throw unprocessable('The credit note exceeds the amount still creditable on the original invoice');
  const perCode = new Map<string, { code: string; net: number; count: number }>();
  for (const l of lines) {
    const tc = pc.taxCodes.find((t) => t.id === l.taxCodeId)!;
    const cur = perCode.get(tc.id) ?? { code: tc.code, net: 0, count: 0 };
    cur.net += lineAmounts(l, tc).net; cur.count += 1; perCode.set(tc.id, cur);
  }
  for (const [id, v] of perCode) {
    const left = cr.byCode.get(id);
    if (left === undefined) throw unprocessable(`Tax code ${v.code} was not on the original invoice, so it cannot be credited`);
    if (v.net > left + v.count) throw unprocessable(`The credit note credits more ${v.code} value than is left on the invoice (${(left / 100).toFixed(2)} before VAT) — VAT can only be credited on value that carried VAT`);
  }
}

// A credit note's unused balance: its total less what was applied to invoices (credit_doc_id) and what was refunded (an allocation targeting the credit note itself)
const CREDIT_UNAPPLIED = `d.gross - coalesce((select sum(a.amount) from allocations a where a.credit_doc_id = d.id or a.sales_doc_id = d.id), 0)`;
const OUTSTANDING = `d.gross - coalesce((select sum(a.amount) from allocations a where a.sales_doc_id = d.id), 0)`;

export async function postSalesDoc(c: Ctx, pc: PostingContext, id: string) {
  const d = await loadDoc(c, id, true);
  if (d.kind === 'PROFORMA') throw unprocessable('A proforma cannot be posted. Convert it to a tax invoice first.');
  if (d.status !== 'draft') throw conflict(`This document is already ${d.status}`);
  const lines = await dbLines(c, id);
  const totals = docTotals(lines, pc);
  let originalNo: string | undefined;
  if (d.kind === 'CREDIT_NOTE') {
    if (!d.originalDocId) throw unprocessable('A credit note must reference the original invoice');
    const cr = await creditable(c, d.originalDocId, id);
    checkCredit(cr, { customerId: d.customerId, docDate: d.docDate, notes: d.notes }, lines, pc);
    originalNo = (await c.q('select doc_no from sales_docs where id = $1', [d.originalDocId]))[0].docNo;
  }
  const docNo = await nextSalesNo(c, d.kind === 'TAX_INVOICE' ? 'TAX_INVOICE' : 'CREDIT_NOTE', d.docDate, d.projectId);
  const draft = buildSalesVoucher(
    { kind: d.kind, date: d.docDate, customerId: d.customerId, reference: d.reference ?? undefined, lines, originalInvoiceNo: originalNo },
    pc,
  );
  draft.narration = `${d.kind === 'TAX_INVOICE' ? 'Tax invoice' : 'Credit note'} ${docNo}`;
  const entryId = await postVoucher(c, pc, draft, { voucherNo: docNo, sourceType: 'sales_doc', sourceId: id });
  await c.q(
    `update sales_docs set doc_no=$2, status='posted', entry_id=$3, posted_by=$4, net=$5, vat=$6, gross=$7 where id=$1`,
    [id, docNo, entryId, c.userId, totals.net, totals.vat, totals.gross],
  );
  if (d.convertedFromId) await c.q(`update sales_docs set status='converted' where id = $1 and kind = 'PROFORMA'`, [d.convertedFromId]);
  if (d.kind === 'CREDIT_NOTE') {
    // apply the credit against the original invoice's open balance; any excess stays as an unapplied credit
    const open = (await c.q(`select ${OUTSTANDING} as o from sales_docs d where d.id = $1`, [d.originalDocId]))[0].o;
    const apply = Math.min(totals.gross, Math.max(0, open));
    const od = (await c.q('select doc_date from sales_docs where id = $1', [d.originalDocId]))[0].docDate as string;
    if (apply > 0) await c.q(`insert into allocations (company_id, credit_doc_id, sales_doc_id, amount, effective_date) values ($1,$2,$3,$4,$5)`, [c.companyId, id, d.originalDocId, apply, d.docDate > od ? d.docDate : od]);
  }
  await audit(c, 'post', 'sales_doc', id, null, { docNo, gross: totals.gross, kind: d.kind });
  return { docNo, entryId, ...totals };
}

export function salesRoutes(r: Routes) {
  const Body = z.object({
    kind: z.enum(['PROFORMA', 'TAX_INVOICE', 'CREDIT_NOTE']),
    customerId: uuid,
    projectId: uuid.nullish(),
    docDate: isoDate,
    dueDate: isoDate.nullish(),
    supplyDate: isoDate.nullish(),
    reference: optText(100),
    notes: optText(2000),
    terms: optText(2000),
    originalDocId: uuid.nullish(),
    lines: z.array(docLine).min(1).max(200),
    idempotencyKey: idem,
    postNow: z.boolean().optional(),
  });

  async function resolveCustomer(c: Ctx, id: string) {
    const p = (await c.q('select kind, is_active, payment_terms_days from parties where id = $1', [id]))[0];
    if (!p || p.kind === 'supplier') throw unprocessable('Choose a customer');
    if (!p.isActive) throw unprocessable('That customer is inactive');
    return p;
  }

  r.get('/api/sales-docs', 'sales.read', async (c, req) => {
    const { kind, status, customerId, q: search, from, to, open } = req.query as Record<string, string | undefined>;
    return c.q(
      `select d.id, d.kind, d.doc_no, d.doc_date, d.due_date, d.status, d.customer_id, p.name as customer_name,
              d.project_id, d.reference, d.net, d.vat, d.gross, d.converted_from_id, d.converted_to_id, d.original_doc_id,
              case when d.kind = 'TAX_INVOICE' and d.status = 'posted' then ${OUTSTANDING}
                   when d.kind = 'CREDIT_NOTE' and d.status = 'posted' then ${CREDIT_UNAPPLIED}
                   else null end as outstanding
         from sales_docs d join parties p on p.id = d.customer_id
        where ($1::text is null or d.kind = $1) and ($2::text is null or d.status = $2)
          and ($3::uuid is null or d.customer_id = $3)
          and ($4::text is null or d.doc_no ilike '%' || $4 || '%' or p.name ilike '%' || $4 || '%' or d.reference ilike '%' || $4 || '%')
          and ($5::date is null or d.doc_date >= $5) and ($6::date is null or d.doc_date <= $6)
          and ($7::text is null or (d.kind = 'TAX_INVOICE' and d.status = 'posted' and ${OUTSTANDING} > 0))
        order by d.doc_date desc, d.created_at desc limit 500`,
      [kind ?? null, status ?? null, customerId ?? null, search || null, from ?? null, to ?? null, open ?? null],
    );
  });

  r.get('/api/sales-docs/:id', 'sales.read', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    const d = await loadDoc(c, id);
    const [lines, customer, project, company, applied, original] = await Promise.all([
      c.q(
        `select l.line_no, l.description, l.quantity, l.unit_price, l.account_id, a.code as account_code, l.tax_code_id,
                t.code as tax_code, t.rate_bp, l.project_id, l.net, l.vat
           from sales_doc_lines l join accounts a on a.id = l.account_id join tax_codes t on t.id = l.tax_code_id
          where l.doc_id = $1 order by l.line_no`, [id]),
      c.q('select id, code, name, trn, address, email, phone from parties where id = $1', [d.customerId]),
      d.projectId ? c.q('select id, code, name from projects where id = $1', [d.projectId]) : Promise.resolve([]),
      c.q('select name, legal_name, trn, address, phone, email, bank_details, invoice_footer from companies'),
      c.q(
        `select a.amount, s.doc_no as receipt_no, s.settle_date as date, s.kind as source, s.id as source_id from allocations a join settlements s on s.id = a.settlement_id where a.sales_doc_id = $1
         union all
         select a.amount, cn.doc_no, cn.doc_date, 'credit_note', cn.id from allocations a join sales_docs cn on cn.id = a.credit_doc_id where a.sales_doc_id = $1
         union all
         select a.amount, inv.doc_no, a.effective_date, 'applied_to', inv.id from allocations a join sales_docs inv on inv.id = a.sales_doc_id where a.credit_doc_id = $1
         order by 3`, [id]),
      d.originalDocId ? c.q('select id, doc_no from sales_docs where id = $1', [d.originalDocId]) : Promise.resolve([]),
    ]);
    // for an invoice only receipts and credits count as paid; for a credit note, what was applied or refunded is 'used'
    const paid = applied.filter((a: any) => a.source !== 'applied_to').reduce((t: number, a: any) => t + a.amount, 0);
    const used = applied.reduce((t: number, a: any) => t + a.amount, 0);
    return {
      ...d, lines, customer: customer[0], project: project[0] ?? null, company: company[0], applied, original: original[0] ?? null,
      outstanding: d.kind === 'TAX_INVOICE' && d.status === 'posted' ? d.gross - paid : null,
      creditUnapplied: d.kind === 'CREDIT_NOTE' && d.status === 'posted' ? d.gross - used : null,
    };
  });

  r.post('/api/sales-docs', 'sales.create', async (c, req) => {
    const b = parse(Body, req.body);
    if (b.postNow && !c.perms.has('sales.post')) throw unprocessable('You can save drafts but not post — ask an accountant to post');
    if (b.idempotencyKey) {
      const ex = (await c.q('select id, doc_no, status from sales_docs where idempotency_key = $1', [b.idempotencyKey]))[0];
      if (ex) return { id: ex.id, docNo: ex.docNo, status: ex.status, duplicate: true };
    }
    const cust = await resolveCustomer(c, b.customerId);
    const pc = await loadPostingContext(c);
    if (b.kind === 'CREDIT_NOTE') {
      if (!b.originalDocId) throw unprocessable('A credit note must reference the original invoice');
      const cr = await creditable(c, b.originalDocId);
      checkCredit(cr, { customerId: b.customerId, docDate: b.docDate, notes: b.notes }, b.lines.map(toEngine), pc);
    }
    const due = b.dueDate ?? new Date(new Date(b.docDate).getTime() + cust.paymentTermsDays * 86400_000).toISOString().slice(0, 10);
    const docNo = b.kind === 'PROFORMA' ? await nextSalesNo(c, 'PROFORMA', b.docDate, b.projectId) : null; // proforma has its own series; invoices are numbered when posted
    const id = (
      await c.q(
        `insert into sales_docs (company_id, kind, doc_no, doc_date, due_date, supply_date, customer_id, project_id, status, reference, notes, terms, original_doc_id, created_by, idempotency_key)
         values ($1,$2,$3,$4,$5,$6,$7,$8,'draft',$9,$10,$11,$12,$13,$14) returning id`,
        [c.companyId, b.kind, docNo, b.docDate, due, b.supplyDate ?? null, b.customerId, b.projectId ?? null, b.reference, b.notes, b.terms, b.originalDocId ?? null, c.userId, b.idempotencyKey ?? null],
      )
    )[0].id as string;
    await writeLines(c, pc, id, b.lines);
    await audit(c, 'create', 'sales_doc', id, null, { kind: b.kind, docNo });
    if (b.postNow) {
      const posted = await postSalesDoc(c, pc, id);
      return { id, status: 'posted', ...posted };
    }
    return { id, docNo, status: 'draft' };
  });

  r.put('/api/sales-docs/:id', 'sales.create', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    const b = parse(Body, req.body);
    const d = await loadDoc(c, id, true);
    if (!(d.status === 'draft' || (d.kind === 'PROFORMA' && d.status === 'sent'))) throw conflict(`A ${d.status} document cannot be edited`);
    if (d.kind !== b.kind) throw unprocessable('The document type cannot be changed');
    await resolveCustomer(c, b.customerId);
    const pc = await loadPostingContext(c);
    await c.q(
      `update sales_docs set doc_date=$2, due_date=$3, supply_date=$4, customer_id=$5, project_id=$6, reference=$7, notes=$8, terms=$9 where id=$1`,
      [id, b.docDate, b.dueDate ?? d.dueDate, b.supplyDate ?? null, b.customerId, b.projectId ?? null, b.reference, b.notes, b.terms],
    );
    await writeLines(c, pc, id, b.lines);
    await audit(c, 'update', 'sales_doc', id, { gross: d.gross }, { lines: b.lines.length });
    if (b.postNow) {
      if (!c.perms.has('sales.post')) throw unprocessable('You can save drafts but not post');
      return { id, status: 'posted', ...(await postSalesDoc(c, pc, id)) };
    }
    return { id, status: d.status };
  });

  r.del('/api/sales-docs/:id', 'sales.create', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    const d = await loadDoc(c, id, true);
    if (!(d.status === 'draft' || (d.kind === 'PROFORMA' && d.status === 'sent'))) throw conflict(`A ${d.status} document cannot be deleted — void it instead`);
    if (d.convertedFromId) await c.q(`update sales_docs set converted_to_id = null where id = $1`, [d.convertedFromId]);
    await c.q('delete from sales_docs where id = $1', [id]);
    await audit(c, 'delete', 'sales_doc', id, { kind: d.kind, docNo: d.docNo });
    return { ok: true };
  });

  r.post('/api/sales-docs/:id/send', 'sales.create', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    const d = await loadDoc(c, id, true);
    if (d.kind !== 'PROFORMA' || d.status !== 'draft') throw conflict('Only a draft proforma can be marked as sent');
    await c.q(`update sales_docs set status = 'sent' where id = $1`, [id]);
    await audit(c, 'send', 'sales_doc', id);
    return { ok: true };
  });

  r.post('/api/sales-docs/:id/post', 'sales.post', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    return postSalesDoc(c, await loadPostingContext(c), id);
  });

  /** Proforma -> new tax invoice (a separate document with its own number, linked back). The invoice is a draft until posted. */
  r.post('/api/sales-docs/:id/convert', 'sales.create', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    const date = req.body && (req.body as any).date ? parse(isoDate, (req.body as any).date) : today();
    const p = await loadDoc(c, id, true);
    if (p.kind !== 'PROFORMA') throw conflict('Only a proforma can be converted');
    if (!['draft', 'sent'].includes(p.status)) throw conflict(`This proforma is already ${p.status}`);
    if (p.convertedToId) throw conflict('This proforma already has an invoice in progress');
    try {
      convertProformaToInvoice({ kind: 'PROFORMA', date, customerId: p.customerId, lines: [] }, p.docNo ?? '', date);
    } catch (e) {
      if (e instanceof PostingError) throw unprocessable(e.message);
      throw e;
    }
    const cust = await resolveCustomer(c, p.customerId);
    const due = new Date(new Date(date).getTime() + cust.paymentTermsDays * 86400_000).toISOString().slice(0, 10);
    const inv = (
      await c.q(
        `insert into sales_docs (company_id, kind, doc_date, due_date, customer_id, project_id, status, reference, notes, terms, converted_from_id, created_by)
         values ($1,'TAX_INVOICE',$2,$3,$4,$5,'draft',$6,$7,$8,$9,$10) returning id`,
        [c.companyId, date, due, p.customerId, p.projectId, p.reference ?? p.docNo, p.notes, p.terms, id, c.userId],
      )
    )[0].id as string;
    await c.q(
      `insert into sales_doc_lines (company_id, doc_id, line_no, description, quantity, unit_price, account_id, tax_code_id, project_id, net, vat)
       select company_id, $2, line_no, description, quantity, unit_price, account_id, tax_code_id, project_id, net, vat from sales_doc_lines where doc_id = $1`,
      [id, inv],
    );
    await c.q('update sales_docs set net=$2, vat=$3, gross=$4 where id=$1', [inv, p.net, p.vat, p.gross]);
    await c.q('update sales_docs set converted_to_id = $2 where id = $1', [id, inv]);
    await audit(c, 'convert', 'sales_doc', id, null, { invoiceId: inv });
    return { id: inv, status: 'draft' };
  });

  const VoidIn = z.object({ reason: text(300).min(3), date: isoDate.optional() });
  r.post('/api/sales-docs/:id/void', 'sales.post', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    const { reason, date = today() } = parse(VoidIn, req.body);
    const d = await loadDoc(c, id, true);
    if (d.status !== 'posted') throw conflict('Only a posted document can be voided');
    if (date < d.docDate) throw unprocessable('The void date cannot be earlier than the document date');
    if (d.kind === 'TAX_INVOICE') {
      const applied = (await c.q('select coalesce(sum(amount),0) as s from allocations where sales_doc_id = $1', [id]))[0].s;
      if (applied > 0) throw conflict('Receipts or credit notes are applied to this invoice — reverse those first');
    }
    if (d.kind === 'CREDIT_NOTE') {
      const refunded = (await c.q('select coalesce(sum(amount),0) as s from allocations where sales_doc_id = $1', [id]))[0].s;
      if (refunded > 0) throw conflict('Part of this credit note was refunded to the customer — void that refund first');
    }
    const pc = await loadPostingContext(c);
    const v = await loadVoucher(c, d.entryId);
    if (!v) throw notFound('Journal entry missing');
    const rev = reverseVoucher(v, date, `Void of ${d.docNo}: ${reason}`);
    await postVoucher(c, pc, rev, { voucherNo: await nextNo(c, 'REV', date), reversesId: d.entryId, sourceType: 'sales_doc_void', sourceId: id });
    if (d.kind === 'CREDIT_NOTE') await c.q('delete from allocations where credit_doc_id = $1', [id]); // the invoices it was applied to become open again
    await c.q(`update sales_docs set status = 'void' where id = $1`, [id]);
    await audit(c, 'void', 'sales_doc', id, { docNo: d.docNo, gross: d.gross }, { reason });
    return { ok: true };
  });

  /** Unused balance of a posted credit note, read under a row lock. */
  async function lockedCredit(c: Ctx, id: string) {
    const cn = (await c.q(`select * from sales_docs where id = $1 for update`, [id]))[0];
    if (!cn) throw notFound('Credit note not found');
    if (cn.kind !== 'CREDIT_NOTE' || cn.status !== 'posted') throw conflict('Only a posted credit note has credit to use');
    const used = (await c.q('select coalesce(sum(amount),0) as s from allocations where credit_doc_id = $1 or sales_doc_id = $1', [id]))[0].s;
    return { cn, unapplied: cn.gross - used };
  }

  /**
   * Use a credit note's unused balance against OTHER open invoices of the same customer
   * (the usual case: the original invoice was already paid, so the credit is waiting).
   */
  const ApplyIn = z.object({ allocations: z.array(z.object({ docId: uuid, amount: z.number().int().positive() })).min(1).max(100) });
  r.post('/api/sales-docs/:id/apply-credit', 'sales.post', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    const { allocations } = parse(ApplyIn, req.body);
    const { cn, unapplied } = await lockedCredit(c, id);
    const total = allocations.reduce((t, a) => t + a.amount, 0);
    if (total > unapplied) throw unprocessable(`Only ${(unapplied / 100).toFixed(2)} of this credit is left to use`);
    if (new Set(allocations.map((a) => a.docId)).size !== allocations.length) throw unprocessable('Each invoice can appear only once');
    for (const a of [...allocations].sort((x, y) => x.docId.localeCompare(y.docId))) {
      const inv = (await c.q(`select id, doc_no, kind, status, gross, customer_id, doc_date from sales_docs where id = $1 for update`, [a.docId]))[0];
      if (!inv || inv.kind !== 'TAX_INVOICE' || inv.status !== 'posted') throw unprocessable('A credit can only be applied to a posted tax invoice');
      if (inv.customerId !== cn.customerId) throw unprocessable(`${inv.docNo} belongs to a different customer`);
      const done = (await c.q('select coalesce(sum(amount),0) as s from allocations where sales_doc_id = $1', [a.docId]))[0].s;
      if (a.amount > inv.gross - done) throw unprocessable(`${inv.docNo}: only ${((inv.gross - done) / 100).toFixed(2)} is still outstanding`);
      const effective = [cn.docDate, inv.docDate, today()].sort().at(-1) as string; // counts from the day it is applied
      await c.q(`insert into allocations (company_id, credit_doc_id, sales_doc_id, amount, effective_date) values ($1,$2,$3,$4,$5)`, [c.companyId, id, a.docId, a.amount, effective]);
    }
    await audit(c, 'apply_credit', 'sales_doc', id, null, { total, invoices: allocations.length });
    return { ok: true, applied: total, remaining: unapplied - total };
  });

  /** Pay the customer back (cash/bank) against a credit note's unused balance: Dr receivable, Cr bank. */
  const RefundIn = z.object({
    bankAccountId: uuid, amount: z.number().int().positive(), date: isoDate,
    method: z.enum(['bank_transfer', 'cheque', 'cash', 'card']).default('bank_transfer'), reference: optText(100), idempotencyKey: idem,
  });
  r.post('/api/sales-docs/:id/refund', 'settle.create', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    const b = parse(RefundIn, req.body);
    if (b.idempotencyKey) {
      const ex = (await c.q('select id, doc_no from settlements where idempotency_key = $1', [b.idempotencyKey]))[0];
      if (ex) return { id: ex.id, docNo: ex.docNo, duplicate: true };
    }
    const { cn, unapplied } = await lockedCredit(c, id);
    if (b.amount > unapplied) throw unprocessable(`Only ${(unapplied / 100).toFixed(2)} of this credit is left to refund`);
    if (b.date < cn.docDate) throw unprocessable('A refund cannot be dated before the credit note');
    await assertNotPettyFund(c, b.bankAccountId, 'Customer refunds');
    const bank = (await c.q('select is_bank from accounts where id = $1', [b.bankAccountId]))[0];
    if (!bank?.isBank) throw unprocessable('Choose the bank or cash account the refund was paid from');
    const pc = await loadPostingContext(c);
    const draft = buildCustomerRefundVoucher({ date: b.date, partyId: cn.customerId, bankAccountId: b.bankAccountId, amount: b.amount, reference: b.reference ?? undefined, narration: `Refund against ${cn.docNo}` }, pc);
    const docNo = await nextNo(c, 'RF', b.date);
    const sid = randomUUID();
    const entryId = await postVoucher(c, pc, draft, { voucherNo: docNo, sourceType: 'settlement', sourceId: sid });
    await c.q(
      `insert into settlements (id, company_id, kind, doc_no, settle_date, party_id, bank_account_id, amount, method, reference, status, entry_id, created_by, idempotency_key)
       values ($1,$2,'refund',$3,$4,$5,$6,$7,$8,$9,'posted',$10,$11,$12)`,
      [sid, c.companyId, docNo, b.date, cn.customerId, b.bankAccountId, b.amount, b.method, b.reference, entryId, c.userId, b.idempotencyKey ?? null],
    );
    // the refund consumes the credit note: an allocation whose target is the credit note itself
    await c.q(`insert into allocations (company_id, settlement_id, sales_doc_id, amount, effective_date) values ($1,$2,$3,$4,$5)`, [c.companyId, sid, id, b.amount, b.date > cn.docDate ? b.date : cn.docDate]);
    await audit(c, 'refund', 'sales_doc', id, null, { docNo, amount: b.amount });
    return { id: sid, docNo, remaining: unapplied - b.amount };
  });
}
