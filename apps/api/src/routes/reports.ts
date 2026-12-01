import { z } from 'zod';
import { notFound, parse, type Ctx } from '../context';
import type { Routes } from '../http';
import { today } from '../ledger';
import { isoDate, uuid } from '../schemas';

const Range = z.object({ from: isoDate.optional(), to: isoDate.optional(), asOf: isoDate.optional(), projectId: uuid.optional(), accountId: uuid.optional(), side: z.enum(['ar', 'ap', 'sales', 'purchases']).optional() });
const yearStart = (d: string) => `${d.slice(0, 4)}-01-01`;

async function roleAccount(c: Ctx, role: string): Promise<string | null> {
  return (await c.q('select account_id from account_mappings where role = $1', [role]))[0]?.accountId ?? null;
}

const SALES = `('INV','CN')`;
const PURCHASES = `('PINV','DN','EXP')`;

export function reportRoutes(r: Routes) {
  // ---------------------------------------------------------------- trial balance
  r.get('/api/reports/trial-balance', 'reports.read', async (c, req) => {
    const { asOf = today() } = parse(Range, req.query);
    const fy = yearStart(asOf);
    // Balance-sheet accounts accumulate for ever; revenue and expense accounts show THIS financial year only.
    // Profit from earlier years is carried to Retained earnings, so the trial balance, P&L and balance sheet always agree.
    const rows = await c.q(
      `select a.id as account_id, a.code, a.name, a.type, sum(l.debit) as dr, sum(l.credit) as cr
         from journal_lines l join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id
        where e.entry_date <= $1 and (a.type not in ('Revenue','Expense') or e.entry_date >= $2)
        group by a.id, a.code, a.name, a.type order by a.code`,
      [asOf, fy],
    );
    const prior = Number((await c.q(
      `select coalesce(sum(l.credit - l.debit),0) as p from journal_lines l join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id
        where a.type in ('Revenue','Expense') and e.entry_date < $1`, [fy]))[0].p);
    const net = new Map<string, { accountId: string; code: string; name: string; type: string; net: number }>(rows.map((x) => [x.accountId, { accountId: x.accountId, code: x.code, name: x.name, type: x.type, net: x.dr - x.cr }]));
    if (prior !== 0) {
      const reId = await roleAccount(c, 'retainedEarnings');
      const re = reId ? (await c.q('select id, code, name, type from accounts where id = $1', [reId]))[0] : null;
      if (re) {
        const cur = net.get(re.id) ?? { accountId: re.id, code: re.code, name: re.name, type: re.type, net: 0 };
        cur.net -= prior; // a prior-year profit is a credit
        net.set(re.id, cur);
      }
    }
    const out = [...net.values()].filter((x) => x.net !== 0).sort((a, b) => a.code.localeCompare(b.code))
      .map((x) => ({ accountId: x.accountId, code: x.code, name: x.name, type: x.type, debit: Math.max(0, x.net), credit: Math.max(0, -x.net) }));
    const debit = out.reduce((t, x) => t + x.debit, 0);
    const credit = out.reduce((t, x) => t + x.credit, 0);
    return { asOf, financialYearStart: fy, retainedFromPriorYears: prior, rows: out, debit, credit, balanced: debit === credit };
  });

  // ---------------------------------------------------------------- profit & loss
  r.get('/api/reports/profit-loss', 'reports.read', async (c, req) => {
    const q = parse(Range, req.query);
    const to = q.to ?? today();
    const from = q.from ?? yearStart(to);
    const rows = await c.q(
      `select a.id as account_id, a.code, a.name, a.type, sum(l.debit) as dr, sum(l.credit) as cr
         from journal_lines l join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id
        where a.type in ('Revenue','Expense') and e.entry_date between $1 and $2 and ($3::uuid is null or l.project_id = $3)
        group by a.id, a.code, a.name, a.type order by a.code`,
      [from, to, q.projectId ?? null],
    );
    const section = (x: any) => (x.type === 'Revenue' ? 'revenue' : x.code.startsWith('5') ? 'direct' : x.code.startsWith('65') ? 'vehicle' : 'overhead');
    const sections: Record<string, { code: string; name: string; amount: number; accountId: string }[]> = { revenue: [], direct: [], overhead: [], vehicle: [] };
    for (const x of rows) {
      const amount = x.type === 'Revenue' ? x.cr - x.dr : x.dr - x.cr;
      if (amount !== 0) sections[section(x)].push({ accountId: x.accountId, code: x.code, name: x.name, amount });
    }
    const sum = (k: string) => sections[k].reduce((t, x) => t + x.amount, 0);
    const revenue = sum('revenue'), direct = sum('direct'), overhead = sum('overhead'), vehicle = sum('vehicle');
    return {
      from, to, projectId: q.projectId ?? null, ...sections, totals: { revenue, direct, grossProfit: revenue - direct, overhead, vehicle, netProfit: revenue - direct - overhead - vehicle },
    };
  });

  // ---------------------------------------------------------------- balance sheet
  r.get('/api/reports/balance-sheet', 'reports.read', async (c, req) => {
    const { asOf = today() } = parse(Range, req.query);
    const fy = yearStart(asOf);
    const rows = await c.q(
      `select a.id as account_id, a.code, a.name, a.type, sum(l.debit) as dr, sum(l.credit) as cr
         from journal_lines l join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id
        where e.entry_date <= $1 and a.type in ('Asset','Liability','Equity') group by a.id, a.code, a.name, a.type order by a.code`,
      [asOf],
    );
    const pl = await c.q(
      `select sum(case when e.entry_date < $2 then l.credit - l.debit else 0 end) as prior, sum(case when e.entry_date >= $2 then l.credit - l.debit else 0 end) as current
         from journal_lines l join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id
        where a.type in ('Revenue','Expense') and e.entry_date <= $1`,
      [asOf, fy],
    );
    const natural = (x: any) => (x.type === 'Asset' ? x.dr - x.cr : x.cr - x.dr);
    const pick = (t: string) => rows.filter((x) => x.type === t).map((x) => ({ accountId: x.accountId, code: x.code, name: x.name, amount: natural(x) })).filter((x) => x.amount !== 0);
    const assets = pick('Asset'), liabilities = pick('Liability'), equity = pick('Equity');
    const prior = Number(pl[0].prior ?? 0), current = Number(pl[0].current ?? 0);
    const tot = (a: { amount: number }[]) => a.reduce((t, x) => t + x.amount, 0);
    const totalAssets = tot(assets), totalLiabilities = tot(liabilities);
    const totalEquity = tot(equity) + prior + current;
    return {
      asOf, financialYearStart: fy, assets, liabilities, equity,
      retainedEarningsPriorYears: prior, currentYearProfit: current,
      totals: { assets: totalAssets, liabilities: totalLiabilities, equity: totalEquity, liabilitiesAndEquity: totalLiabilities + totalEquity },
      balanced: totalAssets === totalLiabilities + totalEquity,
    };
  });

  // ---------------------------------------------------------------- general ledger
  r.get('/api/reports/general-ledger', 'reports.read', async (c, req) => {
    const q = parse(Range, req.query);
    if (!q.accountId) throw notFound('Choose an account');
    const to = q.to ?? today();
    const from = q.from ?? yearStart(to);
    const acc = (await c.q('select id, code, name, type from accounts where id = $1', [q.accountId]))[0];
    if (!acc) throw notFound('Account not found');
    const debitNature = acc.type === 'Asset' || acc.type === 'Expense';
    // revenue/expense accounts start from zero at the beginning of each financial year (their prior-year result sits in retained earnings)
    const plAccount = acc.type === 'Revenue' || acc.type === 'Expense';
    const opening = (await c.q(
      `select coalesce(sum(l.debit - l.credit),0) as b from journal_lines l join journal_entries e on e.id = l.entry_id
        where l.account_id = $1 and e.entry_date < $2 and ($3::boolean is false or e.entry_date >= $4)`,
      [q.accountId, from, plAccount, yearStart(from)],
    ))[0].b;
    const lines = await c.q(
      `select e.id as entry_id, e.entry_date as date, e.voucher_no, e.type, coalesce(l.narration, e.narration) as narration, e.reference,
              l.debit, l.credit, p.name as party_name, pr.code as project_code, v.plate as vehicle
         from journal_lines l join journal_entries e on e.id = l.entry_id
         left join parties p on p.id = l.party_id left join projects pr on pr.id = l.project_id left join vehicles v on v.id = l.vehicle_id
        where l.account_id = $1 and e.entry_date between $2 and $3
        order by e.entry_date, e.posted_at, e.voucher_no, l.id`,
      [q.accountId, from, to],
    );
    // Without payroll access, payroll entries collapse to ONE line per entry (no per-project/per-person split)
    let shown = lines;
    if (!c.perms.has('payroll.access')) {
      const merged: any[] = [];
      for (const x of lines) {
        if (x.type !== 'PAY' && x.type !== 'EOSB') { merged.push(x); continue; }
        const prev = merged.find((m) => m.entryId === x.entryId);
        if (prev) { prev.debit += x.debit; prev.credit += x.credit; } else merged.push({ ...x, narration: x.type === 'EOSB' ? 'End-of-service provision' : x.narration, projectCode: null, partyName: null });
      }
      shown = merged;
    }
    let bal = opening;
    const out = shown.map((x) => ({ ...x, balance: (bal += x.debit - x.credit) * (debitNature ? 1 : -1) }));
    return { account: acc, from, to, opening: opening * (debitNature ? 1 : -1), closing: bal * (debitNature ? 1 : -1), rows: out };
  });

  // ---------------------------------------------------------------- AR / AP aging
  r.get('/api/reports/aging', 'reports.read', async (c, req) => {
    const q = parse(Range, req.query);
    const side = q.side === 'ap' ? 'ap' : 'ar';
    const asOf = q.asOf ?? today();
    const docs = side === 'ar'
      ? await c.q(
          `select d.customer_id as party_id, p.name as party_name, d.id, d.doc_no, d.doc_date, d.due_date, d.gross - coalesce((select sum(a.amount) from allocations a where a.sales_doc_id = d.id and a.effective_date <= $1),0) as open
             from sales_docs d join parties p on p.id = d.customer_id where d.kind = 'TAX_INVOICE' and d.status = 'posted' and d.doc_date <= $1`, [asOf])
      : await c.q(
          `select d.supplier_id as party_id, p.name as party_name, d.id, d.doc_no, d.doc_date, d.due_date, d.gross - coalesce((select sum(a.amount) from allocations a where a.purchase_doc_id = d.id and a.effective_date <= $1),0) as open
             from purchase_docs d join parties p on p.id = d.supplier_id where d.kind = 'BILL' and d.status = 'posted' and d.doc_date <= $1`, [asOf]);
    // money received/paid or credits issued that are not yet applied to an invoice sit "on account"
    const unapplied = side === 'ar'
      ? await c.q(
          `select s.party_id, p.name as party_name, s.amount - coalesce((select sum(a.amount) from allocations a where a.settlement_id = s.id and a.effective_date <= $1),0) as open from settlements s join parties p on p.id = s.party_id where s.kind = 'receipt' and s.status = 'posted' and s.settle_date <= $1
           union all
           select d.customer_id, p.name, d.gross - coalesce((select sum(a.amount) from allocations a where (a.credit_doc_id = d.id or a.sales_doc_id = d.id) and a.effective_date <= $1),0) from sales_docs d join parties p on p.id = d.customer_id where d.kind = 'CREDIT_NOTE' and d.status = 'posted' and d.doc_date <= $1`, [asOf])
      : await c.q(
          `select s.party_id, p.name as party_name, s.amount - coalesce((select sum(a.amount) from allocations a where a.settlement_id = s.id and a.effective_date <= $1),0) as open from settlements s join parties p on p.id = s.party_id where s.kind = 'payment' and s.status = 'posted' and s.settle_date <= $1
           union all
           select d.supplier_id, p.name, d.gross - coalesce((select sum(a.amount) from allocations a where a.debit_doc_id = d.id and a.effective_date <= $1),0) from purchase_docs d join parties p on p.id = d.supplier_id where d.kind = 'DEBIT_NOTE' and d.status = 'posted' and d.doc_date <= $1`, [asOf]);
    const day = 86400_000;
    const buckets = ['current', 'd1_30', 'd31_60', 'd61_90', 'd90plus'] as const;
    const byParty = new Map<string, any>();
    const row = (id: string, name: string) => {
      if (!byParty.has(id)) byParty.set(id, { partyId: id, partyName: name, current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90plus: 0, onAccount: 0, total: 0, invoices: [] as any[] });
      return byParty.get(id);
    };
    for (const d of docs) {
      if (d.open <= 0) continue;
      const late = Math.floor((new Date(asOf).getTime() - new Date(d.dueDate ?? d.docDate).getTime()) / day);
      const b = late <= 0 ? 'current' : late <= 30 ? 'd1_30' : late <= 60 ? 'd31_60' : late <= 90 ? 'd61_90' : 'd90plus';
      const x = row(d.partyId, d.partyName);
      x[b] += d.open;
      x.total += d.open;
      x.invoices.push({ id: d.id, docNo: d.docNo, docDate: d.docDate, dueDate: d.dueDate, open: d.open, daysLate: Math.max(0, late) });
    }
    for (const u of unapplied) {
      if (u.open <= 0) continue;
      const x = row(u.partyId, u.partyName);
      x.onAccount -= u.open;
      x.total -= u.open;
    }
    const rows = [...byParty.values()].filter((x) => x.total !== 0 || x.invoices.length).sort((a, b) => b.total - a.total);
    const totals = Object.fromEntries([...buckets, 'onAccount', 'total'].map((k) => [k, rows.reduce((t, x) => t + x[k], 0)]));
    return { side, asOf, rows, totals };
  });

  // ---------------------------------------------------------------- cash movements (bank + cash accounts)
  r.get('/api/reports/cash-movements', 'reports.read', async (c, req) => {
    const q = parse(Range, req.query);
    const to = q.to ?? today();
    const from = q.from ?? yearStart(to);
    const accounts = await c.q('select id, code, name from accounts where is_bank order by code');
    const out = [];
    for (const a of accounts) {
      const opening = (await c.q(`select coalesce(sum(l.debit - l.credit),0) as b from journal_lines l join journal_entries e on e.id = l.entry_id where l.account_id = $1 and e.entry_date < $2`, [a.id, from]))[0].b;
      const mv = await c.q(
        `select e.type, sum(l.debit) as inflow, sum(l.credit) as outflow from journal_lines l join journal_entries e on e.id = l.entry_id
          where l.account_id = $1 and e.entry_date between $2 and $3 group by e.type order by e.type`, [a.id, from, to]);
      const inflow = mv.reduce((t, x) => t + x.inflow, 0), outflow = mv.reduce((t, x) => t + x.outflow, 0);
      out.push({ accountId: a.id, code: a.code, name: a.name, opening, movements: mv, inflow, outflow, closing: opening + inflow - outflow });
    }
    const labels: Record<string, string> = { RV: 'Customer receipts', PV: 'Supplier payments', EXP: 'Direct expenses', PAY: 'Payroll', RF: 'Customer refunds', PCT: 'Petty cash top-ups', PCC: 'Petty cash count differences', VATS: 'VAT paid to the FTA', JV: 'Journals', OB: 'Opening balances', REV: 'Reversals', INV: 'Sales', PINV: 'Purchases', CN: 'Credit notes', DN: 'Debit notes' };
    return { from, to, labels, accounts: out, totals: { opening: out.reduce((t, x) => t + x.opening, 0), inflow: out.reduce((t, x) => t + x.inflow, 0), outflow: out.reduce((t, x) => t + x.outflow, 0), closing: out.reduce((t, x) => t + x.closing, 0) } };
  });

  // ---------------------------------------------------------------- VAT return working paper (VAT 201)
  r.get('/api/reports/vat-return', 'reports.read', async (c, req) => {
    const q = parse(Range, req.query);
    const to = q.to ?? today();
    const from = q.from ?? `${to.slice(0, 7)}-01`;
    const rcIn = await roleAccount(c, 'vatReverseInput');
    const rows = await c.q(
      `select t.id as tax_code_id, t.code, t.name, t.treatment, t.vat_box, t.vat_box_purchase,
              case when e.type in ${SALES} then 'sales' else 'purchases' end as side,
              sum(case when l.role = 'net' then coalesce(l.tax_base,0) * (case when (case when e.type in ${SALES} then l.credit - l.debit else l.debit - l.credit end) < 0 then -1 else 1 end) else 0 end) as base,
              sum(case when l.role = 'vat' and (e.type in ${SALES} or t.treatment <> 'reverse-charge' or l.account_id = $3) then (case when e.type in ${SALES} then l.credit - l.debit else l.debit - l.credit end) else 0 end) as vat
         from journal_lines l join journal_entries e on e.id = l.entry_id join tax_codes t on t.id = l.tax_code_id
        where e.entry_date between $1 and $2 and (e.type in ${SALES} or e.type in ${PURCHASES})
        group by t.id, t.code, t.name, t.treatment, t.vat_box, t.vat_box_purchase, side order by side, t.code`,
      [from, to, rcIn],
    );
    const VATABLE = ['standard', 'reverse-charge', 'blocked'];
    const shape = (side: string) => rows.filter((x) => x.side === side).map((x) => ({
      taxCodeId: x.taxCodeId, code: x.code, name: x.name, treatment: x.treatment, box: (side === 'sales' ? x.vatBox : x.vatBoxPurchase) ?? null, salesBox: x.vatBox ?? null, base: x.base, vat: x.vat,
    }));
    const sales = shape('sales'), purchases = shape('purchases');
    const sum = (a: any[], k: string) => a.reduce((t, x) => t + x[k], 0);
    const outputVat = sum(sales.filter((x) => VATABLE.includes(x.treatment)), 'vat');
    const rcVat = sum(purchases.filter((x) => x.treatment === 'reverse-charge'), 'vat');
    const inputVat = sum(purchases.filter((x) => x.treatment === 'standard'), 'vat');
    const boxes = new Map<string, { box: string; base: number; vat: number }>();
    const addBox = (side: string, box: string | null, base: number, vat: number) => {
      if (!box) return;
      const k = `${side}:${box}`;
      const b = boxes.get(k) ?? { box: k, base: 0, vat: 0 };
      b.base += base; b.vat += vat; boxes.set(k, b);
    };
    for (const x of sales) addBox('sales', x.box, x.base, x.vat);
    for (const x of purchases) {
      addBox('purchases', x.box, x.base, x.vat);
      // reverse charge is reported on BOTH sides of the return: as a supply received (output) and as recoverable input
      if (x.treatment === 'reverse-charge') addBox('sales', x.salesBox, x.base, x.vat);
    }
    // tie-out to the general ledger VAT accounts for the same period (settlement and opening entries are not "activity")
    const mapAcc = async (role: string) => (await roleAccount(c, role));
    const mv = async (accountId: string | null, creditNature: boolean) =>
      accountId ? (await c.q(`select coalesce(sum(l.credit - l.debit),0) as b from journal_lines l join journal_entries e on e.id = l.entry_id where l.account_id = $1 and e.entry_date between $2 and $3 and e.type not in ('VATS','OB')`, [accountId, from, to]))[0].b * (creditNature ? 1 : -1) : 0;
    const glOutput = await mv(await mapAcc('vatOutput'), true);
    const glInput = await mv(await mapAcc('vatInput'), false);
    const glRcOut = await mv(await mapAcc('vatReverseOutput'), true);
    const glRcIn = await mv(await mapAcc('vatReverseInput'), false);
    return {
      from, to,
      note: 'Box numbers come from each tax code and must be verified against the current FTA VAT 201 form before filing.',
      sales: { vatable: sales.filter((x) => VATABLE.includes(x.treatment)), nonVat: sales.filter((x) => !VATABLE.includes(x.treatment)) },
      purchases: { vatable: purchases.filter((x) => VATABLE.includes(x.treatment)), nonVat: purchases.filter((x) => !VATABLE.includes(x.treatment)) },
      boxes: [...boxes.values()],
      totals: { outputVat, reverseChargeVat: rcVat, inputVat, totalOutputTax: outputVat + rcVat, totalInputTax: inputVat + rcVat, netPayable: outputVat + rcVat - (inputVat + rcVat) },
      ledger: { vatOutput: glOutput, vatInput: glInput, reverseChargeOutput: glRcOut, reverseChargeInput: glRcIn },
      reconciliation: { outputDifference: outputVat - glOutput, inputDifference: inputVat - glInput, reverseChargeDifference: rcVat - glRcOut },
    };
  });

  // ---------------------------------------------------------------- VAT registers (entry-level detail)
  // Built from the SAME journal lines as the return, so a document voided in a later period shows as a negative line there
  // and the register always agrees with the return.
  r.get('/api/reports/vat-register', 'reports.read', async (c, req) => {
    const q = parse(Range, req.query);
    const to = q.to ?? today();
    const from = q.from ?? `${to.slice(0, 7)}-01`;
    const side = q.side === 'purchases' ? 'purchases' : 'sales';
    const rcIn = await roleAccount(c, 'vatReverseInput');
    const signed = side === 'sales' ? 'l.credit - l.debit' : 'l.debit - l.credit';
    const calc = `sum(case when l.role = 'net' then coalesce(l.tax_base,0) * (case when (${signed}) < 0 then -1 else 1 end) else 0 end) as net,
                  sum(case when l.role = 'vat' and (${side === 'sales' ? 'true' : "t.treatment <> 'reverse-charge' or l.account_id = $3"}) then (${signed}) else 0 end) as vat`;
    const rows = side === 'sales'
      ? await c.q(
          `select e.id as entry_id, sd.id as doc_id, coalesce(sd.doc_no, e.voucher_no) as doc_no, e.voucher_no, e.entry_date as date, e.type, sd.kind, (e.reverses_id is not null) as is_void,
                  p.name as party, p.trn as party_trn, t.code as tax_code, t.treatment, e.narration as description, ${calc}
             from journal_lines l join journal_entries e on e.id = l.entry_id join tax_codes t on t.id = l.tax_code_id
             left join sales_docs sd on sd.id = e.source_id and e.source_type in ('sales_doc','sales_doc_void')
             left join parties p on p.id = sd.customer_id
            where e.entry_date between $1 and $2 and e.type in ${SALES} and ($3::uuid is null or true)
            group by e.id, sd.id, sd.doc_no, e.voucher_no, e.entry_date, e.type, sd.kind, e.reverses_id, p.name, p.trn, t.code, t.treatment, e.narration
            order by e.entry_date, e.voucher_no, t.code`, [from, to, rcIn])
      : await c.q(
          `select e.id as entry_id, pd.id as doc_id, coalesce(pd.doc_no, e.voucher_no) as doc_no, e.voucher_no, e.entry_date as date, e.type, pd.kind, (e.reverses_id is not null) as is_void,
                  coalesce(p.name, pd.payee) as party, coalesce(pd.supplier_trn, p.trn) as party_trn, pd.supplier_invoice_no, t.code as tax_code, t.treatment, e.narration as description, ${calc}
             from journal_lines l join journal_entries e on e.id = l.entry_id join tax_codes t on t.id = l.tax_code_id
             left join purchase_docs pd on pd.id = e.source_id and e.source_type in ('purchase_doc','purchase_doc_void')
             left join parties p on p.id = pd.supplier_id
            where e.entry_date between $1 and $2 and e.type in ${PURCHASES}
            group by e.id, pd.id, pd.doc_no, e.voucher_no, e.entry_date, e.type, pd.kind, e.reverses_id, p.name, pd.payee, pd.supplier_trn, p.trn, pd.supplier_invoice_no, t.code, t.treatment, e.narration
            order by e.entry_date, e.voucher_no, t.code`, [from, to, rcIn]);
    const rc = rows.filter((x) => x.treatment === 'reverse-charge');
    return {
      side, from, to, rows,
      // `vat` here is exactly what the VAT return shows: output VAT for sales; recoverable (standard) input VAT for purchases.
      totals: { net: rows.reduce((t, x) => t + x.net, 0), vat: rows.filter((x) => x.treatment !== 'reverse-charge').reduce((t, x) => t + x.vat, 0), reverseChargeVat: rc.reduce((t, x) => t + x.vat, 0) },
    };
  });
  // ---------------------------------------------------------------- NON-VAT register (kept apart from VAT)
  r.get('/api/reports/non-vat', 'reports.read', async (c, req) => {
    const q = parse(Range, req.query);
    const to = q.to ?? today();
    const from = q.from ?? yearStart(to);
    const treatments = `('oos','unregistered','disbursement','exempt','zero')`;
    const income = await c.q(
      `select d.doc_no, d.doc_date as date, p.name as party, t.code as tax_code, t.treatment, l.description, (case when d.kind = 'CREDIT_NOTE' then -1 else 1 end) * l.net as amount
         from sales_doc_lines l join sales_docs d on d.id = l.doc_id join parties p on p.id = d.customer_id join tax_codes t on t.id = l.tax_code_id
        where d.status = 'posted' and d.doc_date between $1 and $2 and t.treatment in ${treatments} order by d.doc_date, d.doc_no`, [from, to]);
    const expenses = await c.q(
      `select d.doc_no, d.doc_date as date, coalesce(p.name, d.payee) as party, coalesce(d.supplier_trn, p.trn) as party_trn, t.code as tax_code, t.treatment, l.description,
              (case when d.kind = 'DEBIT_NOTE' then -1 else 1 end) * l.net as amount,
              (t.treatment in ('unregistered','oos') and coalesce(d.supplier_trn, p.trn) is not null) as review
         from purchase_doc_lines l join purchase_docs d on d.id = l.doc_id left join parties p on p.id = d.supplier_id join tax_codes t on t.id = l.tax_code_id
        where d.status = 'posted' and d.doc_date between $1 and $2 and t.treatment in ${treatments} order by d.doc_date, d.doc_no`, [from, to]);
    const byTreatment = (rows: any[]) => {
      const m = new Map<string, number>();
      for (const x of rows) m.set(x.treatment, (m.get(x.treatment) ?? 0) + x.amount);
      return [...m.entries()].map(([treatment, amount]) => ({ treatment, amount }));
    };
    return {
      from, to, income, expenses, incomeByTreatment: byTreatment(income), expensesByTreatment: byTreatment(expenses),
      totals: { income: income.reduce((t, x) => t + x.amount, 0), expenses: expenses.reduce((t, x) => t + x.amount, 0) },
      needsReview: expenses.filter((x) => x.review),
      unregisteredSuppliers: expenses.filter((x) => x.treatment === 'unregistered'),
    };
  });

  // ---------------------------------------------------------------- disbursement recovery (paid on clients' behalf, not yet re-billed)
  r.get('/api/reports/disbursements', 'reports.read', async (c, req) => {
    const q = parse(Range, req.query);
    const asOf = q.asOf ?? today();
    const clearing = await roleAccount(c, 'disbursementClearing');
    const rows = await c.q(
      `select l.project_id, pr.code as project_code, pr.name as project_name, sum(l.debit) as paid, sum(l.credit) as recovered, sum(l.debit - l.credit) as unrecovered
         from journal_lines l join journal_entries e on e.id = l.entry_id left join projects pr on pr.id = l.project_id
        where l.account_id = $1 and e.entry_date <= $2 group by l.project_id, pr.code, pr.name having sum(l.debit - l.credit) <> 0 or sum(l.debit) > 0 order by pr.code nulls last`,
      [clearing, asOf],
    );
    return { asOf, rows, totals: { paid: rows.reduce((t, x) => t + x.paid, 0), recovered: rows.reduce((t, x) => t + x.recovered, 0), unrecovered: rows.reduce((t, x) => t + x.unrecovered, 0) } };
  });

  // ---------------------------------------------------------------- project profitability
  r.get('/api/reports/projects', 'reports.read', async (c, req) => {
    const q = parse(Range, req.query);
    const to = q.to ?? today();
    const from = q.from ?? '2000-01-01';
    const rows = await c.q(
      `select p.id, p.code, p.name, p.status, p.contract_value, pa.name as client,
              coalesce(sum(case when a.type = 'Revenue' then l.credit - l.debit else 0 end),0) as revenue,
              coalesce(sum(case when a.type = 'Expense' and a.code like '5%' then l.debit - l.credit else 0 end),0) as direct_cost,
              coalesce(sum(case when a.type = 'Expense' and a.code not like '5%' then l.debit - l.credit else 0 end),0) as other_cost
         from projects p left join parties pa on pa.id = p.client_id
         left join journal_lines l on l.project_id = p.id and exists (select 1 from journal_entries e where e.id = l.entry_id and e.entry_date between $1 and $2)
         left join accounts a on a.id = l.account_id
        group by p.id, p.code, p.name, p.status, p.contract_value, pa.name order by p.code`, [from, to]);
    const billing = await c.q(
      `select d.project_id, sum(d.gross) as billed, sum(d.gross - coalesce((select sum(x.amount) from allocations x where x.sales_doc_id = d.id),0)) as outstanding
         from sales_docs d where d.kind = 'TAX_INVOICE' and d.status = 'posted' and d.project_id is not null group by d.project_id`);
    const bm = new Map(billing.map((b) => [b.projectId, b]));
    const out = rows.map((p) => {
      const cost = p.directCost + p.otherCost;
      const b = bm.get(p.id);
      return { ...p, totalCost: cost, profit: p.revenue - cost, marginPct: p.revenue > 0 ? Math.round(((p.revenue - cost) / p.revenue) * 1000) / 10 : null, billed: b?.billed ?? 0, outstanding: b?.outstanding ?? 0,
        contractRemaining: p.contractValue ? p.contractValue - p.revenue : null };
    });
    return { from, to, rows: out };
  });

  // ---------------------------------------------------------------- dashboard (returns only what the caller may see)
  r.get('/api/dashboard', 'any', async (c) => {
    const t = today();
    const out: Record<string, unknown> = { asOf: t };
    out.drafts = (await c.q(`select (select count(*) from sales_docs where status = 'draft' and kind <> 'PROFORMA') + (select count(*) from purchase_docs where status = 'draft') as n`))[0].n;
    if (c.perms.has('sales.read')) {
      const ar = (await c.q(`select coalesce(sum(d.gross - coalesce((select sum(a.amount) from allocations a where a.sales_doc_id = d.id),0)),0) as open,
                                    coalesce(sum(case when d.due_date < $1 then d.gross - coalesce((select sum(a.amount) from allocations a where a.sales_doc_id = d.id),0) else 0 end),0) as overdue
                               from sales_docs d where d.kind = 'TAX_INVOICE' and d.status = 'posted'`, [t]))[0];
      out.receivable = Number(ar.open);
      out.overdueReceivable = Number(ar.overdue);
      out.proformasOpen = (await c.q(`select count(*) as n from sales_docs where kind = 'PROFORMA' and status in ('draft','sent')`))[0].n;
    }
    if (c.perms.has('purchases.read')) {
      out.payable = Number((await c.q(`select coalesce(sum(d.gross - coalesce((select sum(a.amount) from allocations a where a.purchase_doc_id = d.id),0)),0) as open from purchase_docs d where d.kind = 'BILL' and d.status = 'posted'`))[0].open);
    }
    if (c.perms.has('reports.read')) {
      const ys = yearStart(t), ms = `${t.slice(0, 7)}-01`;
      const pl = (await c.q(
        `select coalesce(sum(case when a.type = 'Revenue' and e.entry_date >= $2 then l.credit - l.debit else 0 end),0) as revenue_ytd,
                coalesce(sum(case when a.type = 'Expense' and e.entry_date >= $2 then l.debit - l.credit else 0 end),0) as expense_ytd,
                coalesce(sum(case when a.type = 'Revenue' and e.entry_date >= $3 then l.credit - l.debit else 0 end),0) as revenue_mtd,
                coalesce(sum(case when a.type = 'Expense' and e.entry_date >= $3 then l.debit - l.credit else 0 end),0) as expense_mtd
           from journal_lines l join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id where e.entry_date <= $1 and a.type in ('Revenue','Expense')`, [t, ys, ms]))[0];
      Object.assign(out, { revenueYtd: pl.revenueYtd, expenseYtd: pl.expenseYtd, profitYtd: pl.revenueYtd - pl.expenseYtd, revenueMtd: pl.revenueMtd, expenseMtd: pl.expenseMtd });
      out.bank = (await c.q(`select a.id, a.code, a.name, coalesce(sum(l.debit - l.credit),0) as balance from accounts a left join journal_lines l on l.account_id = a.id where a.is_bank group by a.id, a.code, a.name order by a.code`));
      const vo = await roleAccount(c, 'vatOutput'), vi = await roleAccount(c, 'vatInput');
      const vat = (await c.q(`select coalesce(sum(case when account_id = $1 then credit - debit else 0 end),0) - coalesce(sum(case when account_id = $2 then debit - credit else 0 end),0) as net from journal_lines where account_id in ($1,$2)`, [vo, vi]))[0].net;
      out.vatPosition = Number(vat);
      out.topProjects = (await c.q(
        `select p.id, p.code, p.name, coalesce(sum(case when a.type = 'Revenue' then l.credit - l.debit else 0 end),0) as revenue, coalesce(sum(case when a.type = 'Expense' then l.debit - l.credit else 0 end),0) as cost
           from projects p join journal_lines l on l.project_id = p.id join accounts a on a.id = l.account_id where p.status = 'active' group by p.id, p.code, p.name order by revenue desc limit 5`));
    }
    if (c.perms.has('vehicles.read')) {
      out.vehicleAlerts = (await c.q(
        `select count(*) as n from vehicles where status <> 'sold' and (mulkiya_expiry <= $1::date + 30 or insurance_expiry <= $1::date + 30)`, [t]))[0].n;
    }
    return out;
  });
}
