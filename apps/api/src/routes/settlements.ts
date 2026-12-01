import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { buildPaymentVoucher, buildReceiptVoucher, reverseVoucher } from '@interior-books/engine';
import { conflict, need, notFound, parse, unprocessable, type Ctx } from '../context';
import type { Routes } from '../http';
import { audit, loadPostingContext, loadVoucher, nextNo, postVoucher, today } from '../ledger';
import { assertNotPettyFund } from './petty';
import { fils, idem, isoDate, optText, text, uuid } from '../schemas';

type Kind = 'receipt' | 'payment';
const Alloc = z.object({ docId: uuid, amount: fils.refine((n) => n > 0, 'amount must be positive') });
type AllocIn = z.infer<typeof Alloc>;

/** Allocate part of a settlement to open documents. Locks each target row so two people can't over-allocate it. */
async function allocate(c: Ctx, kind: Kind, settlementId: string, partyId: string, allocs: AllocIn[], available: number, appliedOn?: string) {
  const sum = allocs.reduce((t, a) => t + a.amount, 0);
  if (sum > available) throw unprocessable('The allocations are more than the amount available on this ' + (kind === 'receipt' ? 'receipt' : 'payment'));
  if (new Set(allocs.map((a) => a.docId)).size !== allocs.length) throw unprocessable('Each document can appear only once');
  const settleDate = (await c.q('select settle_date from settlements where id = $1', [settlementId]))[0].settleDate as string;
  for (const a of [...allocs].sort((x, y) => x.docId.localeCompare(y.docId))) {
    const table = kind === 'receipt' ? 'sales_docs' : 'purchase_docs';
    const party = kind === 'receipt' ? 'customer_id' : 'supplier_id';
    const wantKind = kind === 'receipt' ? 'TAX_INVOICE' : 'BILL';
    const d = (await c.q(`select id, kind, status, gross, ${party} as party_id, doc_no, doc_date from ${table} where id = $1 for update`, [a.docId]))[0];
    if (!d || d.kind !== wantKind || d.status !== 'posted') throw unprocessable('You can only allocate to posted ' + (kind === 'receipt' ? 'tax invoices' : 'supplier bills'));
    if (d.partyId !== partyId) throw unprocessable(`${d.docNo} belongs to a different ${kind === 'receipt' ? 'customer' : 'supplier'}`);
    const col = kind === 'receipt' ? 'sales_doc_id' : 'purchase_doc_id';
    const done = (await c.q(`select coalesce(sum(amount),0) as s from allocations where ${col} = $1`, [a.docId]))[0].s;
    if (a.amount > d.gross - done) throw unprocessable(`${d.docNo}: only ${(d.gross - done) / 100} is still outstanding`);
    // counts in 'as at' reports from the later of the payment date and the document date
    // applied at once: counts from the later of payment/document date; applied LATER: counts from the day it was applied
    const effective = [settleDate, d.docDate, appliedOn ?? ''].sort().at(-1) as string;
    await c.q(`insert into allocations (company_id, settlement_id, ${col}, amount, effective_date) values ($1,$2,$3,$4,$5)`, [c.companyId, settlementId, a.docId, a.amount, effective]);
  }
}

export function settlementRoutes(r: Routes) {
  const Body = z.object({
    kind: z.enum(['receipt', 'payment']),
    partyId: uuid,
    bankAccountId: uuid,
    amount: fils.refine((n) => n > 0, 'amount must be positive'),
    date: isoDate,
    method: z.enum(['bank_transfer', 'cheque', 'cash', 'card']).default('bank_transfer'),
    reference: optText(100),
    allocations: z.array(Alloc).max(200).default([]),
    idempotencyKey: idem,
  });

  r.get('/api/settlements', 'any', async (c, req) => {
    const { kind, partyId, status } = req.query as Record<string, string | undefined>;
    // receipts are sales-side information, payments are purchase-side
    if (kind === 'payment') need(c, 'purchases.read');
    else if (kind === 'receipt' || kind === 'refund') need(c, 'sales.read');
    else { need(c, 'sales.read'); need(c, 'purchases.read'); }
    return c.q(
      `select s.id, s.kind, s.doc_no, s.settle_date, s.party_id, p.name as party_name, s.amount, s.method, s.reference, s.status,
              s.amount - coalesce((select sum(a.amount) from allocations a where a.settlement_id = s.id), 0) as unapplied
         from settlements s join parties p on p.id = s.party_id
        where ($1::text is null or s.kind = $1) and ($2::uuid is null or s.party_id = $2) and ($3::text is null or s.status = $3)
        order by s.settle_date desc, s.created_at desc limit 500`,
      [kind ?? null, partyId ?? null, status ?? null],
    );
  });

  r.get('/api/settlements/:id', 'any', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    const s = (await c.q('select * from settlements where id = $1', [id]))[0];
    if (!s) throw notFound();
    need(c, s.kind === 'payment' ? 'purchases.read' : 'sales.read');
    const [party, bank, allocs] = await Promise.all([
      c.q('select id, code, name from parties where id = $1', [s.partyId]),
      c.q('select id, code, name from accounts where id = $1', [s.bankAccountId]),
      c.q(
        `select a.amount, coalesce(sd.doc_no, pd.doc_no) as doc_no, coalesce(a.sales_doc_id, a.purchase_doc_id) as doc_id
           from allocations a left join sales_docs sd on sd.id = a.sales_doc_id left join purchase_docs pd on pd.id = a.purchase_doc_id
          where a.settlement_id = $1`, [id]),
    ]);
    return { ...s, party: party[0], bank: bank[0], allocations: allocs, unapplied: s.amount - allocs.reduce((t: number, a: any) => t + a.amount, 0) };
  });

  r.post('/api/settlements', 'settle.create', async (c, req) => {
    const b = parse(Body, req.body);
    if (b.kind === 'payment' && !c.perms.has('purchases.read')) throw unprocessable('Not allowed');
    if (b.idempotencyKey) {
      const ex = (await c.q('select id, doc_no from settlements where idempotency_key = $1', [b.idempotencyKey]))[0];
      if (ex) return { id: ex.id, docNo: ex.docNo, duplicate: true };
    }
    const p = (await c.q('select kind, is_active from parties where id = $1', [b.partyId]))[0];
    if (!p || !p.isActive) throw unprocessable('Choose an active ' + (b.kind === 'receipt' ? 'customer' : 'supplier'));
    if (b.kind === 'receipt' ? p.kind === 'supplier' : p.kind === 'customer') throw unprocessable(`That party is not a ${b.kind === 'receipt' ? 'customer' : 'supplier'}`);
    const bank = (await c.q('select is_bank from accounts where id = $1', [b.bankAccountId]))[0];
    if (!bank?.isBank) throw unprocessable('Choose a bank or cash account');
    await assertNotPettyFund(c, b.bankAccountId, b.kind === 'receipt' ? 'Customer receipts' : 'Supplier payments');
    const pc = await loadPostingContext(c);
    const input = { date: b.date, partyId: b.partyId, bankAccountId: b.bankAccountId, amount: b.amount, reference: b.reference ?? undefined };
    const draft = b.kind === 'receipt' ? buildReceiptVoucher(input, pc) : buildPaymentVoucher(input, pc);
    const docNo = await nextNo(c, b.kind === 'receipt' ? 'RV' : 'PV', b.date);
    const id = randomUUID(); // chosen first so the journal entry can point back at its settlement
    const entryId = await postVoucher(c, pc, draft, { voucherNo: docNo, sourceType: 'settlement', sourceId: id });
    await c.q(
      `insert into settlements (id, company_id, kind, doc_no, settle_date, party_id, bank_account_id, amount, method, reference, status, entry_id, created_by, idempotency_key)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'posted',$11,$12,$13)`,
      [id, c.companyId, b.kind, docNo, b.date, b.partyId, b.bankAccountId, b.amount, b.method, b.reference, entryId, c.userId, b.idempotencyKey ?? null],
    );
    await allocate(c, b.kind, id, b.partyId, b.allocations, b.amount);
    await audit(c, 'create', 'settlement', id, null, { docNo, kind: b.kind, amount: b.amount });
    return { id, docNo, unapplied: b.amount - b.allocations.reduce((t, a) => t + a.amount, 0) };
  });

  r.post('/api/settlements/:id/allocate', 'settle.create', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    const { allocations } = parse(z.object({ allocations: z.array(Alloc).min(1).max(200) }), req.body);
    const s = (await c.q('select * from settlements where id = $1 for update', [id]))[0];
    if (!s) throw notFound();
    if (s.status !== 'posted') throw conflict('A voided settlement cannot be allocated');
    const done = (await c.q('select coalesce(sum(amount),0) as s from allocations where settlement_id = $1', [id]))[0].s;
    await allocate(c, s.kind, id, s.partyId, allocations, s.amount - done, today());
    await audit(c, 'allocate', 'settlement', id, null, { allocations });
    return { ok: true };
  });

  const VoidIn = z.object({ reason: text(300).min(3), date: isoDate.optional() });
  r.post('/api/settlements/:id/void', 'settle.create', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    const { reason, date = today() } = parse(VoidIn, req.body);
    const s = (await c.q('select * from settlements where id = $1 for update', [id]))[0];
    if (!s) throw notFound();
    if (s.status !== 'posted') throw conflict('Already voided');
    if (date < s.settleDate) throw unprocessable('The void date cannot be earlier than the payment date');
    const pc = await loadPostingContext(c);
    const v = await loadVoucher(c, s.entryId);
    if (!v) throw notFound('Journal entry missing');
    await postVoucher(c, pc, reverseVoucher(v, date, `Void of ${s.docNo}: ${reason}`), { voucherNo: await nextNo(c, 'REV', date), reversesId: s.entryId, sourceType: 'settlement_void', sourceId: id });
    await c.q('delete from allocations where settlement_id = $1', [id]);
    await c.q(`update settlements set status = 'void' where id = $1`, [id]);
    await audit(c, 'void', 'settlement', id, { docNo: s.docNo, amount: s.amount }, { reason });
    return { ok: true };
  });
}
