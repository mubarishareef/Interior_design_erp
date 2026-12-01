import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  buildGratuityProvision, buildPayrollAccrual, buildPayrollPayment, monthlyGratuityProvision, payrollTotals, reverseVoucher,
  type PayrollLineInput,
} from '@interior-books/engine';
import type { Config } from '../config';
import { conflict, forbidden, notFound, parse, unprocessable, type Ctx } from '../context';
import type { Routes } from '../http';
import { audit, loadPostingContext, loadVoucher, nextNo, postVoucher, today } from '../ledger';
import { decryptField, encryptField, maskTail } from '../security';
import { assertNotPettyFund } from './petty';
import { fils, isoDate, optText, text, uuid } from '../schemas';
import { nextCode } from './parties';

const yearsBetween = (from: string | null, to: string) => (from ? Math.max(0, (new Date(to).getTime() - new Date(from).getTime()) / (365.25 * 86400_000)) : 0);
const lastDayOf = (period: string) => new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5, 7)), 0)).toISOString().slice(0, 10);

export function hrRoutes(r: Routes, cfg: Config) {
  const key = cfg.fieldKey;
  const Emp = z.object({
    code: z.string().trim().max(20).optional(),
    name: text(150).min(1),
    designation: optText(100),
    nationality: optText(60),
    joinDate: isoDate.nullish(),
    endDate: isoDate.nullish(),
    status: z.enum(['active', 'inactive']).default('active'),
    basic: fils, housing: fils.default(0), transport: fils.default(0), otherAllowance: fils.default(0),
    projectId: uuid.nullish(),
    bankName: optText(100),
    iban: z.string().trim().max(40).nullish(),
    emiratesId: z.string().trim().max(30).nullish(),
    passportNo: z.string().trim().max(30).nullish(),
    wpsAgentId: optText(30),
    visaExpiry: isoDate.nullish(), eidExpiry: isoDate.nullish(), labourCardExpiry: isoDate.nullish(), passportExpiry: isoDate.nullish(),
    gratuityEligible: z.boolean().default(true),
    phoneUae: optText(40), phoneHome: optText(40),
  });

  const listCols = `e.id, e.code, e.name, e.designation, e.nationality, e.join_date, e.end_date, e.status, e.basic, e.housing, e.transport, e.other_allowance,
    e.basic + e.housing + e.transport + e.other_allowance as gross, e.project_id, pr.code as project_code, e.bank_name, e.iban_enc, e.wps_agent_id,
    e.visa_expiry, e.eid_expiry, e.labour_card_expiry, e.passport_expiry, e.gratuity_eligible, e.phone_uae, e.phone_home`;

  // ---- employee master: every route needs payroll.access (salaries, ID numbers) ----
  r.get('/api/employees', 'payroll.access', async (c) => {
    const rows = await c.q(`select ${listCols} from employees e left join projects pr on pr.id = e.project_id order by e.code`);
    return rows.map(({ ibanEnc, ...e }: any) => ({ ...e, ibanMasked: maskTail(decryptField(key, ibanEnc, `${e.id}:iban`)) }));
  });

  // names only — for pickers (vehicle driver). No pay, no IDs.
  r.get('/api/lookups/employees', 'vehicles.write', async (c) =>
    c.q(`select id, code, name from employees where status = 'active' order by name`),
  );

  r.get('/api/employees/:id', 'payroll.access', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    const e = (await c.q(`select ${listCols}, e.eid_no_enc, e.passport_no_enc from employees e left join projects pr on pr.id = e.project_id where e.id = $1`, [id]))[0];
    if (!e) throw notFound();
    const { ibanEnc, eidNoEnc, passportNoEnc, ...rest } = e;
    return { ...rest, ibanMasked: maskTail(decryptField(key, ibanEnc, `${id}:iban`)), emiratesIdMasked: maskTail(decryptField(key, eidNoEnc, `${id}:eid`)), passportMasked: maskTail(decryptField(key, passportNoEnc, `${id}:passport`)) };
  });

  /** Full IBAN / ID numbers are only shown on request, and every view is recorded in the audit log. */
  r.get('/api/employees/:id/sensitive', 'payroll.access', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    const e = (await c.q('select iban_enc, eid_no_enc, passport_no_enc from employees where id = $1', [id]))[0];
    if (!e) throw notFound();
    await audit(c, 'view_sensitive', 'employee', id);
    return { iban: decryptField(key, e.ibanEnc, `${id}:iban`), emiratesId: decryptField(key, e.eidNoEnc, `${id}:eid`), passportNo: decryptField(key, e.passportNoEnc, `${id}:passport`) };
  });

  r.post('/api/employees', 'employees.write', async (c, req) => {
    const b = parse(Emp, req.body);
    const code = b.code || (await nextCode(c, 'employee', 'E'));
    const id = randomUUID(); // chosen first: encrypted fields are bound to this id
    const e = (
      await c.q(
        `insert into employees (id, company_id, code, name, designation, nationality, join_date, end_date, status, basic, housing, transport, other_allowance, project_id, bank_name,
                                iban_enc, eid_no_enc, passport_no_enc, wps_agent_id, visa_expiry, eid_expiry, labour_card_expiry, passport_expiry, gratuity_eligible, phone_uae, phone_home)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26) returning id, code`,
        [id, c.companyId, code, b.name, b.designation, b.nationality, b.joinDate ?? null, b.endDate ?? null, b.status, b.basic, b.housing, b.transport, b.otherAllowance, b.projectId ?? null, b.bankName,
         encryptField(key, b.iban, `${id}:iban`), encryptField(key, b.emiratesId, `${id}:eid`), encryptField(key, b.passportNo, `${id}:passport`), b.wpsAgentId, b.visaExpiry ?? null, b.eidExpiry ?? null, b.labourCardExpiry ?? null, b.passportExpiry ?? null, b.gratuityEligible, b.phoneUae, b.phoneHome],
      )
    )[0];
    await audit(c, 'create', 'employee', e.id, null, { code, name: b.name }); // never log pay or ID numbers
    return e;
  });

  r.put('/api/employees/:id', 'employees.write', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    const b = parse(Emp, req.body);
    const before = (await c.q('select name, basic, housing, transport, other_allowance, status, iban_enc, eid_no_enc, passport_no_enc from employees where id = $1', [id]))[0];
    if (!before) throw notFound();
    // an empty field means "leave unchanged"; to clear one, send an explicit empty string
    const keep = (incoming: string | null | undefined, stored: string | null, col: string) => (incoming === undefined || incoming === null ? stored : encryptField(key, incoming, `${id}:${col}`));
    await c.q(
      `update employees set name=$2, designation=$3, nationality=$4, join_date=$5, end_date=$6, status=$7, basic=$8, housing=$9, transport=$10, other_allowance=$11, project_id=$12, bank_name=$13,
              iban_enc=$14, eid_no_enc=$15, passport_no_enc=$16, wps_agent_id=$17, visa_expiry=$18, eid_expiry=$19, labour_card_expiry=$20, passport_expiry=$21, gratuity_eligible=$22, phone_uae=$23, phone_home=$24 where id=$1`,
      [id, b.name, b.designation, b.nationality, b.joinDate ?? null, b.endDate ?? null, b.status, b.basic, b.housing, b.transport, b.otherAllowance, b.projectId ?? null, b.bankName,
       keep(b.iban, before.ibanEnc, 'iban'), keep(b.emiratesId, before.eidNoEnc, 'eid'), keep(b.passportNo, before.passportNoEnc, 'passport'), b.wpsAgentId, b.visaExpiry ?? null, b.eidExpiry ?? null, b.labourCardExpiry ?? null, b.passportExpiry ?? null, b.gratuityEligible, b.phoneUae, b.phoneHome],
    );
    const paid = before.basic !== b.basic || before.housing !== b.housing || before.transport !== b.transport || before.otherAllowance !== b.otherAllowance;
    await audit(c, 'update', 'employee', id, { name: before.name, status: before.status }, { name: b.name, status: b.status, payChanged: paid });
    return { ok: true };
  });

  /** Visa / Emirates ID / labour card / passport expiries. */
  r.get('/api/employees-expiries', 'payroll.access', async (c, req) => {
    const days = Math.min(Number((req.query as any).days) || 60, 365);
    const t = today();
    const rows = await c.q(
      `select e.id, e.code, e.name, x.doc, x.expiry from employees e
         cross join lateral (values ('Residence visa', e.visa_expiry), ('Emirates ID', e.eid_expiry), ('Labour card', e.labour_card_expiry), ('Passport', e.passport_expiry)) as x(doc, expiry)
        where e.status = 'active' and x.expiry is not null and x.expiry <= $1::date + $2::int order by x.expiry`, [t, days]);
    return rows.map((x) => ({ ...x, daysLeft: Math.floor((new Date(x.expiry).getTime() - new Date(t).getTime()) / 86400_000) }));
  });

  /** End-of-service estimate — a planning figure, not legal advice. */
  r.get('/api/employees/:id/gratuity', 'payroll.access', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    const asOf = (req.query as any).asOf ? parse(isoDate, (req.query as any).asOf) : today();
    const e = (await c.q('select name, basic, join_date, gratuity_eligible from employees where id = $1', [id]))[0];
    if (!e) throw notFound();
    const years = yearsBetween(e.joinDate, asOf);
    const first5 = Math.min(years, 5), rest = Math.max(0, years - 5);
    const days = first5 * 21 + rest * 30;
    const amount = e.gratuityEligible && years >= 1 ? Math.round((e.basic / 30) * days) : 0;
    return {
      employee: e.name, asOf, yearsOfService: Math.round(years * 100) / 100, entitlementDays: Math.round(days * 10) / 10, estimate: amount,
      note: 'Estimate only: 21 days per year for the first 5 years and 30 days after, on basic salary, for 1+ year of service. Unpaid leave, contract type and end-of-service reason change the legal amount — confirm with a UAE labour consultant.',
    };
  });

  // ---------------- payroll ----------------
  const Period = z.object({ period: z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/) });

  async function buildLines(c: Ctx, period: string, deductions: Map<string, number>): Promise<(PayrollLineInput & { gratuity: number; name: string })[]> {
    const end = lastDayOf(period);
    const emps = await c.q(
      `select id, name, basic, housing + transport + other_allowance as allowances, project_id, join_date, gratuity_eligible
         from employees
        where (status = 'active' or (end_date is not null and end_date >= $2)) -- a leaver is still paid for their final month
          and (join_date is null or join_date <= $1) and (end_date is null or end_date >= $2) order by code`,
      [end, `${period}-01`],
    );
    return emps.map((e) => ({
      employeeId: e.id, name: e.name, projectId: e.projectId ?? undefined, basic: e.basic, allowances: e.allowances, deductions: deductions.get(e.id) ?? 0,
      gratuity: e.gratuityEligible ? monthlyGratuityProvision(e.basic, yearsBetween(e.joinDate, end)) : 0,
    }));
  }

  r.post('/api/payroll/preview', 'payroll.run', async (c, req) => {
    const { period } = parse(Period, req.body);
    const lines = await buildLines(c, period, new Map());
    const t = lines.length ? payrollTotals(lines) : { gross: 0, deductions: 0, net: 0 };
    return { period, lines, totals: t, gratuityProvision: lines.reduce((s, l) => s + l.gratuity, 0) };
  });

  const RunIn = z.object({
    period: z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/),
    runDate: isoDate.optional(),
    deductions: z.array(z.object({ employeeId: uuid, amount: fils })).default([]),
  });

  r.post('/api/payroll/runs', 'payroll.run', async (c, req) => {
    const b = parse(RunIn, req.body);
    // Pay figures come from the employee master, never from the browser. Only deductions are entered per run.
    const lines = await buildLines(c, b.period, new Map(b.deductions.map((d) => [d.employeeId, d.amount])));
    if (lines.length === 0) throw unprocessable('No active employees to pay for that month');
    const stray = b.deductions.find((d) => !lines.some((l) => l.employeeId === d.employeeId));
    if (stray) throw unprocessable('A deduction was entered for an employee who is not in this month\'s payroll');
    if ((await c.q(`select 1 as x from payroll_runs where period = $1 and status <> 'void'`, [b.period]))[0]) throw conflict(`Payroll for ${b.period} has already been run`);
    const date = b.runDate ?? lastDayOf(b.period);
    const pc = await loadPostingContext(c);
    const totals = payrollTotals(lines);
    const accrual = buildPayrollAccrual(b.period, date, lines, pc);
    const run = (await c.q(`insert into payroll_runs (company_id, period, run_date, status, created_by) values ($1,$2,$3,'posted',$4) returning id`, [c.companyId, b.period, date, c.userId]))[0];
    const accrualId = await postVoucher(c, pc, accrual, { voucherNo: await nextNo(c, 'PAY', date), sourceType: 'payroll_run', sourceId: run.id });
    const prov = buildGratuityProvision(b.period, date, lines.map((l) => ({ employeeId: l.employeeId, projectId: l.projectId, amount: l.gratuity })), pc);
    const provId = prov ? await postVoucher(c, pc, prov, { voucherNo: await nextNo(c, 'EOSB', date), sourceType: 'payroll_run', sourceId: run.id }) : null;
    await c.q('update payroll_runs set accrual_entry_id = $2, provision_entry_id = $3 where id = $1', [run.id, accrualId, provId]);
    for (const l of lines) {
      await c.q(
        `insert into payroll_lines (company_id, run_id, employee_id, basic, allowances, deductions, net, gratuity_provision, project_id) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [c.companyId, run.id, l.employeeId, l.basic, l.allowances, l.deductions, l.basic + l.allowances - l.deductions, l.gratuity, l.projectId ?? null],
      );
    }
    await audit(c, 'post', 'payroll_run', run.id, null, { period: b.period, employees: lines.length, net: totals.net }); // totals only
    return { id: run.id, period: b.period, ...totals, employees: lines.length, gratuityProvision: lines.reduce((s, l) => s + l.gratuity, 0) };
  });

  r.get('/api/payroll/runs', 'payroll.access', async (c) =>
    c.q(
      `select r.id, r.period, r.run_date, r.status, r.created_by, r.paid_by, (select count(*) from payroll_lines l where l.run_id = r.id) as employees,
              (select coalesce(sum(basic + allowances),0) from payroll_lines l where l.run_id = r.id) as gross,
              (select coalesce(sum(deductions),0) from payroll_lines l where l.run_id = r.id) as deductions,
              (select coalesce(sum(net),0) from payroll_lines l where l.run_id = r.id) as net,
              (select coalesce(sum(gratuity_provision),0) from payroll_lines l where l.run_id = r.id) as gratuity
         from payroll_runs r order by r.period desc`,
    ),
  );

  r.get('/api/payroll/runs/:id', 'payroll.access', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    const run = (await c.q('select * from payroll_runs where id = $1', [id]))[0];
    if (!run) throw notFound();
    const lines = await c.q(
      `select l.employee_id, e.code, e.name, e.designation, l.basic, l.allowances, l.deductions, l.net, l.gratuity_provision, pr.code as project_code
         from payroll_lines l join employees e on e.id = l.employee_id left join projects pr on pr.id = l.project_id where l.run_id = $1 order by e.code`, [id]);
    return { ...run, lines };
  });

  const PayIn = z.object({ bankAccountId: uuid, date: isoDate.optional() });
  r.post('/api/payroll/runs/:id/pay', 'payroll.pay', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    const b = parse(PayIn, req.body);
    const run = (await c.q('select * from payroll_runs where id = $1 for update', [id]))[0];
    if (!run) throw notFound();
    if (run.status !== 'posted') throw conflict(`This payroll is already ${run.status}`);
    // creator != approver when the company has dual control switched on (applies to administrators too)
    if (c.dualControl && run.createdBy === c.userId) throw forbidden('Dual control is on: a different person must approve the payment');
    await assertNotPettyFund(c, b.bankAccountId, 'Salary payments');
    const bank = (await c.q('select is_bank from accounts where id = $1', [b.bankAccountId]))[0];
    if (!bank?.isBank) throw unprocessable('Choose a bank or cash account');
    const net = (await c.q('select coalesce(sum(net),0) as n from payroll_lines where run_id = $1', [id]))[0].n;
    const date = b.date ?? today();
    const pc = await loadPostingContext(c);
    // a month where deductions equal pay has nothing to transfer: mark it paid without a bank entry
    const entryId = net > 0 ? await postVoucher(c, pc, buildPayrollPayment(run.period, date, net, b.bankAccountId, pc), { voucherNo: await nextNo(c, 'PAY', date), sourceType: 'payroll_pay', sourceId: id }) : null;
    await c.q(`update payroll_runs set status = 'paid', payment_entry_id = $2, paid_by = $3 where id = $1`, [id, entryId, c.userId]);
    await audit(c, 'pay', 'payroll_run', id, null, { period: run.period, net });
    return { ok: true, net };
  });

  /** Paid from the wrong account, or paid in error: reverse the bank payment and return the run to "posted" (unpaid). */
  r.post('/api/payroll/runs/:id/unpay', 'payroll.pay', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    const { reason, date = today() } = parse(z.object({ reason: text(300).min(3), date: isoDate.optional() }), req.body);
    const run = (await c.q('select * from payroll_runs where id = $1 for update', [id]))[0];
    if (!run) throw notFound();
    if (run.status !== 'paid') throw conflict('Only a paid payroll can have its payment reversed');
    if (c.dualControl && run.paidBy === c.userId) throw forbidden('Dual control is on: a different person must reverse a payment');
    const pc = await loadPostingContext(c);
    if (run.paymentEntryId) {
      const v = await loadVoucher(c, run.paymentEntryId);
      if (v) await postVoucher(c, pc, reverseVoucher(v, date, `Payroll payment reversed (${run.period}): ${reason}`), { voucherNo: await nextNo(c, 'REV', date), reversesId: run.paymentEntryId, sourceType: 'payroll_pay_void', sourceId: id });
    }
    await c.q(`update payroll_runs set status = 'posted', payment_entry_id = null, paid_by = null where id = $1`, [id]);
    await audit(c, 'unpay', 'payroll_run', id, { period: run.period }, { reason });
    return { ok: true };
  });

  r.post('/api/payroll/runs/:id/void', 'payroll.pay', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    const { reason } = parse(z.object({ reason: text(300).min(3) }), req.body);
    const run = (await c.q('select * from payroll_runs where id = $1 for update', [id]))[0];
    if (!run) throw notFound();
    if (run.status !== 'posted') throw conflict('Only an unpaid payroll can be voided — a paid one needs its payment reversed first');
    const pc = await loadPostingContext(c);
    const date = today();
    for (const entryId of [run.accrualEntryId, run.provisionEntryId]) {
      if (!entryId) continue;
      const v = await loadVoucher(c, entryId);
      if (v) await postVoucher(c, pc, reverseVoucher(v, date, `Void of payroll ${run.period}: ${reason}`), { voucherNo: await nextNo(c, 'REV', date), reversesId: entryId, sourceType: 'payroll_void', sourceId: id });
    }
    await c.q(`update payroll_runs set status = 'void' where id = $1`, [id]);
    await audit(c, 'void', 'payroll_run', id, { period: run.period }, { reason });
    return { ok: true };
  });

  r.get('/api/reports/payroll-summary', 'payroll.access', async (c, req) => {
    const q = req.query as { from?: string; to?: string };
    const to = q.to ? parse(isoDate, q.to) : today();
    const from = q.from ? parse(isoDate, q.from) : `${to.slice(0, 4)}-01-01`;
    const byPeriod = await c.q(
      `select r.period, r.status, count(l.id) as employees, coalesce(sum(l.basic),0) as basic, coalesce(sum(l.allowances),0) as allowances,
              coalesce(sum(l.deductions),0) as deductions, coalesce(sum(l.net),0) as net, coalesce(sum(l.gratuity_provision),0) as gratuity
         from payroll_runs r join payroll_lines l on l.run_id = r.id where r.status <> 'void' and r.run_date between $1 and $2 group by r.period, r.status order by r.period`, [from, to]);
    const byProject = await c.q(
      `select pr.code as project_code, pr.name as project_name, coalesce(sum(l.basic + l.allowances),0) as cost
         from payroll_runs r join payroll_lines l on l.run_id = r.id left join projects pr on pr.id = l.project_id
        where r.status <> 'void' and r.run_date between $1 and $2 group by pr.code, pr.name order by pr.code nulls last`, [from, to]);
    return { from, to, byPeriod, byProject, totals: { net: byPeriod.reduce((t, x) => t + x.net, 0), gratuity: byPeriod.reduce((t, x) => t + x.gratuity, 0) } };
  });
}
