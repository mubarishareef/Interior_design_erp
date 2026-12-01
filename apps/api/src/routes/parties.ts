import { z } from 'zod';
import { conflict, forbidden, need, notFound, parse, type Ctx } from '../context';
import type { Routes } from '../http';
import { audit } from '../ledger';
import { fils, isoDate, optText, text, trn, uuid } from '../schemas';

/** Simple per-company counter for friendly codes (C-0001, S-0001, P-0001). Uses the same row-locked sequence table. */
export async function nextCode(c: Ctx, key: string, prefix: string): Promise<string> {
  const n = (
    await c.q(
      `insert into number_sequences (company_id, doc_type, year, last_no) values ($1,$2,0,1)
       on conflict (company_id, doc_type, year) do update set last_no = number_sequences.last_no + 1 returning last_no`,
      [c.companyId, key],
    )
  )[0].lastNo;
  return `${prefix}-${String(n).padStart(4, '0')}`;
}

export function partyRoutes(r: Routes) {
  const PartyIn = z.object({
    kind: z.enum(['customer', 'supplier', 'both']),
    code: z.string().trim().max(20).optional(),
    name: text(200).min(1),
    trn: trn.nullish(),
    address: optText(500),
    email: z.string().email().max(200).nullish(),
    phone: optText(50),
    paymentTermsDays: z.number().int().min(0).max(365).default(30),
    isActive: z.boolean().default(true),
  });

  r.get('/api/parties', 'masters.read', async (c, req) => {
    const { kind, q: search, active } = req.query as { kind?: string; q?: string; active?: string };
    return c.q(
      `select id, kind, code, name, trn, address, email, phone, payment_terms_days, is_active
         from parties
        where ($1::text is null or kind = $1 or kind = 'both')
          and ($2::text is null or name ilike '%' || $2 || '%' or code ilike '%' || $2 || '%')
          and ($3::text is null or is_active = ($3 = 'true'))
        order by name limit 1000`,
      [kind === 'customer' || kind === 'supplier' ? kind : null, search || null, active ?? null],
    );
  });

  r.post('/api/parties', 'masters.write', async (c, req) => {
    const b = parse(PartyIn, req.body);
    const code = b.code || (await nextCode(c, b.kind === 'supplier' ? 'party-supplier' : 'party-customer', b.kind === 'supplier' ? 'S' : 'C'));
    const p = (
      await c.q(
        `insert into parties (company_id, kind, code, name, trn, address, email, phone, payment_terms_days, is_active)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id, code`,
        [c.companyId, b.kind, code, b.name, b.trn ?? null, b.address, b.email ?? null, b.phone, b.paymentTermsDays, b.isActive],
      )
    )[0];
    await audit(c, 'create', 'party', p.id, null, { code, name: b.name, trn: b.trn });
    return p;
  });

  r.put('/api/parties/:id', 'masters.write', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    const b = parse(PartyIn, req.body);
    const before = (await c.q('select code, name, trn, address, kind, is_active from parties where id = $1', [id]))[0];
    if (!before) throw notFound();
    // The buyer's name, TRN and address printed on tax invoices and credit notes are read live from this record. Once there are posted
    // documents, changing them rewrites what already-issued legal documents show, so it needs accountant rights, and the type
    // (customer or supplier) can no longer be switched at all (it would break statements, receipts and refunds).
    const identityChange = before.name !== b.name || (before.trn ?? null) !== (b.trn ?? null) || (before.address ?? '') !== (b.address ?? '') || before.kind !== b.kind;
    if (identityChange) {
      const posted = (await c.q(
        `select (exists (select 1 from sales_docs where customer_id = $1 and status in ('posted','void'))
              or exists (select 1 from purchase_docs where supplier_id = $1 and status in ('posted','void'))) as used`, [id]))[0].used;
      if (posted) {
        if (before.kind !== b.kind) throw conflict('The type of a customer or supplier cannot be changed once it has posted documents. Create a new record instead.');
        if (!c.perms.has('accounts.write')) throw forbidden('This record already has posted documents. Changing its name, TRN or address changes what those documents show, so it needs an accountant.');
      }
    }
    await c.q(
      `update parties set kind=$2, name=$3, trn=$4, address=$5, email=$6, phone=$7, payment_terms_days=$8, is_active=$9 where id=$1`,
      [id, b.kind, b.name, b.trn ?? null, b.address, b.email ?? null, b.phone, b.paymentTermsDays, b.isActive],
    );
    await audit(c, 'update', 'party', id, before, { name: b.name, trn: b.trn, address: b.address, kind: b.kind, isActive: b.isActive });
    return { ok: true };
  });

  /** Party statement: every posting against the receivable/payable control account, with a running balance. */
  r.get('/api/parties/:id/statement', 'any', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    const party = (await c.q('select id, code, name, trn, kind from parties where id = $1', [id]))[0];
    if (!party) throw notFound();
    // a customer's statement is sales information, a supplier's is purchase information
    if (party.kind === 'customer') need(c, 'sales.read');
    else if (party.kind === 'supplier') need(c, 'purchases.read');
    else if (!c.perms.has('sales.read') && !c.perms.has('purchases.read')) need(c, 'sales.read');
    const rows = await c.q(
      `select e.entry_date as date, e.voucher_no, e.type, e.narration, e.reference, l.debit, l.credit
         from journal_lines l join journal_entries e on e.id = l.entry_id
        where l.party_id = $1 and l.role = 'party'
        order by e.entry_date, e.posted_at, e.voucher_no`,
      [id],
    );
    // customers: receivable is debit-natured; suppliers: payable is credit-natured
    const sign = party.kind === 'supplier' ? -1 : 1;
    let bal = 0;
    return {
      party,
      rows: rows.map((x) => ({ ...x, balance: (bal += sign * (x.debit - x.credit)) })),
      balance: bal,
    };
  });

  // ---------- projects ----------
  const ProjectIn = z.object({
    code: z.string().trim().max(20).optional(),
    name: text(200).min(1),
    clientId: uuid.nullish(),
    contractValue: fils.default(0),
    status: z.enum(['active', 'completed', 'on_hold', 'cancelled']).default('active'),
    startDate: isoDate.nullish(),
    endDate: isoDate.nullish(),
  });

  r.get('/api/projects', 'masters.read', async (c) =>
    c.q(
      `select p.id, p.code, p.name, p.client_id, pa.name as client_name, p.contract_value, p.status, p.start_date, p.end_date
         from projects p left join parties pa on pa.id = p.client_id order by p.code`,
    ),
  );

  r.post('/api/projects', 'masters.write', async (c, req) => {
    const b = parse(ProjectIn, req.body);
    const code = b.code || (await nextCode(c, 'project', 'P'));
    const p = (
      await c.q(
        `insert into projects (company_id, code, name, client_id, contract_value, status, start_date, end_date)
         values ($1,$2,$3,$4,$5,$6,$7,$8) returning id, code`,
        [c.companyId, code, b.name, b.clientId ?? null, b.contractValue, b.status, b.startDate ?? null, b.endDate ?? null],
      )
    )[0];
    await audit(c, 'create', 'project', p.id, null, { code, name: b.name, contractValue: b.contractValue });
    return p;
  });

  r.put('/api/projects/:id', 'masters.write', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    const b = parse(ProjectIn, req.body);
    const before = (await c.q('select code, name, contract_value, status from projects where id = $1', [id]))[0];
    if (!before) throw notFound();
    await c.q(
      `update projects set name=$2, client_id=$3, contract_value=$4, status=$5, start_date=$6, end_date=$7 where id=$1`,
      [id, b.name, b.clientId ?? null, b.contractValue, b.status, b.startDate ?? null, b.endDate ?? null],
    );
    await audit(c, 'update', 'project', id, before, { name: b.name, contractValue: b.contractValue, status: b.status });
    return { ok: true };
  });

  r.del('/api/projects/:id', 'masters.write', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    const used = (await c.q('select (select count(*) from journal_lines where project_id = $1) + (select count(*) from sales_docs where project_id = $1) as n', [id]))[0].n;
    if (Number(used) > 0) throw conflict('This project has transactions — mark it completed or cancelled instead');
    await c.q('delete from projects where id = $1', [id]).catch(() => { throw conflict('This project is in use'); });
    await audit(c, 'delete', 'project', id);
    return { ok: true };
  });
}
