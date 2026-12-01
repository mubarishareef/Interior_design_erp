import { today as dubaiToday } from './ledger';
import { beforeAll, describe, expect, it } from 'vitest';
import { makeKit, type Kit } from './testkit';
import { addMembership } from './setup';

// "Both companies": combined figures must equal the sum of what each company's own reports say, and must never include a company
// the user cannot read.
let k: Kit;
let adminA: string, adminB: string, accountant: string, clerk: string, betaOnly: string;
const accA: Record<string, string> = {};
const accB: Record<string, string> = {};
const today = dubaiToday(); // the same Dubai-time date the server uses (UTC differs from midnight to 4 am)
const call = (m: string, u: string, cookie: string, body?: unknown) => k.call(m, u, { cookie, body });
const ok = async (p: Promise<{ status: number; body: any }>) => {
  const r = await p;
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
const journal = (cookie: string, acc: Record<string, string>, narration: string, dr: string, cr: string, amount: number) =>
  ok(call('POST', '/api/journals', cookie, { date: today, narration, lines: [{ accountId: acc[dr], debit: amount, credit: 0 }, { accountId: acc[cr], debit: 0, credit: amount }] }));
const group = (cookie: string, qs = '') => call('GET', `/api/group/report${qs}`, cookie);

beforeAll(async () => {
  k = await makeKit();
  adminA = await k.login('admin');
  adminB = await k.login('admin');
  await ok(call('POST', '/api/auth/company', adminB, { companyId: k.companyB })); // a second session, working in company B
  [accountant, clerk, betaOnly] = await Promise.all([k.login('accountant'), k.login('clerk'), k.login('betaonly')]);
  for (const a of (await call('GET', '/api/accounts', adminA)).body) accA[a.code] = a.id;
  for (const a of (await call('GET', '/api/accounts', adminB)).body) accB[a.code] = a.id;

  // company A (Alpha): capital, revenue, cost, and a loan to the other company
  await journal(adminA, accA, 'Capital', '1010', '3010', 100_000_000);
  await journal(adminA, accA, 'Fit-out income', '1010', '4010', 40_000_000);
  await journal(adminA, accA, 'Materials', '5010', '1010', 15_000_000);
  await journal(adminA, accA, 'Lent to Beta', '1175', '1010', 2_000_000);
  // company B (Beta): capital, revenue, costs, and the matching loan received
  await journal(adminB, accB, 'Capital', '1010', '3010', 50_000_000);
  await journal(adminB, accB, 'Contract income', '1010', '4010', 25_000_000);
  await journal(adminB, accB, 'Subcontractors', '5020', '1010', 9_000_000);
  await journal(adminB, accB, 'Rent', '6030', '1010', 1_200_000);
  await journal(adminB, accB, 'Borrowed from Alpha', '1010', '2300', 2_000_000);
}, 180_000);

describe('combined figures equal the sum of each company\'s own reports', () => {
  it('profit and loss: per-company net matches that company\'s own P&L, and the total is their sum', async () => {
    const g = (await group(adminA)).body;
    expect(g.companies.map((c: any) => c.name).sort()).toEqual(['Alpha Interiors LLC', 'Beta Contracting LLC']);
    const netA = (await call('GET', '/api/reports/profit-loss', adminA)).body.totals.netProfit;
    const netB = (await call('GET', '/api/reports/profit-loss', adminB)).body.totals.netProfit;
    expect(netA).toBe(25_000_000);
    expect(netB).toBe(14_800_000);
    expect(g.profitLoss.net.byCompany[k.companyA]).toBe(netA);
    expect(g.profitLoss.net.byCompany[k.companyB]).toBe(netB);
    expect(g.profitLoss.net.total).toBe(netA + netB);
    expect(g.profitLoss.revenue.totals.total).toBe(65_000_000);
    expect(g.profitLoss.revenue.rows.find((r: any) => r.code === '4010').byCompany[k.companyA]).toBe(40_000_000);
  });

  it('balance sheet balances for the group, and the matching intercompany balances are removed', async () => {
    const b = (await group(adminA)).body.balanceSheet;
    expect(b.totals.check).toBe(0); // assets = liabilities + equity + profit to date
    expect(b.intercompany.dueFrom).toBe(2_000_000);
    expect(b.intercompany.dueTo).toBe(2_000_000);
    expect(b.intercompany.eliminated).toBe(2_000_000);
    expect(b.intercompany.mismatch).toBe(0);
    expect(b.intercompany.assetsAfter).toBe(b.totals.assets - 2_000_000);
    expect(b.intercompany.assetsAfter - b.intercompany.liabilitiesAfter).toBe(b.totals.equity); // still balanced after elimination
  });

  it('cash: the group closing balance is the sum of both companies\' bank balances', async () => {
    const c = (await group(adminA)).body.cash;
    const tb = async (cookie: string) => { const t = (await call('GET', '/api/reports/trial-balance', cookie)).body; const r = t.rows.find((x: any) => x.code === '1010'); return r.debit - r.credit; };
    expect(c.totals.byCompany[k.companyA]).toBe(await tb(adminA));
    expect(c.totals.byCompany[k.companyB]).toBe(await tb(adminB));
    expect(c.totals.closing).toBe((await tb(adminA)) + (await tb(adminB)));
    expect(c.totals.opening + c.totals.inflow - c.totals.outflow).toBe(c.totals.closing);
  });

  it('an intercompany difference is reported, not hidden', async () => {
    await journal(adminB, accB, 'Part repaid, not yet recorded by Alpha', '2300', '1010', 500_000);
    const ic = (await group(adminA)).body.balanceSheet.intercompany;
    expect(ic.dueFrom).toBe(2_000_000);
    expect(ic.dueTo).toBe(1_500_000);
    expect(ic.mismatch).toBe(500_000);
    expect(ic.eliminated).toBe(1_500_000);
    expect((await group(adminA)).body.balanceSheet.totals.check).toBe(0);
  });

  it('petty cash boxes of both companies are listed with a combined total', async () => {
    for (const [cookie, acc, float] of [[adminA, accA, 300_000], [adminB, accB, 200_000]] as const) {
      const f = await ok(call('POST', '/api/petty-cash/funds', cookie, { accountId: acc['1030'], name: 'Petty cash', custodian: 'Office', floatAmount: float, requireReceipt: false }));
      await ok(call('POST', `/api/petty-cash/funds/${f.id}/topup`, cookie, { fromAccountId: acc['1010'], date: today }));
    }
    const p = (await group(adminA)).body.petty;
    expect(p.funds).toHaveLength(2);
    expect(p.totalBalance).toBe(500_000);
    expect(p.totalFloat).toBe(500_000);
    const cash = (await group(adminA)).body.cash.accounts.filter((a: any) => a.isPetty);
    expect(cash).toHaveLength(2);
  });

  it('a date range limits profit and loss but not the balance sheet position', async () => {
    const g = (await group(adminA, `?from=2000-01-01&to=2000-12-31`)).body;
    expect(g.profitLoss.net.total).toBe(0);
    expect(g.balanceSheet.totals.assets).toBe(0);
    expect((await group(adminA, '?from=2026-12-31&to=2026-01-01')).status).toBe(400);
    expect((await group(adminA, '?from=not-a-date')).status).toBe(400);
  });
});

describe('who sees which company', () => {
  it('a user in one company sees only that company, with none of the other company\'s numbers', async () => {
    const a = (await group(accountant)).body;
    expect(a.companies.map((c: any) => c.id)).toEqual([k.companyA]);
    expect(a.excluded).toEqual([]);
    expect(JSON.stringify(a)).not.toContain(k.companyB);
    expect(a.profitLoss.net.total).toBe(25_000_000);
    const b = (await group(betaOnly)).body;
    expect(b.companies.map((c: any) => c.id)).toEqual([k.companyB]);
    expect(JSON.stringify(b)).not.toContain(k.companyA);
    expect(b.profitLoss.net.total).toBe(14_800_000);
  });

  it('a company where the user cannot read reports is excluded and named as excluded, with no figures', async () => {
    await addMembership(k.db, k.users.accountant, k.companyB, 'clerk'); // a clerk cannot read reports
    const g = (await group(accountant)).body;
    expect(g.companies.map((c: any) => c.id)).toEqual([k.companyA]);
    expect(g.excluded.map((c: any) => c.id)).toEqual([k.companyB]);
    expect(g.profitLoss.net.total).toBe(25_000_000);
    expect(g.profitLoss.net.byCompany[k.companyB]).toBeUndefined();
  });

  it('needs report access in the company you are working in, and a signed-in session', async () => {
    expect((await group(clerk)).status).toBe(403);
    expect((await group('')).status).toBe(401);
  });
});
