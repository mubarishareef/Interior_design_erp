import { z } from 'zod';
import type { Db } from '@interior-books/db';
import { asAdmin, bad, inCompany, parse, type Ctx } from '../context';
import type { Routes } from '../http';
import { today } from '../ledger';
import { permsFor, type Role } from '../perms';
import { isoDate } from '../schemas';
import { accountBalance } from './petty';

/**
 * Reports across the companies the signed-in user belongs to ("Both companies").
 *
 * Each company is read in its own transaction under that company's own permissions, so the database's company walls are never
 * relaxed: a company where the user cannot read reports is left out (and listed as excluded), never silently included.
 * This is a MANAGEMENT view only. VAT is not combined here: each company has its own TRN and files its own return.
 */

const Range = z.object({ from: isoDate.optional(), to: isoDate.optional() });
type Money = Record<string, number>; // companyId -> fils

interface CompanyFigures {
  pl: { code: string; name: string; type: string; amount: number }[];      // revenue positive (credit nature), expenses positive (debit nature)
  bs: { code: string; name: string; type: string; amount: number }[];      // assets positive (debit nature), liabilities/equity positive (credit nature)
  earnings: number;                                                        // all-period profit to date (inside equity on the balance sheet)
  cash: { code: string; name: string; isPetty: boolean; opening: number; inflow: number; outflow: number; closing: number }[];
  funds: { name: string; custodian: string; float: number; balance: number; accountCode: string }[];
}

async function figures(c: Ctx, from: string, to: string): Promise<CompanyFigures> {
  const pl = await c.q(
    `select a.code, a.name, a.type,
            coalesce(sum(case when a.type = 'Revenue' then l.credit - l.debit else l.debit - l.credit end), 0) as amount
       from accounts a join journal_lines l on l.account_id = a.id join journal_entries e on e.id = l.entry_id
      where a.type in ('Revenue','Expense') and e.entry_date between $1 and $2
      group by a.code, a.name, a.type having sum(l.debit) + sum(l.credit) > 0 order by a.code`, [from, to]);
  const bs = await c.q(
    `select a.code, a.name, a.type,
            coalesce(sum(case when a.type = 'Asset' then l.debit - l.credit else l.credit - l.debit end), 0) as amount
       from accounts a join journal_lines l on l.account_id = a.id join journal_entries e on e.id = l.entry_id
      where a.type in ('Asset','Liability','Equity') and e.entry_date <= $1
      group by a.code, a.name, a.type having sum(l.debit) + sum(l.credit) > 0 order by a.code`, [to]);
  const earnings = Number((await c.q(
    `select coalesce(sum(l.credit - l.debit),0) as p from journal_lines l join accounts a on a.id = l.account_id join journal_entries e on e.id = l.entry_id
      where a.type in ('Revenue','Expense') and e.entry_date <= $1`, [to]))[0].p);
  const accts = await c.q(
    `select a.id, a.code, a.name, exists (select 1 from petty_cash_funds f where f.account_id = a.id and f.is_active) as is_petty from accounts a where a.is_bank order by a.code`);
  const cash = [];
  for (const a of accts) {
    const opening = await accountBalance(c, a.id, new Date(Date.parse(from) - 86_400_000).toISOString().slice(0, 10));
    const mv = (await c.q(
      `select coalesce(sum(l.debit),0) as i, coalesce(sum(l.credit),0) as o from journal_lines l join journal_entries e on e.id = l.entry_id
        where l.account_id = $1 and e.entry_date between $2 and $3`, [a.id, from, to]))[0];
    cash.push({ code: a.code, name: a.name, isPetty: !!a.isPetty, opening, inflow: Number(mv.i), outflow: Number(mv.o), closing: opening + Number(mv.i) - Number(mv.o) });
  }
  let funds: CompanyFigures['funds'] = [];
  if (c.perms.has('purchases.read')) {
    const fs = await c.q(`select f.name, f.custodian, f.float_amount, f.account_id, a.code from petty_cash_funds f join accounts a on a.id = f.account_id where f.is_active order by a.code`);
    for (const f of fs) funds.push({ name: f.name, custodian: f.custodian, float: Number(f.floatAmount), balance: await accountBalance(c, f.accountId, to), accountCode: f.code });
  }
  return { pl: pl.map((x: any) => ({ ...x, amount: Number(x.amount) })), bs: bs.map((x: any) => ({ ...x, amount: Number(x.amount) })), earnings, cash, funds };
}

/** Merge per-company rows by account code into one row per code: a column per company and a total. */
function merge(ids: string[], per: Record<string, { code: string; name: string; type: string; amount: number }[]>, types: string[]) {
  const byCode = new Map<string, { code: string; name: string; type: string; byCompany: Money; total: number }>();
  for (const id of ids) {
    for (const r of per[id] ?? []) {
      if (!types.includes(r.type)) continue;
      const row = byCode.get(r.code) ?? { code: r.code, name: r.name, type: r.type, byCompany: {}, total: 0 };
      row.byCompany[id] = (row.byCompany[id] ?? 0) + r.amount;
      row.total += r.amount;
      byCode.set(r.code, row);
    }
  }
  const rows = [...byCode.values()].sort((a, b) => a.code.localeCompare(b.code));
  const totals: Money = {};
  for (const id of ids) totals[id] = rows.reduce((t, r) => t + (r.byCompany[id] ?? 0), 0);
  return { rows, totals: { byCompany: totals, total: rows.reduce((t, r) => t + r.total, 0) } };
}

export function groupRoutes(r: Routes, db: Db) {
  r.rawGet('/api/group/report', 'reports.read', async (auth, req) => {
    const q = parse(Range, req.query);
    const to = q.to ?? today();
    const from = q.from ?? `${to.slice(0, 4)}-01-01`;
    if (from > to) throw bad('The start date is after the end date');

    const mine = await asAdmin(db, (qq) =>
      qq(`select m.company_id, m.role, m.can_access_payroll, c.name, c.trn from memberships m join companies c on c.id = m.company_id
           where m.user_id = $1 and m.is_active order by c.name`, [auth.userId]));

    const included: { id: string; name: string; trn: string | null }[] = [];
    const excluded: { id: string; name: string; reason: string }[] = [];
    const per: Record<string, CompanyFigures> = {};
    for (const m of mine) {
      const perms = permsFor(m.role as Role, !!m.canAccessPayroll);
      if (!perms.has('reports.read')) { excluded.push({ id: m.companyId, name: m.name, reason: 'You do not have report access in this company' }); continue; }
      per[m.companyId] = await inCompany(db, { ...auth, companyId: m.companyId, role: m.role as Role, canAccessPayroll: !!m.canAccessPayroll, perms }, (c) => figures(c, from, to));
      included.push({ id: m.companyId, name: m.name, trn: m.trn ?? null });
    }
    const ids = included.map((c) => c.id);

    const revenue = merge(ids, Object.fromEntries(ids.map((i) => [i, per[i].pl])), ['Revenue']);
    const expenses = merge(ids, Object.fromEntries(ids.map((i) => [i, per[i].pl])), ['Expense']);
    const net: Money = Object.fromEntries(ids.map((i) => [i, revenue.totals.byCompany[i] - expenses.totals.byCompany[i]]));

    const assets = merge(ids, Object.fromEntries(ids.map((i) => [i, per[i].bs])), ['Asset']);
    const liabilities = merge(ids, Object.fromEntries(ids.map((i) => [i, per[i].bs])), ['Liability']);
    const equity = merge(ids, Object.fromEntries(ids.map((i) => [i, per[i].bs])), ['Equity']);
    const earnings: Money = Object.fromEntries(ids.map((i) => [i, per[i].earnings]));

    // Intercompany: what one company says it is owed (1175) should equal what the other says it owes (2300). The matching part is
    // removed from the combined totals; any difference is reported, not hidden.
    const dueFrom = assets.rows.find((x) => x.code === '1175')?.total ?? 0;
    const dueTo = liabilities.rows.find((x) => x.code === '2300')?.total ?? 0;
    const eliminated = Math.max(0, Math.min(dueFrom, dueTo));
    const totalAssets = assets.totals.total, totalLiab = liabilities.totals.total, totalEquity = equity.totals.total + Object.values(earnings).reduce((t, v) => t + v, 0);

    const cash = ids.flatMap((id) => per[id].cash.map((a) => ({ companyId: id, ...a })));
    const cashTotals = {
      opening: cash.reduce((t, a) => t + a.opening, 0), inflow: cash.reduce((t, a) => t + a.inflow, 0),
      outflow: cash.reduce((t, a) => t + a.outflow, 0), closing: cash.reduce((t, a) => t + a.closing, 0),
      byCompany: Object.fromEntries(ids.map((id) => [id, cash.filter((a) => a.companyId === id).reduce((t, a) => t + a.closing, 0)])) as Money,
    };
    const petty = ids.flatMap((id) => per[id].funds.map((f) => ({ companyId: id, ...f })));

    return {
      from, to, companies: included, excluded,
      profitLoss: { revenue, expenses, net: { byCompany: net, total: Object.values(net).reduce((t, v) => t + v, 0) } },
      balanceSheet: {
        assets, liabilities, equity, earnings: { byCompany: earnings, total: Object.values(earnings).reduce((t, v) => t + v, 0) },
        totals: { assets: totalAssets, liabilities: totalLiab, equity: totalEquity, check: totalAssets - totalLiab - totalEquity },
        intercompany: { dueFrom, dueTo, eliminated, mismatch: dueFrom - dueTo, assetsAfter: totalAssets - eliminated, liabilitiesAfter: totalLiab - eliminated },
      },
      cash: { accounts: cash, totals: cashTotals },
      petty: { funds: petty, totalBalance: petty.reduce((t, f) => t + f.balance, 0), totalFloat: petty.reduce((t, f) => t + f.float, 0) },
      notes: [
        'Management view only. VAT is filed separately by each company (each has its own TRN): use each company\'s own VAT return.',
        'Sales or costs between the two companies are not removed from the profit and loss unless they were posted to the "Due from / Due to Related Company" accounts.',
      ],
    };
  });
}
