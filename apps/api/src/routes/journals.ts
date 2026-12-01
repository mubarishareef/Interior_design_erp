import { z } from 'zod';
import { reverseVoucher, type VoucherDraft } from '@interior-books/engine';
import { conflict, notFound, parse, unprocessable } from '../context';
import type { Routes } from '../http';
import { audit, loadPostingContext, loadVoucher, nextNo, postVoucher, today } from '../ledger';
import { CONTROL_ROLES } from '../control-roles';
import { assertNotPettyFund } from './petty';
import { fils, idem, isoDate, optText, text, uuid } from '../schemas';


export function journalRoutes(r: Routes) {
  const Line = z.object({
    accountId: uuid,
    debit: fils.default(0),
    credit: fils.default(0),
    narration: optText(300),
    projectId: uuid.nullish(),
    vehicleId: uuid.nullish(),
  });
  const Body = z.object({
    date: isoDate,
    narration: text(300).min(3),
    reference: optText(100),
    lines: z.array(Line).min(2).max(200),
    idempotencyKey: idem,
  });

  r.get('/api/journals', 'reports.read', async (c, req) => {
    const { from, to, q: search, type } = req.query as Record<string, string | undefined>;
    return c.q(
      `select e.id, e.voucher_no, e.type, e.entry_date, e.narration, e.reference, e.source_type, e.reverses_id, e.posted_at,
              (select sum(debit) from journal_lines where entry_id = e.id) as total,
              exists (select 1 from journal_entries x where x.reverses_id = e.id) as reversed
         from journal_entries e
        where ($1::date is null or e.entry_date >= $1) and ($2::date is null or e.entry_date <= $2)
          and ($3::text is null or e.voucher_no ilike '%' || $3 || '%' or e.narration ilike '%' || $3 || '%' or e.reference ilike '%' || $3 || '%')
          and ($4::text is null or e.type = $4)
          and ($5::boolean or e.type not in ('PAY','EOSB'))   -- payroll entries are for people with payroll access
        order by e.entry_date desc, e.posted_at desc limit 500`,
      [from ?? null, to ?? null, search || null, type ?? null, c.perms.has('payroll.access')],
    );
  });

  r.get('/api/journals/:id', 'reports.read', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    const e = (await c.q('select * from journal_entries where id = $1', [id]))[0];
    if (!e) throw notFound();
    if (['PAY', 'EOSB'].includes(e.type) && !c.perms.has('payroll.access')) throw notFound(); // same answer as a missing entry
    const lines = await c.q(
      `select l.id, l.account_id, a.code as account_code, a.name as account_name, l.debit, l.credit, l.role, l.narration,
              l.party_id, p.name as party_name, l.project_id, pr.code as project_code, l.vehicle_id, v.plate as vehicle_plate,
              l.tax_code_id, t.code as tax_code, l.tax_base
         from journal_lines l join accounts a on a.id = l.account_id
         left join parties p on p.id = l.party_id left join projects pr on pr.id = l.project_id
         left join vehicles v on v.id = l.vehicle_id left join tax_codes t on t.id = l.tax_code_id
        where l.entry_id = $1 order by l.debit desc, l.id`, [id]);
    const rev = (await c.q('select id, voucher_no from journal_entries where reverses_id = $1', [id]))[0] ?? null;
    return { ...e, lines, reversedBy: rev };
  });

  r.post('/api/journals', 'journal.post', async (c, req) => {
    const b = parse(Body, req.body);
    if (b.idempotencyKey) {
      const ex = (await c.q('select id, voucher_no from journal_entries where idempotency_key = $1', [b.idempotencyKey]))[0];
      if (ex) return { id: ex.id, voucherNo: ex.voucherNo, duplicate: true };
    }
    const pc = await loadPostingContext(c);
    const blocked = new Set(CONTROL_ROLES.map((role) => (pc.map as any)[role]));
    for (const l of b.lines) {
      if (blocked.has(l.accountId)) throw unprocessable('Receivable, payable and VAT accounts are posted from invoices, bills and receipts — not by manual journal');
      if ((l.debit > 0) === (l.credit > 0)) throw unprocessable('Each line needs either a debit or a credit amount');
      await assertNotPettyFund(c, l.accountId, 'Manual journals');
    }
    const draft: VoucherDraft = {
      type: 'JV', date: b.date, narration: b.narration, reference: b.reference ?? undefined,
      lines: b.lines.map((l) => ({
        accountId: l.accountId, debit: l.debit, credit: l.credit, role: 'other', narration: l.narration ?? undefined,
        projectId: l.projectId ?? undefined, vehicleId: l.vehicleId ?? undefined,
      })),
    };
    const voucherNo = await nextNo(c, 'JV', b.date);
    const id = await postVoucher(c, pc, draft, { voucherNo, sourceType: undefined, idempotencyKey: b.idempotencyKey });
    await audit(c, 'post', 'journal', id, null, { voucherNo, lines: b.lines.length });
    return { id, voucherNo };
  });

  r.post('/api/journals/:id/reverse', 'journal.post', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    const { reason, date = today() } = parse(z.object({ reason: text(300).min(3), date: isoDate.optional() }), req.body);
    // one reversal at a time per entry: a second simultaneous request waits here, then sees "Already reversed" (the database also refuses a second one)
    await c.q('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`${c.companyId}:reverse:${id}`]);
    const e = (await c.q('select id, source_type, reverses_id from journal_entries where id = $1', [id]))[0];
    if (!e) throw notFound();
    if (e.sourceType) throw conflict('This entry came from a document — void the document instead');
    if (e.reversesId) throw conflict('A reversal cannot itself be reversed — post a new entry');
    if ((await c.q('select 1 as x from journal_entries where reverses_id = $1', [id]))[0]) throw conflict('Already reversed');
    const v = await loadVoucher(c, id);
    if (!v) throw notFound();
    const pc = await loadPostingContext(c);
    const voucherNo = await nextNo(c, 'REV', date);
    const newId = await postVoucher(c, pc, reverseVoucher(v, date, `Reversal of ${v.voucherNo}: ${reason}`), { voucherNo, reversesId: id });
    await audit(c, 'reverse', 'journal', id, null, { reversal: voucherNo, reason });
    return { id: newId, voucherNo };
  });
}
