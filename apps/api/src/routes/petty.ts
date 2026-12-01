import { z } from 'zod';
import { buildCashCountAdjustment, buildPettyCashTopup } from '@interior-books/engine';
import { conflict, notFound, parse, unprocessable, type Ctx } from '../context';
import type { Routes } from '../http';
import { CONTROL_ROLES } from '../control-roles';
import { audit, loadPostingContext, nextNo, postVoucher, today } from '../ledger';
import { fils, idem, isoDate, optText, text, uuid } from '../schemas';

/** The account of an active petty cash fund (or null). Locks the fund row so two spends cannot both take the last dirham. */
async function lockedFund(c: Ctx, accountId: string) {
  return (await c.q('select * from petty_cash_funds where company_id = $1 and account_id = $2 and is_active for update', [c.companyId, accountId]))[0] ?? null;
}

/** Book balance of one account (debits - credits), optionally up to and including a date. */
export async function accountBalance(c: Ctx, accountId: string, upTo?: string): Promise<number> {
  return Number((await c.q(
    `select coalesce(sum(l.debit - l.credit),0) as b from journal_lines l join journal_entries e on e.id = l.entry_id
      where l.account_id = $1 and ($2::date is null or e.entry_date <= $2)`, [accountId, upTo ?? null]))[0].b);
}

/**
 * Money that is not a petty cash spend must not move through a petty cash box: supplier payments, customer receipts, VAT, payroll
 * and manual journals all go through a bank or ordinary cash account. Only spends (expenses), top-ups and counts touch the box.
 */
export async function assertNotPettyFund(c: Ctx, accountId: string, what: string) {
  const f = (await c.q('select name from petty_cash_funds where company_id = $1 and account_id = $2 and is_active', [c.companyId, accountId]))[0];
  if (f) throw unprocessable(`"${f.name}" is a petty cash fund. ${what} cannot go through it: use a bank or cash account (petty cash only takes expenses, top-ups and cash counts)`);
}

/** Rules a spend from a petty cash fund must pass before it is posted. A no-op for any other account. */
export async function checkPettySpend(c: Ctx, paidFromAccountId: string | null, docId: string, gross: number) {
  if (!paidFromAccountId) return;
  const f = await lockedFund(c, paidFromAccountId);
  if (!f) return;
  if (f.perSpendLimit != null && gross > Number(f.perSpendLimit)) {
    throw unprocessable(`This spend is above the limit for "${f.name}" (${(Number(f.perSpendLimit) / 100).toFixed(2)}). Larger costs go through a supplier bill or a bank payment`);
  }
  const bal = await accountBalance(c, paidFromAccountId);
  if (gross > bal) {
    throw unprocessable(`"${f.name}" only holds ${(bal / 100).toFixed(2)} on the books; this spend is ${(gross / 100).toFixed(2)}. Top the fund up first`);
  }
  if (f.requireReceipt) {
    const n = Number((await c.q(`select count(*) as n from attachments where entity_type = 'purchase_doc' and entity_id = $1`, [docId]))[0].n);
    if (n === 0) throw unprocessable('Attach the receipt before posting a petty cash spend');
  }
}

export function pettyRoutes(r: Routes) {
  const FundBody = z.object({
    accountId: uuid,
    name: text(100).min(1),
    custodian: text(100).default(''),
    floatAmount: fils,
    perSpendLimit: fils.nullish().transform((v) => (v ? v : null)),
    requireReceipt: z.boolean().default(true),
  });

  async function fundRow(c: Ctx, id: string) {
    const f = (await c.q(
      `select f.*, a.code as account_code, a.name as account_name from petty_cash_funds f join accounts a on a.id = f.account_id where f.id = $1`, [id]))[0];
    if (!f) throw notFound('Petty cash fund not found');
    return f;
  }

  /** Everything the screens need about a fund's position, computed from the ledger (never stored). */
  async function position(c: Ctx, f: any) {
    const balance = await accountBalance(c, f.accountId);
    const lastTopup = (await c.q(
      `select e.entry_date, e.voucher_no, e.posted_at from journal_entries e join journal_lines l on l.entry_id = e.id
        where e.type = 'PCT' and l.account_id = $1 and l.debit > 0 and e.reverses_id is null
          and not exists (select 1 from journal_entries x where x.reverses_id = e.id)
        order by e.posted_at desc limit 1`, [f.accountId]))[0] ?? null;
    const spent = Number((await c.q(
      `select coalesce(sum(l.credit - l.debit),0) as s from journal_lines l join journal_entries e on e.id = l.entry_id
        where l.account_id = $1 and e.type not in ('PCT','PCC','OB') and ($2::timestamptz is null or e.posted_at > $2)`,
      [f.accountId, lastTopup?.postedAt ?? null]))[0].s);
    const lastCount = (await c.q(
      `select count_date, counted, book_balance, difference from petty_cash_counts where fund_id = $1 order by count_date desc, created_at desc limit 1`, [f.id]))[0] ?? null;
    const shortfall = Math.max(0, Number(f.floatAmount) - balance);
    const status = !f.isActive ? 'inactive' : Number(f.floatAmount) > 0 && balance <= Number(f.floatAmount) * 0.25 ? 'low' : 'ok';
    // this month: cash received (top-ups, hand-overs in, cash from the owner), cash handed on to other boxes, and real spending
    const t = today();
    const month = (await c.q(
      `select coalesce(sum(case when e.type = 'PCT' then l.debit else 0 end),0) as received,
              coalesce(sum(case when e.type = 'PCT' then l.credit else 0 end),0) as handed_on,
              coalesce(sum(case when e.type not in ('PCT','PCC','OB') then l.credit - l.debit else 0 end),0) as spent
         from journal_lines l join journal_entries e on e.id = l.entry_id where l.account_id = $1 and e.entry_date >= $2`, [f.accountId, `${t.slice(0, 7)}-01`]))[0];
    const daysSinceCount = lastCount ? Math.floor((new Date(t).getTime() - new Date(lastCount.countDate).getTime()) / 86_400_000) : null;
    return {
      id: f.id, accountId: f.accountId, accountCode: f.accountCode, accountName: f.accountName, name: f.name, custodian: f.custodian,
      floatAmount: Number(f.floatAmount), perSpendLimit: f.perSpendLimit == null ? null : Number(f.perSpendLimit), requireReceipt: f.requireReceipt, isActive: f.isActive,
      balance, spentSinceTopup: spent, lastTopup, lastCount, topupNeeded: shortfall, status,
      receivedThisMonth: Number(month.received), handedOnThisMonth: Number(month.handedOn), spentThisMonth: Number(month.spent),
      daysSinceCount, needsCount: f.isActive && balance > 0 && (daysSinceCount === null || daysSinceCount > 30), // cash is held but nobody has counted it for over a month
    };
  }

  /**
   * Accounts the owner's cash may come from: capital / drawings (equity), or a liability that really is a loan from an owner, director,
   * shareholder or partner. Never receivables, payables, VAT, payroll, accruals, retained earnings or a cash/bank account: booking a
   * person's cash to one of those would quietly break a tie-out that the reports rely on.
   */
  async function ownerAccounts(c: Ctx) {
    const pc = await loadPostingContext(c);
    const blocked = new Set<string>(CONTROL_ROLES.map((role) => (pc.map as any)[role]));
    (await c.q(`select account_id from account_mappings where role = 'retainedEarnings'`)).forEach((m: any) => blocked.add(m.accountId));
    return (await c.q(`select id, code, name, type from accounts where type in ('Liability','Equity') and is_postable and not is_bank order by code`))
      .filter((a: any) => !blocked.has(a.id) && !/retained|vat|wps|leave|accrued|retention|related/i.test(a.name) && (a.type === 'Equity' || /loan|owner|director|shareholder|partner/i.test(a.name)));
  }
  async function assertOwnerAccount(c: Ctx, accountId: string) {
    if (!(await ownerAccounts(c)).some((a: any) => a.id === accountId)) {
      throw unprocessable("Choose the owner's loan or capital account (a liability or equity account: not receivables, payables, VAT, or a cash account)");
    }
  }

  r.get('/api/petty-cash/owner-accounts', 'settle.create', async (c) => ownerAccounts(c));

  r.get('/api/petty-cash/funds', 'purchases.read', async (c) => {
    const funds = await c.q(
      `select f.*, a.code as account_code, a.name as account_name from petty_cash_funds f join accounts a on a.id = f.account_id order by f.is_active desc, a.code`);
    const out = [];
    for (const f of funds) out.push(await position(c, f));
    return out;
  });

  r.post('/api/petty-cash/funds', 'accounts.write', async (c, req) => {
    const b = parse(FundBody, req.body);
    const a = (await c.q('select code, is_bank from accounts where id = $1', [b.accountId]))[0];
    if (!a?.isBank) throw unprocessable('Choose a cash account for the fund (a bank/cash type account, e.g. 1030 Petty Cash)');
    const taken = (await c.q('select 1 as x from petty_cash_funds where account_id = $1', [b.accountId]))[0];
    if (taken) throw conflict('That cash account already has a petty cash fund');
    const id = (await c.q(
      `insert into petty_cash_funds (company_id, account_id, name, custodian, float_amount, per_spend_limit, require_receipt, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
      [c.companyId, b.accountId, b.name, b.custodian, b.floatAmount, b.perSpendLimit, b.requireReceipt, c.userId]))[0].id;
    await audit(c, 'create', 'petty_cash_fund', id, null, { account: a.code, float: b.floatAmount });
    return { id };
  });

  r.put('/api/petty-cash/funds/:id', 'accounts.write', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    const b = parse(FundBody.omit({ accountId: true }).extend({ isActive: z.boolean().default(true) }), req.body);
    const before = await fundRow(c, id);
    if (!b.isActive && Number((await accountBalance(c, before.accountId))) !== 0) {
      throw unprocessable('The box still holds money on the books: count it and return the cash to the bank before closing the fund');
    }
    await c.q(
      `update petty_cash_funds set name=$2, custodian=$3, float_amount=$4, per_spend_limit=$5, require_receipt=$6, is_active=$7 where id=$1`,
      [id, b.name, b.custodian, b.floatAmount, b.perSpendLimit, b.requireReceipt, b.isActive]);
    await audit(c, 'update', 'petty_cash_fund', id, { float: Number(before.floatAmount), limit: before.perSpendLimit, active: before.isActive }, { float: b.floatAmount, limit: b.perSpendLimit, active: b.isActive });
    return { ok: true };
  });

  const Range = z.object({ from: isoDate.optional(), to: isoDate.optional() });

  /** The fund's own ledger (cash book) with a running balance, plus the replenishment sheet: spends since the last top-up. */
  r.get('/api/petty-cash/funds/:id', 'purchases.read', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    const q = parse(Range, req.query);
    const f = await fundRow(c, id);
    const to = q.to ?? today();
    const from = q.from ?? `${to.slice(0, 4)}-01-01`;
    const opening = Number((await c.q(
      `select coalesce(sum(l.debit - l.credit),0) as b from journal_lines l join journal_entries e on e.id = l.entry_id where l.account_id = $1 and e.entry_date < $2`,
      [f.accountId, from]))[0].b);
    const rows = await c.q(
      `select e.id as entry_id, e.entry_date as date, e.voucher_no, e.type, e.narration, e.reference, e.reverses_id, l.debit as money_in, l.credit as money_out,
              d.id as doc_id, d.payee, d.doc_no,
              (select count(*) from attachments a where a.entity_type = 'purchase_doc' and a.entity_id = d.id) as receipts
         from journal_lines l join journal_entries e on e.id = l.entry_id
         left join purchase_docs d on e.source_type = 'purchase_doc' and d.id = e.source_id
        where l.account_id = $1 and e.entry_date between $2 and $3 order by e.entry_date, e.posted_at`,
      [f.accountId, from, to]);
    let run = opening;
    const ledger = rows.map((x: any) => { run += Number(x.moneyIn) - Number(x.moneyOut); return { ...x, moneyIn: Number(x.moneyIn), moneyOut: Number(x.moneyOut), receipts: Number(x.receipts), balance: run }; });
    const pos = await position(c, f);
    const sheet = await c.q(
      `select d.id as doc_id, d.doc_no, d.doc_date as date, d.payee, d.net, d.vat, d.gross, pr.code as project_code,
              (select count(*) from attachments a where a.entity_type = 'purchase_doc' and a.entity_id = d.id) as receipts
         from purchase_docs d join journal_entries e on e.id = d.entry_id left join projects pr on pr.id = d.project_id
        where d.kind = 'EXPENSE' and d.status = 'posted' and d.paid_from_account_id = $1
          and ($2::timestamptz is null or e.posted_at > $2)
        order by d.doc_date, d.doc_no`, [f.accountId, pos.lastTopup?.postedAt ?? null]);
    return {
      fund: pos, from, to, opening, ledger, closing: run,
      totals: { in: ledger.reduce((t: number, x: any) => t + x.moneyIn, 0), out: ledger.reduce((t: number, x: any) => t + x.moneyOut, 0) },
      replenishment: { items: sheet.map((s: any) => ({ ...s, receipts: Number(s.receipts) })), total: sheet.reduce((t: number, s: any) => t + Number(s.gross), 0) },
    };
  });

  // The cash comes from a bank/cash account (fromAccountId) OR was given by the owner (ownerAccountId = the owner's loan or capital account).
  const TopupBody = z.object({
    fromAccountId: uuid.optional(),
    ownerAccountId: uuid.optional(),
    amount: fils.positive().optional(), // omitted = top up to the float
    date: isoDate,
    reference: optText(100),
    idempotencyKey: idem,
  }).refine((b) => (b.fromAccountId ? 1 : 0) + (b.ownerAccountId ? 1 : 0) === 1, { message: 'Say where the cash comes from: a bank or cash account, or the owner (not both)' });
  r.post('/api/petty-cash/funds/:id/topup', 'settle.create', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    const b = parse(TopupBody, req.body);
    if (b.idempotencyKey) {
      const ex = (await c.q('select id, voucher_no from journal_entries where idempotency_key = $1', [b.idempotencyKey]))[0];
      if (ex) return { id: ex.id, voucherNo: ex.voucherNo, duplicate: true };
    }
    const f = await fundRow(c, id);
    if (!f.isActive) throw unprocessable('This fund is closed');
    await lockedFund(c, f.accountId);
    let sourceId: string;
    let fromRole: 'bank' | 'other' = 'bank';
    let narration = `Petty cash top-up — ${f.name}`;
    if (b.ownerAccountId) {
      await assertOwnerAccount(c, b.ownerAccountId);
      sourceId = b.ownerAccountId;
      fromRole = 'other';
      narration = `Petty cash received from the owner — ${f.name}`;
    } else {
      sourceId = b.fromAccountId!;
      const from = (await c.q('select is_bank from accounts where id = $1', [sourceId]))[0];
      if (!from?.isBank) throw unprocessable('Choose the bank or cash account the money comes from');
      if (sourceId === f.accountId) throw unprocessable('A fund cannot be topped up from itself');
    }
    const balance = await accountBalance(c, f.accountId);
    const float = Number(f.floatAmount);
    const amount = b.amount ?? float - balance;
    if (!(amount > 0)) throw unprocessable(b.amount == null ? 'The box is already at its float: nothing to top up' : 'Enter an amount above zero');
    if (float > 0 && balance + amount > float) {
      throw unprocessable(`That would take the box to ${((balance + amount) / 100).toFixed(2)}, above its float of ${(float / 100).toFixed(2)}. Top up by ${((float - balance) / 100).toFixed(2)} or less`);
    }
    const other = await lockedFund(c, sourceId);
    if (other && amount > (await accountBalance(c, sourceId))) throw unprocessable(`"${other.name}" does not hold that much`);
    const pc = await loadPostingContext(c);
    const draft = buildPettyCashTopup({ date: b.date, fundAccountId: f.accountId, fromAccountId: sourceId, amount, reference: b.reference ?? undefined, narration, fromRole });
    const voucherNo = await nextNo(c, 'PCT', b.date);
    const entryId = await postVoucher(c, pc, draft, { voucherNo, idempotencyKey: b.idempotencyKey });
    await audit(c, 'topup', 'petty_cash_fund', id, null, { voucherNo, amount, balanceBefore: balance, source: b.ownerAccountId ? 'owner' : 'account' });
    return { id: entryId, voucherNo, amount, balance: balance + amount };
  });

  /**
   * Hand cash from one box to another (the admin gives a person part of what the owner gave). Not an expense: cash only changes hands.
   * Handing it back is the same action the other way. Both boxes are locked in a fixed order, so two hand-overs at once cannot deadlock.
   */
  const HandoverBody = z.object({ toFundId: uuid, amount: fils.positive(), date: isoDate, note: text(200).default(''), reference: optText(100), idempotencyKey: idem });
  r.post('/api/petty-cash/funds/:id/handover', 'settle.create', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    const b = parse(HandoverBody, req.body);
    if (b.idempotencyKey) {
      const ex = (await c.q('select id, voucher_no from journal_entries where idempotency_key = $1', [b.idempotencyKey]))[0];
      if (ex) return { id: ex.id, voucherNo: ex.voucherNo, duplicate: true };
    }
    if (id === b.toFundId) throw unprocessable('Choose a different box to hand the cash to');
    const from0 = await fundRow(c, id);
    const to0 = await fundRow(c, b.toFundId);
    await c.q('select id from petty_cash_funds where id = any($1::uuid[]) order by id for update', [[id, b.toFundId]]);
    if (!from0.isActive || !to0.isActive) throw unprocessable('Both boxes must be open');
    const money = (n: number) => (n / 100).toFixed(2);
    const fromBal = await accountBalance(c, from0.accountId);
    if (b.amount > fromBal) throw unprocessable(`"${from0.name}" holds ${money(fromBal)} on the books, so it cannot hand over ${money(b.amount)}`);
    const toBal = await accountBalance(c, to0.accountId);
    const toFloat = Number(to0.floatAmount);
    if (toFloat > 0 && toBal + b.amount > toFloat) {
      throw unprocessable(`That would take "${to0.name}" to ${money(toBal + b.amount)}, above its float of ${money(toFloat)}. Hand over ${money(Math.max(0, toFloat - toBal))} or less, or raise its float`);
    }
    const pc = await loadPostingContext(c);
    const narration = `Cash handed over: ${from0.name} to ${to0.name}${b.note.trim() ? ` — ${b.note.trim()}` : ''}`;
    const draft = buildPettyCashTopup({ date: b.date, fundAccountId: to0.accountId, fromAccountId: from0.accountId, amount: b.amount, reference: b.reference ?? undefined, narration });
    const voucherNo = await nextNo(c, 'PCT', b.date);
    const entryId = await postVoucher(c, pc, draft, { voucherNo, idempotencyKey: b.idempotencyKey });
    await audit(c, 'handover', 'petty_cash_fund', id, null, { voucherNo, to: b.toFundId, amount: b.amount });
    return { id: entryId, voucherNo, amount: b.amount, fromBalance: fromBal - b.amount, toBalance: toBal + b.amount };
  });

  const CountBody = z.object({ countDate: isoDate, counted: fils, notes: text(500).default('') });
  r.post('/api/petty-cash/funds/:id/counts', 'settle.create', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    const b = parse(CountBody, req.body);
    if (b.countDate > today()) throw unprocessable('A count cannot be dated in the future');
    const f = await fundRow(c, id);
    if (!f.isActive) throw unprocessable('This fund is closed');
    await lockedFund(c, f.accountId);
    const book = await accountBalance(c, f.accountId, b.countDate);
    const diff = b.counted - book;
    if (diff !== 0 && b.notes.trim().length < 3) throw unprocessable('The count differs from the books: write a short explanation');
    const codes = await c.q(`select code, id from accounts where code in ('6900','4090')`);
    const shortage = codes.find((x: any) => x.code === '6900')?.id, overage = codes.find((x: any) => x.code === '4090')?.id;
    let entryId: string | null = null, voucherNo: string | null = null;
    if (diff !== 0) {
      if (!shortage || !overage) throw unprocessable('Accounts 6900 (Miscellaneous Expense) and 4090 (Other Income) are needed to book count differences');
      const pc = await loadPostingContext(c);
      const draft = buildCashCountAdjustment({
        date: b.countDate, fundAccountId: f.accountId, bookBalance: book, counted: b.counted, shortageAccountId: shortage, overageAccountId: overage,
        narration: `${diff < 0 ? 'Shortage' : 'Overage'} found counting ${f.name}: ${b.notes.trim()}`,
      });
      voucherNo = await nextNo(c, 'PCC', b.countDate);
      entryId = await postVoucher(c, pc, draft!, { voucherNo });
    }
    const cid = (await c.q(
      `insert into petty_cash_counts (company_id, fund_id, count_date, book_balance, counted, difference, entry_id, notes, counted_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
      [c.companyId, id, b.countDate, book, b.counted, diff, entryId, b.notes.trim(), c.userId]))[0].id;
    await audit(c, 'count', 'petty_cash_fund', id, null, { book, counted: b.counted, difference: diff });
    return { id: cid, book, counted: b.counted, difference: diff, voucherNo };
  });

  r.get('/api/petty-cash/funds/:id/counts', 'purchases.read', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    await fundRow(c, id);
    return c.q(
      `select k.id, k.count_date, k.book_balance, k.counted, k.difference, k.notes, e.voucher_no
         from petty_cash_counts k left join journal_entries e on e.id = k.entry_id
        where k.fund_id = $1 order by k.count_date desc, k.created_at desc limit 100`, [id]);
  });
}
