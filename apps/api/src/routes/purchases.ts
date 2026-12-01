import { z } from 'zod';
import {
  buildDebitNoteVoucher, buildExpenseVoucher, buildPurchaseVoucher, docTotals, lineAmounts, purchaseWarnings, reverseVoucher,
  type DocLine, type PostingContext,
} from '@interior-books/engine';
import { conflict, notFound, parse, unprocessable, type Ctx } from '../context';
import type { Routes } from '../http';
import { audit, loadPostingContext, loadVoucher, nextNo, postVoucher, today } from '../ledger';
import { checkPettySpend } from './petty';
import { docLine, idem, isoDate, optText, round4, text, trn, uuid, type DocLineIn } from '../schemas';

const toEngine = (l: DocLineIn): DocLine => ({
  description: l.description, quantity: round4(l.quantity), unitPrice: l.unitPrice, accountId: l.accountId,
  taxCodeId: l.taxCodeId, projectId: l.projectId ?? undefined, vehicleId: l.vehicleId ?? undefined,
});

async function loadDoc(c: Ctx, id: string, lock = false) {
  const d = (await c.q(`select * from purchase_docs where id = $1 ${lock ? 'for update' : ''}`, [id]))[0];
  if (!d) throw notFound('Document not found');
  return d;
}

async function dbLines(c: Ctx, docId: string): Promise<DocLine[]> {
  const rows = await c.q(
    `select l.description, l.quantity, l.unit_price, l.account_id, l.tax_code_id, coalesce(l.project_id, d.project_id) as project_id, l.vehicle_id
       from purchase_doc_lines l join purchase_docs d on d.id = l.doc_id where l.doc_id = $1 order by l.line_no`,
    [docId],
  );
  return rows.map((l: any) => ({
    description: l.description, quantity: Number(l.quantity), unitPrice: l.unitPrice, accountId: l.accountId,
    taxCodeId: l.taxCodeId, projectId: l.projectId ?? undefined, vehicleId: l.vehicleId ?? undefined,
  }));
}

async function writeLines(c: Ctx, pc: PostingContext, docId: string, lines: DocLineIn[]) {
  if (lines.length === 0) throw unprocessable('Add at least one line');
  await c.q('delete from purchase_doc_lines where doc_id = $1', [docId]);
  let n = 1;
  for (const l of lines) {
    const tc = pc.taxCodes.find((t) => t.id === l.taxCodeId);
    if (!tc) throw unprocessable('Unknown tax code');
    const acc = pc.accounts.find((a) => a.id === l.accountId);
    if (!acc || !acc.isPostable || !['Expense', 'Asset'].includes(acc.type)) throw unprocessable('Each line needs a postable expense (or asset) account');
    const { net, vat } = lineAmounts(toEngine(l), tc);
    await c.q(
      `insert into purchase_doc_lines (company_id, doc_id, line_no, description, quantity, unit_price, account_id, tax_code_id, project_id, vehicle_id, net, vat)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [c.companyId, docId, n++, l.description, round4(l.quantity), l.unitPrice, l.accountId, l.taxCodeId, l.projectId ?? null, l.vehicleId ?? null, net, vat],
    );
  }
  const t = docTotals(lines.map(toEngine), pc);
  await c.q('update purchase_docs set net=$2, vat=$3, gross=$4 where id=$1', [docId, t.net, t.vat, t.gross]);
  return t;
}

async function debitable(c: Ctx, originalId: string, excludeId?: string) {
  const o = (await c.q('select gross, status, kind, supplier_id from purchase_docs where id = $1 for update', [originalId]))[0]; // lock: caps cannot be raced
  if (!o || o.kind !== 'BILL' || o.status !== 'posted') throw unprocessable('A debit note must reference a posted supplier bill');
  const used = (
    await c.q(
      `select coalesce(sum(gross),0) as s from purchase_docs where original_doc_id = $1 and kind = 'DEBIT_NOTE' and status = 'posted' and ($2::uuid is null or id <> $2)`,
      [originalId, excludeId ?? null],
    )
  )[0].s;
  // What is still debitable PER TAX CODE: a debit note may only reverse value (and therefore input VAT) that the bill really carried.
  // Without this a debit note coded "zero-rated" for the full gross would cut the payable but leave the input VAT claimed.
  const carried = await c.q('select tax_code_id, sum(net) as n from purchase_doc_lines where doc_id = $1 group by tax_code_id', [originalId]);
  const debited = await c.q(
    `select l.tax_code_id, sum(l.net) as n from purchase_doc_lines l join purchase_docs d on d.id = l.doc_id
      where d.original_doc_id = $1 and d.kind = 'DEBIT_NOTE' and d.status = 'posted' and ($2::uuid is null or d.id <> $2) group by l.tax_code_id`,
    [originalId, excludeId ?? null],
  );
  const byCode = new Map<string, number>(carried.map((x: any) => [x.taxCodeId, Number(x.n)]));
  for (const x of debited) byCode.set(x.taxCodeId, (byCode.get(x.taxCodeId) ?? 0) - Number(x.n));
  return { remaining: o.gross - used, supplierId: o.supplierId as string, byCode };
}

/** A debit note's lines must stay inside what the bill carried, tax code by tax code (same rule as credit notes on the sales side). */
function checkDebitCodes(dr: Awaited<ReturnType<typeof debitable>>, lines: DocLine[], pc: PostingContext) {
  const perCode = new Map<string, { code: string; net: number; count: number }>();
  for (const l of lines) {
    const tc = pc.taxCodes.find((t) => t.id === l.taxCodeId)!;
    const cur = perCode.get(tc.id) ?? { code: tc.code, net: 0, count: 0 };
    cur.net += lineAmounts(l, tc).net; cur.count += 1; perCode.set(tc.id, cur);
  }
  for (const [id, v] of perCode) {
    const left = dr.byCode.get(id);
    if (left === undefined) throw unprocessable(`Tax code ${v.code} was not on the original bill, so it cannot be debited`);
    if (v.net > left + v.count) throw unprocessable(`The debit note debits more ${v.code} value than is left on the bill (${(left / 100).toFixed(2)} before VAT): input VAT can only be reversed on value that carried VAT`);
  }
}

const OUTSTANDING = `d.gross - coalesce((select sum(a.amount) from allocations a where a.purchase_doc_id = d.id), 0)`;

export async function postPurchaseDoc(c: Ctx, pc: PostingContext, id: string) {
  const d = await loadDoc(c, id, true);
  if (d.status !== 'draft') throw conflict(`This document is already ${d.status}`);
  const lines = await dbLines(c, id);
  const totals = docTotals(lines, pc);
  const supplierTrn = d.supplierTrn ?? undefined;
  const prefix = d.kind === 'BILL' ? 'PINV' : d.kind === 'DEBIT_NOTE' ? 'DN' : 'EXP';
  let draft;
  if (d.kind === 'BILL') {
    draft = buildPurchaseVoucher({ date: d.docDate, supplierId: d.supplierId, supplierTrn, supplierInvoiceNo: d.supplierInvoiceNo ?? '', lines }, pc);
  } else if (d.kind === 'DEBIT_NOTE') {
    if (!d.originalDocId) throw unprocessable('A debit note must reference the original bill');
    const dr = await debitable(c, d.originalDocId, id);
    if (dr.supplierId !== d.supplierId) throw unprocessable('The debit note supplier differs from the bill supplier');
    if (totals.gross > dr.remaining) throw unprocessable('The debit note exceeds the amount still available on the original bill');
    checkDebitCodes(dr, lines, pc);
    const orig = (await c.q('select doc_no from purchase_docs where id = $1', [d.originalDocId]))[0].docNo;
    draft = buildDebitNoteVoucher({ date: d.docDate, supplierId: d.supplierId, supplierTrn, supplierInvoiceNo: d.supplierInvoiceNo ?? d.reference ?? '', lines, originalBillNo: orig }, pc);
  } else {
    await checkPettySpend(c, d.paidFromAccountId, id, totals.gross); // petty cash rules: limit, enough money in the box, receipt attached
    draft = buildExpenseVoucher({ date: d.docDate, paidFromAccountId: d.paidFromAccountId, payeeId: d.supplierId ?? undefined, supplierTrn, reference: d.reference ?? undefined, lines }, pc);
  }
  const docNo = await nextNo(c, prefix, d.docDate);
  draft.narration = `${d.kind === 'BILL' ? 'Supplier bill' : d.kind === 'DEBIT_NOTE' ? 'Debit note' : 'Expense'} ${docNo}${d.payee ? ' — ' + d.payee : ''}`;
  const entryId = await postVoucher(c, pc, draft, { voucherNo: docNo, sourceType: 'purchase_doc', sourceId: id });
  await c.q(`update purchase_docs set doc_no=$2, status='posted', entry_id=$3, posted_by=$4, net=$5, vat=$6, gross=$7 where id=$1`,
    [id, docNo, entryId, c.userId, totals.net, totals.vat, totals.gross]);
  if (d.kind === 'DEBIT_NOTE') {
    const open = (await c.q(`select ${OUTSTANDING} as o from purchase_docs d where d.id = $1`, [d.originalDocId]))[0].o;
    const apply = Math.min(totals.gross, Math.max(0, open));
    const od = (await c.q('select doc_date from purchase_docs where id = $1', [d.originalDocId]))[0].docDate as string;
    if (apply > 0) await c.q(`insert into allocations (company_id, debit_doc_id, purchase_doc_id, amount, effective_date) values ($1,$2,$3,$4,$5)`, [c.companyId, id, d.originalDocId, apply, d.docDate > od ? d.docDate : od]);
  }
  await audit(c, 'post', 'purchase_doc', id, null, { docNo, gross: totals.gross, kind: d.kind });
  return { docNo, entryId, ...totals };
}

export function purchaseRoutes(r: Routes) {
  const Body = z.object({
    kind: z.enum(['BILL', 'DEBIT_NOTE', 'EXPENSE']),
    supplierId: uuid.nullish(),
    supplierInvoiceNo: optText(60),
    supplierTrn: trn.nullish(),
    payee: optText(200),
    paidFromAccountId: uuid.nullish(),
    docDate: isoDate,
    dueDate: isoDate.nullish(),
    projectId: uuid.nullish(),
    reference: optText(100),
    notes: optText(2000),
    originalDocId: uuid.nullish(),
    lines: z.array(docLine).min(1).max(200),
    idempotencyKey: idem,
    postNow: z.boolean().optional(),
  });

  async function checkHeader(c: Ctx, b: z.infer<typeof Body>, excludeId?: string) {
    let supplierTrn: string | null = b.supplierTrn ?? null;
    if (b.kind !== 'EXPENSE' || b.supplierId) {
      if (!b.supplierId) throw unprocessable('Choose a supplier');
      const p = (await c.q('select kind, is_active, trn from parties where id = $1', [b.supplierId]))[0];
      if (!p || p.kind === 'customer') throw unprocessable('Choose a supplier');
      if (!p.isActive) throw unprocessable('That supplier is inactive');
      supplierTrn ??= p.trn ?? null;
    }
    if (b.kind !== 'EXPENSE' && !b.supplierInvoiceNo) throw unprocessable("Enter the supplier's invoice number");
    if (b.kind === 'EXPENSE') {
      if (!b.paidFromAccountId) throw unprocessable('Choose the bank / cash account the money came from');
      const a = (await c.q('select is_bank from accounts where id = $1', [b.paidFromAccountId]))[0];
      if (!a?.isBank) throw unprocessable('The paid-from account must be a bank or cash account');
    }
    if (b.kind === 'BILL') {
      const dup = (await c.q(
        `select doc_no from purchase_docs where kind='BILL' and status <> 'void' and supplier_id = $1 and lower(btrim(supplier_invoice_no)) = lower(btrim($2)) and ($3::uuid is null or id <> $3)`,
        [b.supplierId, b.supplierInvoiceNo, excludeId ?? null],
      ))[0];
      if (dup) throw conflict(`Supplier invoice ${b.supplierInvoiceNo} is already recorded${dup.docNo ? ' as ' + dup.docNo : ' (as a draft)'}`);
    }
    return supplierTrn;
  }

  r.get('/api/purchase-docs', 'purchases.read', async (c, req) => {
    const { kind, status, supplierId, q: search, from, to, open } = req.query as Record<string, string | undefined>;
    return c.q(
      `select d.id, d.kind, d.doc_no, d.doc_date, d.due_date, d.status, d.supplier_id, p.name as supplier_name, d.payee,
              d.supplier_invoice_no, d.reference, d.net, d.vat, d.gross, d.original_doc_id,
              case when d.kind = 'BILL' and d.status = 'posted' then ${OUTSTANDING} else null end as outstanding
         from purchase_docs d left join parties p on p.id = d.supplier_id
        where ($1::text is null or d.kind = $1) and ($2::text is null or d.status = $2)
          and ($3::uuid is null or d.supplier_id = $3)
          and ($4::text is null or d.doc_no ilike '%' || $4 || '%' or p.name ilike '%' || $4 || '%' or d.supplier_invoice_no ilike '%' || $4 || '%' or d.payee ilike '%' || $4 || '%')
          and ($5::date is null or d.doc_date >= $5) and ($6::date is null or d.doc_date <= $6)
          and ($7::text is null or (d.kind = 'BILL' and d.status = 'posted' and ${OUTSTANDING} > 0))
        order by d.doc_date desc, d.created_at desc limit 500`,
      [kind ?? null, status ?? null, supplierId ?? null, search || null, from ?? null, to ?? null, open ?? null],
    );
  });

  r.get('/api/purchase-docs/:id', 'purchases.read', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    const d = await loadDoc(c, id);
    const [lines, supplier, atts, applied] = await Promise.all([
      c.q(
        `select l.line_no, l.description, l.quantity, l.unit_price, l.account_id, a.code as account_code, a.name as account_name,
                l.tax_code_id, t.code as tax_code, l.project_id, l.vehicle_id, l.net, l.vat
           from purchase_doc_lines l join accounts a on a.id = l.account_id join tax_codes t on t.id = l.tax_code_id
          where l.doc_id = $1 order by l.line_no`, [id]),
      d.supplierId ? c.q('select id, code, name, trn from parties where id = $1', [d.supplierId]) : Promise.resolve([]),
      c.q(`select id, filename, content_type, size_bytes, created_at from attachments where entity_type = 'purchase_doc' and entity_id = $1 order by created_at`, [id]),
      c.q(`select a.amount, s.doc_no, s.settle_date as date from allocations a join settlements s on s.id = a.settlement_id where a.purchase_doc_id = $1 order by s.settle_date`, [id]),
    ]);
    const pc = await loadPostingContext(c);
    const warnings = purchaseWarnings(
      { date: d.docDate, supplierId: d.supplierId ?? '', supplierTrn: d.supplierTrn ?? undefined, supplierInvoiceNo: d.supplierInvoiceNo ?? '', lines: await dbLines(c, id) },
      pc,
    );
    const paid = applied.reduce((t: number, a: any) => t + a.amount, 0);
    return { ...d, lines, supplier: supplier[0] ?? null, attachments: atts, applied, warnings, outstanding: d.kind === 'BILL' && d.status === 'posted' ? d.gross - paid : null };
  });

  /** Shared by the purchases screen and by vehicle costs (an expense with a vehicle on its line). */
  const createPurchase = async (c: Ctx, b: z.infer<typeof Body>) => {
    if (b.postNow && !c.perms.has('purchases.post')) throw unprocessable('You can save drafts but not post — ask an accountant to post');
    if (b.idempotencyKey) {
      const ex = (await c.q('select id, doc_no, status from purchase_docs where idempotency_key = $1', [b.idempotencyKey]))[0];
      if (ex) return { id: ex.id, docNo: ex.docNo, status: ex.status, duplicate: true };
    }
    const pc = await loadPostingContext(c);
    const supplierTrn = await checkHeader(c, b);
    if (b.kind === 'DEBIT_NOTE') {
      if (!b.originalDocId) throw unprocessable('A debit note must reference the original bill');
      const dr = await debitable(c, b.originalDocId);
      if (dr.supplierId !== b.supplierId) throw unprocessable('The debit note supplier differs from the bill supplier');
      if (docTotals(b.lines.map(toEngine), pc).gross > dr.remaining) throw unprocessable('The debit note exceeds the amount still available on the original bill');
      checkDebitCodes(dr, b.lines.map(toEngine), pc);
    }
    const id = (
      await c.q(
        `insert into purchase_docs (company_id, kind, doc_date, due_date, supplier_id, supplier_invoice_no, supplier_trn, payee, paid_from_account_id, project_id, status, reference, notes, original_doc_id, created_by, idempotency_key)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'draft',$11,$12,$13,$14,$15) returning id`,
        [c.companyId, b.kind, b.docDate, b.dueDate ?? b.docDate, b.supplierId ?? null, b.supplierInvoiceNo, supplierTrn, b.payee, b.paidFromAccountId ?? null, b.projectId ?? null, b.reference, b.notes, b.originalDocId ?? null, c.userId, b.idempotencyKey ?? null],
      )
    )[0].id as string;
    await writeLines(c, pc, id, b.lines);
    await audit(c, 'create', 'purchase_doc', id, null, { kind: b.kind, supplierInvoiceNo: b.supplierInvoiceNo });
    const warnings = purchaseWarnings({ date: b.docDate, supplierId: b.supplierId ?? '', supplierTrn: supplierTrn ?? undefined, supplierInvoiceNo: b.supplierInvoiceNo ?? '', lines: b.lines.map(toEngine) }, pc);
    if (b.postNow) return { id, status: 'posted', warnings, ...(await postPurchaseDoc(c, pc, id)) };
    return { id, status: 'draft', warnings };
  };
  r.post('/api/purchase-docs', 'purchases.create', async (c, req) => createPurchase(c, parse(Body, req.body)));

  r.put('/api/purchase-docs/:id', 'purchases.create', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    const b = parse(Body, req.body);
    const d = await loadDoc(c, id, true);
    if (d.status !== 'draft') throw conflict(`A ${d.status} document cannot be edited`);
    if (d.kind !== b.kind) throw unprocessable('The document type cannot be changed');
    const pc = await loadPostingContext(c);
    const supplierTrn = await checkHeader(c, b, id); // the duplicate-bill check ignores this very document
    await c.q(
      `update purchase_docs set doc_date=$2, due_date=$3, supplier_id=$4, supplier_invoice_no=$5, supplier_trn=$6, payee=$7, paid_from_account_id=$8, project_id=$9, reference=$10, notes=$11 where id=$1`,
      [id, b.docDate, b.dueDate ?? b.docDate, b.supplierId ?? null, b.supplierInvoiceNo, supplierTrn, b.payee, b.paidFromAccountId ?? null, b.projectId ?? null, b.reference, b.notes],
    );
    await writeLines(c, pc, id, b.lines);
    await audit(c, 'update', 'purchase_doc', id, { gross: d.gross }, { lines: b.lines.length });
    if (b.postNow) {
      if (!c.perms.has('purchases.post')) throw unprocessable('You can save drafts but not post');
      return { id, status: 'posted', ...(await postPurchaseDoc(c, pc, id)) };
    }
    return { id, status: 'draft' };
  });

  r.del('/api/purchase-docs/:id', 'purchases.create', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    const d = await loadDoc(c, id, true);
    if (d.status !== 'draft') throw conflict(`A ${d.status} document cannot be deleted — void it instead`);
    await c.q('delete from purchase_docs where id = $1', [id]);
    await audit(c, 'delete', 'purchase_doc', id, { kind: d.kind });
    return { ok: true };
  });

  r.post('/api/purchase-docs/:id/post', 'purchases.post', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    return postPurchaseDoc(c, await loadPostingContext(c), id);
  });

  const VoidIn = z.object({ reason: text(300).min(3), date: isoDate.optional() });
  r.post('/api/purchase-docs/:id/void', 'purchases.post', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    const { reason, date = today() } = parse(VoidIn, req.body);
    const d = await loadDoc(c, id, true);
    if (d.status !== 'posted') throw conflict('Only a posted document can be voided');
    if (date < d.docDate) throw unprocessable('The void date cannot be earlier than the document date');
    if (d.kind === 'BILL') {
      const applied = (await c.q('select coalesce(sum(amount),0) as s from allocations where purchase_doc_id = $1', [id]))[0].s;
      if (applied > 0) throw conflict('Payments or debit notes are applied to this bill — reverse those first');
    }
    const pc = await loadPostingContext(c);
    const v = await loadVoucher(c, d.entryId);
    if (!v) throw notFound('Journal entry missing');
    await postVoucher(c, pc, reverseVoucher(v, date, `Void of ${d.docNo}: ${reason}`), { voucherNo: await nextNo(c, 'REV', date), reversesId: d.entryId, sourceType: 'purchase_doc_void', sourceId: id });
    if (d.kind === 'DEBIT_NOTE') await c.q('delete from allocations where debit_doc_id = $1', [id]);
    await c.q(`update purchase_docs set status = 'void' where id = $1`, [id]);
    await audit(c, 'void', 'purchase_doc', id, { docNo: d.docNo, gross: d.gross }, { reason });
    return { ok: true };
  });

  return { createPurchase, PurchaseBody: Body };
}
