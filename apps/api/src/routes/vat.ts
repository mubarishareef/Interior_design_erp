import { z } from 'zod';
import { buildVatSettlementVoucher } from '@interior-books/engine';
import { conflict, unprocessable, parse, type Ctx } from '../context';
import type { Routes } from '../http';
import { audit, loadPostingContext, nextNo, postVoucher, today } from '../ledger';
import { assertNotPettyFund } from './petty';
import { isoDate, optText, uuid } from '../schemas';

/** Current balance of the four VAT accounts up to (and including) a date, each in its natural direction. */
async function vatBalances(c: Ctx, upTo: string) {
  const rows = await c.q(
    `select m.role, coalesce(sum(l.credit - l.debit),0) as credit_balance
       from account_mappings m
       left join journal_lines l on l.account_id = m.account_id and exists (select 1 from journal_entries e where e.id = l.entry_id and e.entry_date <= $1)
      where m.role in ('vatOutput','vatReverseOutput','vatInput','vatReverseInput') group by m.role`,
    [upTo],
  );
  const cb = (role: string) => Number(rows.find((r) => r.role === role)?.creditBalance ?? 0);
  const bal = { output: cb('vatOutput'), reverseOutput: cb('vatReverseOutput'), input: -cb('vatInput'), reverseInput: -cb('vatReverseInput') };
  return { ...bal, netPayable: bal.output + bal.reverseOutput - bal.input - bal.reverseInput };
}

export function vatRoutes(r: Routes) {
  r.get('/api/vat/balance', 'reports.read', async (c, req) => {
    const asOf = (req.query as any).asOf ? parse(isoDate, (req.query as any).asOf) : today();
    const history = await c.q(
      `select e.id, e.voucher_no, e.entry_date as date, e.reference, e.narration,
              (select coalesce(sum(l.credit - l.debit),0) from journal_lines l join accounts a on a.id = l.account_id where l.entry_id = e.id and a.is_bank) as paid,
              exists (select 1 from journal_entries x where x.reverses_id = e.id) as reversed
         from journal_entries e where e.type = 'VATS' and e.reverses_id is null order by e.entry_date desc limit 24`,
    );
    return { asOf, ...(await vatBalances(c, asOf)), history };
  });

  const Body = z.object({ date: isoDate, bankAccountId: uuid, reference: optText(100) });
  /**
   * Record the VAT payment (or refund). Clears the VAT output / input accounts up to the date into the bank, so the VAT balance
   * means "owed since the last settlement". Run it again by mistake and it finds nothing left to settle.
   */
  r.post('/api/vat/settle', 'journal.post', async (c, req) => {
    const b = parse(Body, req.body);
    // One settlement at a time per company, and never one dated BEFORE an existing settlement: the balances are read "up to the date",
    // so a backdated run would not see the earlier settlement and would clear the same VAT a second time.
    await c.q('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`${c.companyId}:vat-settle`]);
    const last = (await c.q(
      `select max(e.entry_date) as d from journal_entries e
        where e.type = 'VATS' and e.reverses_id is null and not exists (select 1 from journal_entries x where x.reverses_id = e.id)`,
    ))[0]?.d as string | null;
    if (last && b.date < last) throw conflict(`A VAT payment dated ${last} is already recorded. Record this one on or after that date, or reverse that payment first.`);
    await assertNotPettyFund(c, b.bankAccountId, 'VAT payments');
    const bank = (await c.q('select is_bank from accounts where id = $1', [b.bankAccountId]))[0];
    if (!bank?.isBank) throw unprocessable('Choose the bank account the VAT was paid from');
    const pc = await loadPostingContext(c);
    const bal = await vatBalances(c, b.date);
    const draft = buildVatSettlementVoucher(b.date, bal, b.bankAccountId, pc, b.reference ?? undefined);
    const voucherNo = await nextNo(c, 'VATS', b.date);
    const id = await postVoucher(c, pc, draft, { voucherNo });
    await audit(c, 'vat_settle', 'journal', id, null, { date: b.date, netPayable: bal.netPayable });
    return { id, voucherNo, netPayable: bal.netPayable };
  });
}
