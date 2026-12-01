import { z } from 'zod';
import { buildDepreciationVoucher, monthlyDepreciation } from '@interior-books/engine';
import { conflict, forbidden, notFound, parse, unprocessable, type Ctx } from '../context';
import type { Routes } from '../http';
import { audit, loadPostingContext, nextNo, postVoucher, today } from '../ledger';
import { fils, isoDate, optText, text, trn, uuid } from '../schemas';
import { nextCode } from './parties';

type CreatePurchase = (c: any, b: any) => Promise<any>;
const lastDayOf = (period: string) => new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5, 7)), 0)).toISOString().slice(0, 10);
export const CATEGORIES = ['fuel', 'salik', 'fines', 'maintenance', 'insurance', 'registration', 'other'] as const;

export function vehicleRoutes(r: Routes, purchases: { createPurchase: CreatePurchase; PurchaseBody: z.ZodTypeAny }) {
  const Veh = z.object({
    code: z.string().trim().max(20).optional(),
    plate: text(20).min(1),
    emirate: optText(30), make: optText(50), model: optText(50),
    year: z.number().int().min(1980).max(2100).nullish(),
    chassisNo: optText(40), color: optText(30),
    status: z.enum(['active', 'maintenance', 'sold']).default('active'),
    mulkiyaExpiry: isoDate.nullish(),
    insuranceCompany: optText(100), insurancePolicy: optText(60), insuranceExpiry: isoDate.nullish(),
    purchaseDate: isoDate.nullish(), purchaseCost: fils.default(0), salvageValue: fils.default(0),
    openingAccumulated: fils.default(0), // depreciation already booked before this system (so it is never charged twice)
    lifeMonths: z.number().int().min(1).max(600).default(60),
    driverId: uuid.nullish(), projectId: uuid.nullish(), notes: optText(1000),
  });

  const cols = `v.id, v.code, v.plate, v.emirate, v.make, v.model, v.year, v.chassis_no, v.color, v.status, v.mulkiya_expiry, v.insurance_company, v.insurance_policy, v.insurance_expiry,
    v.purchase_date, v.purchase_cost, v.salvage_value, v.opening_accumulated, v.life_months, v.driver_id, e.name as driver_name, v.project_id, pr.code as project_code, v.notes`;
  const from = `from vehicles v left join employees e on e.id = v.driver_id left join projects pr on pr.id = v.project_id`;

  // Ledger cost lines (amounts, voucher numbers, payee names in the narration) belong to people who may read purchases or reports.
  // HR may manage the vehicle register but does not get the accounting detail.
  const seesCosts = (c: Ctx) => c.perms.has('reports.read') || c.perms.has('purchases.read');

  r.get('/api/vehicles', 'vehicles.read', async (c) => {
    const t = today();
    const rows = await c.q(
      `select ${cols},
              ${seesCosts(c) ? '(select coalesce(sum(l.debit - l.credit),0) from journal_lines l where l.vehicle_id = v.id)' : '0'} as total_cost
         ${from} order by v.code`,
    );
    const days = (d: string | null) => (d ? Math.floor((new Date(d).getTime() - new Date(t).getTime()) / 86400_000) : null);
    return rows.map((v) => ({ ...v, mulkiyaDaysLeft: days(v.mulkiyaExpiry), insuranceDaysLeft: days(v.insuranceExpiry) }));
  });

  r.get('/api/vehicles/:id', 'vehicles.read', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    const v = (await c.q(`select ${cols} ${from} where v.id = $1`, [id]))[0];
    if (!v) throw notFound();
    const costs = !seesCosts(c) ? [] : await c.q(
      `select e.entry_date as date, e.voucher_no, e.id as entry_id, a.code as account_code, a.name as category, coalesce(l.narration, e.narration) as description, l.debit - l.credit as amount
         from journal_lines l join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id
        where l.vehicle_id = $1 order by e.entry_date desc, e.posted_at desc limit 300`, [id]);
    const attachments = await c.q(`select id, filename, content_type, size_bytes, created_at from attachments where entity_type = 'vehicle' and entity_id = $1 order by created_at`, [id]);
    return { ...v, costs, costsHidden: !seesCosts(c), attachments };
  });

  const insert = `insert into vehicles (company_id, code, plate, emirate, make, model, year, chassis_no, color, status, mulkiya_expiry, insurance_company, insurance_policy, insurance_expiry,
      purchase_date, purchase_cost, salvage_value, life_months, driver_id, project_id, notes, opening_accumulated) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)`;

  r.post('/api/vehicles', 'vehicles.write', async (c, req) => {
    const b = parse(Veh, req.body);
    const code = b.code || (await nextCode(c, 'vehicle', 'V'));
    await c.q(insert, [c.companyId, code, b.plate, b.emirate, b.make, b.model, b.year ?? null, b.chassisNo, b.color, b.status, b.mulkiyaExpiry ?? null, b.insuranceCompany, b.insurancePolicy,
      b.insuranceExpiry ?? null, b.purchaseDate ?? null, b.purchaseCost, b.salvageValue, b.lifeMonths, b.driverId ?? null, b.projectId ?? null, b.notes, b.openingAccumulated]);
    const v = (await c.q('select id, code from vehicles where code = $1', [code]))[0];
    await audit(c, 'create', 'vehicle', v.id, null, { code, plate: b.plate });
    return v;
  });

  r.put('/api/vehicles/:id', 'vehicles.write', async (c, req) => {
    const id = parse(uuid, (req.params as any).id);
    const b = parse(Veh, req.body);
    const before = (await c.q('select plate, status, driver_id, purchase_cost, salvage_value, life_months, opening_accumulated from vehicles where id = $1', [id]))[0];
    if (!before) throw notFound();
    // Depreciation is computed from these four figures. Once depreciation has been posted for this vehicle they are accounting figures:
    // only someone who may post to the ledger can change them (a vehicle-register role such as HR cannot move the books by editing them).
    const financialChange = Number(before.purchaseCost) !== b.purchaseCost || Number(before.salvageValue) !== b.salvageValue
      || Number(before.lifeMonths) !== b.lifeMonths || Number(before.openingAccumulated) !== b.openingAccumulated;
    if (financialChange && !c.perms.has('journal.post')) {
      const posted = (await c.q(`select 1 as x from journal_lines l join journal_entries e on e.id = l.entry_id where l.vehicle_id = $1 and e.type = 'DEP' limit 1`, [id]))[0];
      if (posted) throw forbidden('Depreciation has already been posted for this vehicle. Its cost, salvage value, life and opening depreciation can only be changed by an accountant.');
    }
    await c.q(
      `update vehicles set plate=$2, emirate=$3, make=$4, model=$5, year=$6, chassis_no=$7, color=$8, status=$9, mulkiya_expiry=$10, insurance_company=$11, insurance_policy=$12, insurance_expiry=$13,
              purchase_date=$14, purchase_cost=$15, salvage_value=$16, life_months=$17, driver_id=$18, project_id=$19, notes=$20, opening_accumulated=$21 where id=$1`,
      [id, b.plate, b.emirate, b.make, b.model, b.year ?? null, b.chassisNo, b.color, b.status, b.mulkiyaExpiry ?? null, b.insuranceCompany, b.insurancePolicy, b.insuranceExpiry ?? null,
       b.purchaseDate ?? null, b.purchaseCost, b.salvageValue, b.lifeMonths, b.driverId ?? null, b.projectId ?? null, b.notes, b.openingAccumulated],
    );
    await audit(c, 'update', 'vehicle', id, before, { plate: b.plate, status: b.status, driverId: b.driverId, purchaseCost: b.purchaseCost, salvageValue: b.salvageValue, lifeMonths: b.lifeMonths, openingAccumulated: b.openingAccumulated });
    return { ok: true };
  });

  r.get('/api/vehicles-expiries', 'vehicles.read', async (c, req) => {
    const days = Math.min(Number((req.query as any).days) || 60, 365);
    const t = today();
    const rows = await c.q(
      `select v.id, v.code, v.plate, v.make, v.model, x.doc, x.expiry, e.name as driver_name from vehicles v left join employees e on e.id = v.driver_id
         cross join lateral (values ('Mulkiya (registration)', v.mulkiya_expiry), ('Insurance', v.insurance_expiry)) as x(doc, expiry)
        where v.status <> 'sold' and x.expiry is not null and x.expiry <= $1::date + $2::int order by x.expiry`, [t, days]);
    return rows.map((x) => ({ ...x, daysLeft: Math.floor((new Date(x.expiry).getTime() - new Date(t).getTime()) / 86400_000) }));
  });

  // ---- a vehicle cost is a real expense (so VAT, bank and the ledger all stay right), tagged to the vehicle ----
  const CostIn = z.object({
    vehicleId: uuid,
    date: isoDate,
    category: z.enum(CATEGORIES),
    description: optText(300),
    amount: fils.refine((n) => n > 0, 'amount must be positive'), // before VAT
    taxCodeId: uuid.nullish(),
    paidFromAccountId: uuid,
    supplierId: uuid.nullish(),
    supplierTrn: trn.nullish(),
    payee: optText(200),
    projectId: uuid.nullish(),
    reference: optText(100),
    postNow: z.boolean().optional(),
  });

  r.post('/api/vehicles/:id/costs', 'vehicles.costs', async (c, req) => {
    const vehicleId = parse(uuid, (req.params as any).id);
    const b = parse(CostIn, { ...(req.body as object), vehicleId });
    const v = (await c.q('select plate, project_id from vehicles where id = $1', [vehicleId]))[0];
    if (!v) throw notFound('Vehicle not found');
    const role = `veh_${b.category}`;
    const acc = (await c.q('select account_id from account_mappings where role = $1', [role]))[0];
    if (!acc) throw unprocessable(`No account is set up for vehicle ${b.category} (Settings → Account roles)`);
    // fines are outside the VAT system; everything else needs an explicit tax treatment
    let taxCodeId = b.taxCodeId ?? null;
    if (!taxCodeId && b.category === 'fines') taxCodeId = (await c.q(`select id from tax_codes where treatment = 'oos' order by code limit 1`))[0]?.id ?? null;
    if (!taxCodeId) throw unprocessable('Choose a tax code (Standard 5% for fuel, Salik, maintenance...)');
    const body = purchases.PurchaseBody.parse({
      kind: 'EXPENSE', docDate: b.date, paidFromAccountId: b.paidFromAccountId, supplierId: b.supplierId ?? null, supplierTrn: b.supplierTrn ?? null,
      payee: b.payee ?? `${v.plate} ${b.category}`, projectId: b.projectId ?? v.projectId ?? null, reference: b.reference, postNow: b.postNow,
      lines: [{ description: b.description ?? `${v.plate} — ${b.category}`, quantity: 1, unitPrice: b.amount, accountId: acc.accountId, taxCodeId, vehicleId, projectId: b.projectId ?? v.projectId ?? null }],
    });
    return purchases.createPurchase(c, body);
  });

  // ---- monthly straight-line depreciation (one entry per month, never twice) ----
  r.post('/api/vehicles/depreciation', 'journal.post', async (c, req) => {
    const { period } = parse(z.object({ period: z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/) }), req.body);
    const date = lastDayOf(period);
    // one run at a time per month: a second simultaneous request waits here and then finds the month already done
    await c.q('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`${c.companyId}:depreciation:${period}`]);
    const done = (await c.q(
      `select 1 as x from journal_entries e where e.type = 'DEP' and e.reference = $1 and e.reverses_id is null
         and not exists (select 1 from journal_entries x where x.reverses_id = e.id)`, [period]))[0];
    if (done) throw conflict(`Depreciation for ${period} has already been posted`);
    const pc = await loadPostingContext(c);
    const rows = await c.q(
      `select v.id, v.purchase_cost, v.salvage_value, v.life_months, v.project_id, v.opening_accumulated,
              (select coalesce(sum(l.debit - l.credit),0) from journal_lines l where l.vehicle_id = v.id and l.account_id = $2) as accumulated
         from vehicles v where v.status <> 'sold' and v.purchase_cost > 0 and (v.purchase_date is null or v.purchase_date <= $1)`,
      [date, pc.map.vehicleDepExpense],
    );
    const items = rows
      .map((v) => {
        const monthly = monthlyDepreciation(v.purchaseCost, v.salvageValue, v.lifeMonths);
        const remaining = Math.max(0, v.purchaseCost - v.salvageValue - v.accumulated - v.openingAccumulated);
        return { vehicleId: v.id, projectId: v.projectId ?? undefined, amount: Math.min(monthly, remaining) };
      })
      .filter((i) => i.amount > 0);
    const draft = buildDepreciationVoucher(period, date, items, pc);
    if (!draft) throw unprocessable('Nothing to depreciate for that month');
    const id = await postVoucher(c, pc, draft, { voucherNo: await nextNo(c, 'DEP', date) });
    await audit(c, 'post', 'depreciation', id, null, { period, vehicles: items.length, total: items.reduce((t, i) => t + i.amount, 0) });
    return { id, period, vehicles: items.length, total: items.reduce((t, i) => t + i.amount, 0) };
  });

  // ---- cost per vehicle (report) ----
  r.get('/api/reports/vehicle-costs', 'reports.read', async (c, req) => {
    const q = req.query as { from?: string; to?: string };
    const to = q.to ? parse(isoDate, q.to) : today();
    const from = q.from ? parse(isoDate, q.from) : `${to.slice(0, 4)}-01-01`;
    const maps = await c.q(`select role, account_id from account_mappings where role like 'veh\\_%' or role = 'vehicleDepExpense'`);
    const cat = new Map<string, string>();
    for (const m of maps) cat.set(m.accountId, m.role === 'vehicleDepExpense' ? 'depreciation' : m.role.replace('veh_', ''));
    const rows = await c.q(
      `select v.id as vehicle_id, v.code, v.plate, e.name as driver_name, l.account_id, sum(l.debit - l.credit) as amount
         from journal_lines l join journal_entries x on x.id = l.entry_id join vehicles v on v.id = l.vehicle_id left join employees e on e.id = v.driver_id
        where x.entry_date between $1 and $2 and l.role = 'net' group by v.id, v.code, v.plate, e.name, l.account_id order by v.code`, [from, to]);
    const by = new Map<string, any>();
    for (const x of rows) {
      const row = by.get(x.vehicleId) ?? { vehicleId: x.vehicleId, code: x.code, plate: x.plate, driver: x.driverName, fuel: 0, salik: 0, fines: 0, maintenance: 0, insurance: 0, registration: 0, depreciation: 0, other: 0, total: 0 };
      const k = cat.get(x.accountId) ?? 'other';
      row[k] += x.amount;
      row.total += x.amount;
      by.set(x.vehicleId, row);
    }
    const list = [...by.values()];
    const totals = Object.fromEntries(['fuel', 'salik', 'fines', 'maintenance', 'insurance', 'registration', 'depreciation', 'other', 'total'].map((k) => [k, list.reduce((t, x) => t + x[k], 0)]));
    return { from, to, rows: list, totals };
  });
}
