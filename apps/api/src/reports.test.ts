import { today as dubaiToday } from './ledger';
import { beforeAll, describe, expect, it } from 'vitest';
import { makeKit, type Kit } from './testkit';

let k: Kit;
let admin: string;
const acc: Record<string, string> = {};
const tax: Record<string, string> = {};
const ids: Record<string, string> = {};
const today = dubaiToday(); // the same Dubai-time date the server uses (UTC differs from midnight to 4 am)
const call = (m: string, u: string, cookie = admin, body?: unknown) => k.call(m, u, { cookie, body });
const ok = async (p: Promise<{ status: number; body: any }>) => {
  const r = await p;
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
const L = (description: string, unitPrice: number, account: string, taxCode: string, extra: object = {}) => ({
  description, quantity: 1, unitPrice, accountId: acc[account], taxCodeId: tax[taxCode], ...extra,
});

// All amounts below are fils (AED x 100).
beforeAll(async () => {
  k = await makeKit();
  admin = await k.login('admin');
  for (const a of (await call('GET', '/api/accounts')).body) acc[a.code] = a.id;
  for (const t of (await call('GET', '/api/tax-codes')).body) tax[t.code] = t.id;
  ids.cust = (await ok(call('POST', '/api/parties', admin, { kind: 'customer', name: 'Villa Client' }))).id;
  ids.supp = (await ok(call('POST', '/api/parties', admin, { kind: 'supplier', name: 'Gulf Timber', trn: '100999888777006' }))).id;
  ids.unreg = (await ok(call('POST', '/api/parties', admin, { kind: 'supplier', name: 'Al Noor Cleaning' }))).id;
  ids.overseas = (await ok(call('POST', '/api/parties', admin, { kind: 'supplier', name: 'Design Studio Milan' }))).id;
  ids.proj = (await ok(call('POST', '/api/projects', admin, { name: 'Palm Villa', clientId: ids.cust }))).id;

  await ok(call('POST', '/api/journals', admin, { date: today, narration: 'Capital introduced', lines: [{ accountId: acc['1010'], debit: 5_000_000, credit: 0 }, { accountId: acc['3010'], debit: 0, credit: 5_000_000 }] }));
  const inv1 = await ok(call('POST', '/api/sales-docs', admin, { kind: 'TAX_INVOICE', customerId: ids.cust, projectId: ids.proj, docDate: today, postNow: true, lines: [L('Fit-out phase 1', 1_000_000, '4010', 'SR')] }));
  await ok(call('POST', '/api/sales-docs', admin, { kind: 'TAX_INVOICE', customerId: ids.cust, docDate: today, postNow: true, lines: [L('Export fit-out', 300_000, '4010', 'ZR'), L('DEWA water (paid for client)', 15_000, '4010', 'DISB')] }));
  await ok(call('POST', '/api/settlements', admin, { kind: 'receipt', partyId: ids.cust, bankAccountId: acc['1010'], amount: 500_000, date: today, allocations: [{ docId: inv1.id, amount: 500_000 }] }));
  const b1 = await ok(call('POST', '/api/purchase-docs', admin, { kind: 'BILL', supplierId: ids.supp, supplierInvoiceNo: 'GT-1', docDate: today, postNow: true, lines: [L('Timber', 400_000, '5010', 'SR')] }));
  await ok(call('POST', '/api/settlements', admin, { kind: 'payment', partyId: ids.supp, bankAccountId: acc['1010'], amount: 100_000, date: today, allocations: [{ docId: b1.id, amount: 100_000 }] }));
  await ok(call('POST', '/api/purchase-docs', admin, { kind: 'BILL', supplierId: ids.unreg, supplierInvoiceNo: 'AN-1', docDate: today, postNow: true, lines: [L('Site cleaning', 25_000, '6050', 'NV-UNREG')] }));
  await ok(call('POST', '/api/purchase-docs', admin, { kind: 'BILL', supplierId: ids.supp, supplierInvoiceNo: 'GT-2', docDate: today, postNow: true, lines: [L('Office cleaning (registered supplier!)', 10_000, '6050', 'NV-UNREG')] }));
  await ok(call('POST', '/api/purchase-docs', admin, { kind: 'EXPENSE', payee: 'DEWA', paidFromAccountId: acc['1010'], docDate: today, postNow: true, lines: [L('Office water bill', 15_000, '6040', 'OOS')] }));
  await ok(call('POST', '/api/purchase-docs', admin, { kind: 'EXPENSE', payee: 'DEWA', projectId: ids.proj, paidFromAccountId: acc['1010'], docDate: today, postNow: true, lines: [L('Client water bill paid on behalf', 20_000, '6040', 'DISB')] }));
  await ok(call('POST', '/api/purchase-docs', admin, { kind: 'BILL', supplierId: ids.overseas, supplierInvoiceNo: 'MI-9', docDate: today, postNow: true, lines: [L('Design services (reverse charge)', 100_000, '6070', 'RC')] }));
  await ok(call('POST', '/api/sales-docs', admin, { kind: 'CREDIT_NOTE', notes: 'Scope reduced', customerId: ids.cust, originalDocId: inv1.id, docDate: today, postNow: true, lines: [L('Credit: scope reduced', 50_000, '4010', 'SR')] }));
}, 180_000);

describe('trial balance, P&L and balance sheet', () => {
  it('trial balance balances', async () => {
    const tb = (await call('GET', '/api/reports/trial-balance')).body;
    expect(tb.balanced).toBe(true);
    expect(tb.debit).toBe(tb.credit);
    expect(tb.rows.find((r: any) => r.code === '1010').debit).toBe(5_365_000); // 5,000,000 + 500,000 - 100,000 - 15,000 - 20,000
  });

  it('profit & loss: revenue, direct costs, overheads and net profit', async () => {
    const pl = (await call('GET', `/api/reports/profit-loss?from=${today.slice(0, 4)}-01-01&to=${today}`)).body;
    expect(pl.totals.revenue).toBe(1_250_000); // 1,000,000 + 300,000 - 50,000 credit note. Disbursement is NOT revenue.
    expect(pl.totals.direct).toBe(400_000);
    expect(pl.totals.overhead).toBe(150_000); // cleaning 35,000 + water 15,000 + design services 100,000
    expect(pl.totals.netProfit).toBe(700_000);
  });

  it('profit & loss can be filtered to one project', async () => {
    const pl = (await call('GET', `/api/reports/profit-loss?projectId=${ids.proj}`)).body;
    expect(pl.totals.revenue).toBe(1_000_000);
  });

  it('balance sheet balances, and profit shows in equity', async () => {
    const bs = (await call('GET', '/api/reports/balance-sheet')).body;
    expect(bs.balanced).toBe(true);
    expect(bs.currentYearProfit + bs.retainedEarningsPriorYears).toBe(700_000);
    expect(bs.totals.assets).toBe(bs.totals.liabilitiesAndEquity);
  });

  it('prior-year profit moves to retained earnings automatically (no year-end close needed)', async () => {
    const bs = (await call('GET', `/api/reports/balance-sheet?asOf=${Number(today.slice(0, 4)) + 1}-02-01`)).body;
    expect(bs.balanced).toBe(true);
    expect(bs.retainedEarningsPriorYears).toBe(700_000);
    expect(bs.currentYearProfit).toBe(0);
  });
});

describe('general ledger and cash', () => {
  it('bank ledger has an opening balance, a running balance, and closes to the trial balance', async () => {
    const gl = (await call('GET', `/api/reports/general-ledger?accountId=${acc['1010']}&from=${today}&to=${today}`)).body;
    expect(gl.opening).toBe(0);
    expect(gl.closing).toBe(5_365_000);
    expect(gl.rows.at(-1).balance).toBe(5_365_000);
    const later = (await call('GET', `/api/reports/general-ledger?accountId=${acc['1010']}&from=${Number(today.slice(0, 4)) + 1}-01-01&to=${Number(today.slice(0, 4)) + 1}-12-31`)).body;
    expect(later.opening).toBe(5_365_000);
    expect(later.rows).toHaveLength(0);
  });

  it('cash movements group by source and tie to the ledger', async () => {
    const cm = (await call('GET', `/api/reports/cash-movements?from=${today}&to=${today}`)).body;
    expect(cm.totals.closing).toBe(5_365_000);
    const bank = cm.accounts.find((a: any) => a.code === '1010');
    expect(bank.movements.find((m: any) => m.type === 'RV').inflow).toBe(500_000);
    expect(bank.movements.find((m: any) => m.type === 'PV').outflow).toBe(100_000);
    expect(bank.movements.find((m: any) => m.type === 'EXP').outflow).toBe(35_000);
  });
});

describe('aging ties to the control accounts', () => {
  it('receivable aging total equals the receivable account', async () => {
    const ag = (await call('GET', '/api/reports/aging?side=ar')).body;
    const tb = (await call('GET', '/api/reports/trial-balance')).body;
    const ar = tb.rows.find((r: any) => r.code === '1100');
    expect(ag.totals.total).toBe(ar.debit - ar.credit);
    expect(ag.totals.total).toBe(1_050_000 + 315_000 - 500_000 - 52_500);
    expect(ag.rows[0].current).toBeGreaterThan(0);
  });

  it('payable aging total equals the payable account', async () => {
    const ag = (await call('GET', '/api/reports/aging?side=ap')).body;
    const tb = (await call('GET', '/api/reports/trial-balance')).body;
    const ap = tb.rows.find((r: any) => r.code === '2010');
    expect(ag.totals.total).toBe(ap.credit - ap.debit);
    expect(ag.totals.total).toBe(420_000 - 100_000 + 25_000 + 10_000 + 100_000); // timber (part paid) + 2 cleaning bills + reverse-charge design bill (net only)
  });

  it('an unapplied receipt shows as "on account" and still ties', async () => {
    await ok(call('POST', '/api/settlements', admin, { kind: 'receipt', partyId: ids.cust, bankAccountId: acc['1010'], amount: 20_000, date: today }));
    const ag = (await call('GET', '/api/reports/aging?side=ar')).body;
    expect(ag.totals.onAccount).toBe(-20_000);
    const tb = (await call('GET', '/api/reports/trial-balance')).body;
    const ar = tb.rows.find((r: any) => r.code === '1100');
    expect(ag.totals.total).toBe(ar.debit - ar.credit);
  });
});

describe('VAT return and VAT / non-VAT separation', () => {
  const range = () => `from=${today.slice(0, 7)}-01&to=${today}`;

  it('works out output, input and reverse-charge VAT and the net payable', async () => {
    const v = (await call('GET', `/api/reports/vat-return?${range()}`)).body;
    expect(v.totals.outputVat).toBe(47_500); // 50,000 invoice - 2,500 credit note
    expect(v.totals.inputVat).toBe(20_000);
    expect(v.totals.reverseChargeVat).toBe(5_000);
    expect(v.totals.netPayable).toBe(27_500); // reverse charge nets to zero
    expect(v.sales.vatable.find((x: any) => x.code === 'SR').base).toBe(950_000); // credit note reduces the base too
  });

  it('keeps zero-rated, disbursement and non-VAT items OUT of the VAT lines', async () => {
    const v = (await call('GET', `/api/reports/vat-return?${range()}`)).body;
    expect(v.sales.vatable.map((x: any) => x.code)).toEqual(['SR']);
    expect(v.sales.nonVat.map((x: any) => x.code).sort()).toEqual(['DISB', 'ZR']);
    expect(v.purchases.nonVat.map((x: any) => x.code).sort()).toEqual(['DISB', 'NV-UNREG', 'OOS']);
  });

  it('ties to the VAT accounts in the general ledger (no differences)', async () => {
    const v = (await call('GET', `/api/reports/vat-return?${range()}`)).body;
    expect(v.reconciliation).toEqual({ outputDifference: 0, inputDifference: 0, reverseChargeDifference: 0 });
    expect(v.ledger.vatOutput).toBe(47_500);
    expect(v.ledger.vatInput).toBe(20_000);
  });

  it('the invoice-level VAT registers agree with the return', async () => {
    const s = (await call('GET', `/api/reports/vat-register?side=sales&${range()}`)).body;
    expect(s.rows.filter((x: any) => x.treatment === 'standard').reduce((t: number, x: any) => t + x.vat, 0)).toBe(47_500);
    const p = (await call('GET', `/api/reports/vat-register?side=purchases&${range()}`)).body;
    expect(p.rows.filter((x: any) => x.treatment === 'standard').reduce((t: number, x: any) => t + x.vat, 0)).toBe(20_000);
  });

  it('the non-VAT register lists every non-VAT item separately, with a reason, and flags the suspicious one', async () => {
    const n = (await call('GET', `/api/reports/non-vat?from=${today.slice(0, 4)}-01-01&to=${today}`)).body;
    expect(n.totals.income).toBe(315_000); // ZR 300,000 + disbursement 15,000
    expect(n.totals.expenses).toBe(25_000 + 10_000 + 15_000 + 20_000);
    expect(n.incomeByTreatment.map((x: any) => x.treatment).sort()).toEqual(['disbursement', 'zero']);
    expect(n.needsReview).toHaveLength(1); // "cleaning" coded non-VAT, but the supplier has a TRN
    expect(n.needsReview[0].party).toBe('Gulf Timber');
    expect(n.unregisteredSuppliers.length).toBe(2);
  });

  it('disbursement recovery shows what was paid for clients and not yet re-billed', async () => {
    const d = (await call('GET', '/api/reports/disbursements')).body;
    expect(d.totals.paid).toBe(20_000);
    expect(d.totals.recovered).toBe(15_000);
    expect(d.totals.unrecovered).toBe(5_000);
  });

  it('voiding an invoice removes it from the VAT return', async () => {
    const inv = await ok(call('POST', '/api/sales-docs', admin, { kind: 'TAX_INVOICE', customerId: ids.cust, docDate: today, postNow: true, lines: [L('Mistake', 100_000, '4010', 'SR')] }));
    let v = (await call('GET', `/api/reports/vat-return?${range()}`)).body;
    expect(v.totals.outputVat).toBe(47_500 + 5_000);
    await ok(call('POST', `/api/sales-docs/${inv.id}/void`, admin, { reason: 'entered twice' }));
    v = (await call('GET', `/api/reports/vat-return?${range()}`)).body;
    expect(v.totals.outputVat).toBe(47_500);
    expect(v.reconciliation.outputDifference).toBe(0);
  });
});

describe('projects, dashboard and access', () => {
  it('project profitability shows revenue, cost and what is still owed', async () => {
    const p = (await call('GET', '/api/reports/projects')).body.rows.find((x: any) => x.code);
    const palm = (await call('GET', '/api/reports/projects')).body.rows.find((x: any) => x.name === 'Palm Villa');
    expect(palm.revenue).toBe(1_000_000);
    expect(palm.billed).toBe(1_050_000);
    expect(p).toBeTruthy();
  });

  it('dashboard figures agree with the ledger', async () => {
    const d = (await call('GET', '/api/dashboard')).body;
    expect(d.profitYtd).toBe(700_000);
    expect(d.vatPosition).toBe(47_500 - 20_000);
    expect(d.bank[0].balance).toBeGreaterThan(0);
  });

  it('reports are limited by role: viewer can read, clerk and HR cannot', async () => {
    const viewer = await k.login('viewer');
    const clerk = await k.login('clerk');
    const hr = await k.login('hr');
    expect((await call('GET', '/api/reports/trial-balance', viewer)).status).toBe(200);
    expect((await call('GET', '/api/reports/trial-balance', clerk)).status).toBe(403);
    expect((await call('GET', '/api/reports/vat-return', hr)).status).toBe(403);
    const dash = (await call('GET', '/api/dashboard', clerk)).body;
    expect(dash.bank).toBeUndefined(); // the dashboard only returns what the caller may see
    expect(dash.profitYtd).toBeUndefined();
  });

  it("another company's report is empty", async () => {
    const b = await k.login('admin');
    await k.call('POST', '/api/auth/company', { cookie: b, body: { companyId: k.companyB } });
    expect((await call('GET', '/api/reports/trial-balance', b)).body.rows).toEqual([]);
    expect((await call('GET', '/api/reports/profit-loss', b)).body.totals.revenue).toBe(0);
  });
});

