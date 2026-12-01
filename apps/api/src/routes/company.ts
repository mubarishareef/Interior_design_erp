import { z } from 'zod';
import type { Db } from '@interior-books/db';
import { asAdmin, bad, conflict, forbidden, inCompany, notFound, parse } from '../context';
import type { Routes } from '../http';
import { audit } from '../ledger';
import { addYearPeriods } from '../setup';
import { isoDate, optText, text, trn, uuid } from '../schemas';

const ROLE_KEYS = ['receivable', 'payable', 'vatOutput', 'vatInput', 'vatReverseOutput', 'vatReverseInput', 'customerAdvances',
  'disbursementClearing', 'salariesExpense', 'salariesPayable', 'eosbExpense', 'eosbProvision', 'employeeAdvances',
  'vehicleDepExpense', 'vehicleAccDep', 'retainedEarnings', 'veh_fuel', 'veh_salik', 'veh_fines', 'veh_maintenance',
  'veh_insurance', 'veh_registration', 'veh_other'] as const;

export function companyRoutes(r: Routes, db: Db) {
  // ---------- company profile ----------
  r.get('/api/company', 'any', async (c) =>
    (await c.q(`select id, name, legal_name, trn, address, phone, email, bank_details, invoice_footer, invoice_style, payment_mode, base_currency, dual_control, require_2fa from companies`))[0],
  );

  const CompanyIn = z.object({
    name: text(200).min(1), legalName: optText(200), trn: trn.nullish(), address: optText(500), phone: optText(50),
    email: z.string().email().max(200).nullish(), bankDetails: optText(1000), invoiceFooter: optText(1000), dualControl: z.boolean().optional(),
    invoiceStyle: z.enum(['detailed', 'simple']).optional(), paymentMode: optText(300),
  });
  r.put('/api/company', 'company.edit', async (c, req) => {
    const b = parse(CompanyIn, req.body);
    const before = (await c.q('select name, trn, dual_control from companies'))[0];
    await c.q(
      `update companies set name=$1, legal_name=$2, trn=$3, address=$4, phone=$5, email=$6, bank_details=$7, invoice_footer=$8, dual_control=coalesce($9, dual_control), invoice_style=coalesce($10, invoice_style), payment_mode=$11`,
      [b.name, b.legalName, b.trn ?? null, b.address, b.phone, b.email ?? null, b.bankDetails, b.invoiceFooter, b.dualControl ?? null, b.invoiceStyle ?? null, b.paymentMode],
    );
    await audit(c, 'update', 'company', c.companyId, before, { name: b.name, trn: b.trn, dualControl: b.dualControl });
    return { ok: true };
  });

  // "Everyone who works here must use two-step sign-in". Its own route because it reads the sign-in tables, which the company
  // transaction (running as the restricted app role) cannot see. Everyone else is sent to set it up at their next request, so
  // the person switching it on must already be using it themselves.
  r.rawPut('/api/company/require-2fa', 'company.edit', async (a, req) => {
    const { require2fa } = parse(z.object({ require2fa: z.boolean() }), req.body);
    const changed = await asAdmin(db, async (q) => {
      const cur = (await q('select require_2fa from companies where id = $1', [a.companyId]))[0];
      if (!cur || cur.require2fa === require2fa) return false;
      if (require2fa) {
        const mine = (await q('select totp_enabled from users where id = $1', [a.userId]))[0];
        if (!mine?.totpEnabled) throw conflict('Turn on two-step sign-in for your own account first (My account), then require it for everyone.');
      }
      await q('update companies set require_2fa = $2 where id = $1', [a.companyId, require2fa]);
      return true;
    });
    if (changed) await inCompany(db, a, (c) => audit(c, 'update', 'company', c.companyId, null, { require2fa }));
    return { ok: true };
  });

  // ---------- chart of accounts ----------
  r.get('/api/accounts', 'masters.read', async (c) =>
    c.q('select id, code, name, type, is_postable, is_bank from accounts order by code'),
  );
  const AccIn = z.object({
    code: z.string().trim().regex(/^[0-9A-Za-z.\-]{2,12}$/, 'code: 2-12 letters/digits'),
    name: text(200).min(1),
    type: z.enum(['Asset', 'Liability', 'Equity', 'Revenue', 'Expense']),
    isPostable: z.boolean().default(true),
    isBank: z.boolean().default(false),
  });
  r.post('/api/accounts', 'accounts.write', async (c, req) => {
    const b = parse(AccIn, req.body);
    const a = (await c.q(`insert into accounts (company_id, code, name, type, is_postable, is_bank) values ($1,$2,$3,$4,$5,$6) returning id`,
      [c.companyId, b.code, b.name, b.type, b.isPostable, b.isBank]))[0];
    await audit(c, 'create', 'account', a.id, null, b);
    return a;
  });
  r.put('/api/accounts/:id', 'accounts.write', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    const b = parse(AccIn.partial(), req.body);
    const before = (await c.q('select code, name, type, is_postable, is_bank from accounts where id = $1', [id]))[0];
    if (!before) throw notFound();
    // code/type are guarded by a DB trigger once the account has postings
    await c.q(
      `update accounts set code=$2, name=$3, type=$4, is_postable=$5, is_bank=$6 where id=$1`,
      [id, b.code ?? before.code, b.name ?? before.name, b.type ?? before.type, b.isPostable ?? before.isPostable, b.isBank ?? before.isBank],
    );
    await audit(c, 'update', 'account', id, before, b);
    return { ok: true };
  });

  // ---------- tax codes ----------
  r.get('/api/tax-codes', 'masters.read', async (c) =>
    c.q('select id, code, name, treatment, rate_bp, vat_box, vat_box_purchase, valid_from from tax_codes order by code'),
  );
  const TaxIn = z.object({
    code: z.string().trim().regex(/^[A-Za-z0-9\-]{1,12}$/),
    name: text(200).min(1),
    treatment: z.enum(['standard', 'zero', 'exempt', 'oos', 'unregistered', 'disbursement', 'reverse-charge', 'blocked']),
    rateBp: z.number().int().min(0).max(10000),
    vatBox: optText(10),
    vatBoxPurchase: optText(10),
  }).refine((t) => (['standard', 'reverse-charge', 'blocked'].includes(t.treatment) ? true : t.rateBp === 0), { message: 'Only standard / reverse-charge / blocked codes can have a rate' });
  r.post('/api/tax-codes', 'tax.write', async (c, req) => {
    const b = parse(TaxIn, req.body);
    const t = (await c.q(`insert into tax_codes (company_id, code, name, treatment, rate_bp, vat_box, vat_box_purchase) values ($1,$2,$3,$4,$5,$6,$7) returning id`,
      [c.companyId, b.code, b.name, b.treatment, b.rateBp, b.vatBox, b.vatBoxPurchase]))[0];
    await audit(c, 'create', 'tax_code', t.id, null, b);
    return t;
  });
  r.put('/api/tax-codes/:id', 'tax.write', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    const b = parse(TaxIn, req.body);
    const before = (await c.q('select code, name, treatment, rate_bp, vat_box, vat_box_purchase from tax_codes where id = $1', [id]))[0];
    if (!before) throw notFound();
    // Once a code has postings its treatment and rate are fixed: changing them would silently restate returns already filed.
    if ((before.treatment !== b.treatment || before.rateBp !== b.rateBp) && (await c.q('select 1 as x from journal_lines where tax_code_id = $1 limit 1', [id]))[0]) {
      throw conflict('This tax code has been used in postings, so its treatment and rate cannot change. Add a new tax code instead (box numbers and names can still be edited).');
    }
    await c.q(`update tax_codes set code=$2, name=$3, treatment=$4, rate_bp=$5, vat_box=$6, vat_box_purchase=$7 where id=$1`,
      [id, b.code, b.name, b.treatment, b.rateBp, b.vatBox, b.vatBoxPurchase]);
    await audit(c, 'update', 'tax_code', id, before, b);
    return { ok: true };
  });

  // ---------- account roles (which account does AR, VAT output... mean for this company) ----------
  r.get('/api/account-roles', 'masters.read', async (c) =>
    c.q(`select m.role, m.account_id, a.code, a.name from account_mappings m join accounts a on a.id = m.account_id order by m.role`),
  );
  r.put('/api/account-roles/:role', 'company.edit', async (c, req) => {
    const role = parse(z.enum(ROLE_KEYS), (req.params as any).role);
    const { accountId } = parse(z.object({ accountId: uuid }), req.body);
    const before = (await c.q('select account_id from account_mappings where role = $1', [role]))[0];
    await c.q(
      `insert into account_mappings (company_id, role, account_id) values ($1,$2,$3)
       on conflict (company_id, role) do update set account_id = excluded.account_id`,
      [c.companyId, role, accountId],
    );
    await audit(c, 'update', 'account_role', role, before, { accountId });
    return { ok: true };
  });

  // ---------- fiscal periods ----------
  r.get('/api/periods', 'masters.read', async (c) =>
    c.q('select id, start_date, end_date, status from fiscal_periods order by start_date'),
  );
  r.post('/api/periods/year', 'periods.manage', async (c, req) => {
    const { year } = parse(z.object({ year: z.number().int().min(2000).max(2100) }), req.body);
    await addYearPeriods(c.q, c.companyId, year);
    await audit(c, 'create', 'periods', String(year), null, { year });
    return { ok: true };
  });
  const StatusIn = z.object({ status: z.enum(['open', 'locked', 'closed']), reason: text(300).optional() });
  r.post('/api/periods/:id/status', 'periods.manage', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    const { status, reason } = parse(StatusIn, req.body);
    const p = (await c.q('select status, start_date, end_date from fiscal_periods where id = $1', [id]))[0];
    if (!p) throw notFound();
    if (p.status === status) return { ok: true };
    const reopening = status === 'open';
    if (reopening) {
      // Reopening a locked period is sensitive: administrators only, with a reason on record.
      if (c.role !== 'admin') throw forbidden('Only an administrator can reopen a locked period');
      if (!reason || reason.length < 5) throw bad('A reason is required to reopen a period');
    }
    await c.q('update fiscal_periods set status = $2 where id = $1', [id, status]);
    await audit(c, reopening ? 'reopen' : status, 'period', id, { status: p.status, start: p.startDate, end: p.endDate }, { status, reason });
    return { ok: true };
  });

  // ---------- audit log ----------
  r.get('/api/audit', 'audit.read', async (c, req) => {
    const { limit = '100', entity } = req.query as { limit?: string; entity?: string };
    return c.q(
      `select id, user_email, action, entity, entity_id, before, after, at from audit_log
        where ($1::text is null or entity = $1) order by id desc limit $2`,
      [entity ?? null, Math.min(Math.max(Math.floor(Number(limit)) || 100, 1), 500)],
    );
  });
}

