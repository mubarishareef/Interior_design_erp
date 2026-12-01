import { today as dubaiToday } from './ledger';
import { beforeAll, describe, expect, it } from 'vitest';
import { makeKit, type Kit } from './testkit';

// The owner gives the admin AED 2,000; the admin hands it to three people; they spend, hand back, and every box can be counted.
let k: Kit;
let admin: string, accountant: string, clerk: string, viewer: string, betaOnly: string;
const acc: Record<string, string> = {};
const tax: Record<string, string> = {};
const fund: Record<string, string> = {};
const today = dubaiToday(); // the same Dubai-time date the server uses (UTC differs from midnight to 4 am)
const call = (m: string, u: string, cookie = admin, body?: unknown) => k.call(m, u, { cookie, body });
const ok = async (p: Promise<{ status: number; body: any }>) => {
  const r = await p;
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
const bal = async (code: string) => { const t = (await call('GET', '/api/reports/trial-balance')).body; const r = t.rows.find((x: any) => x.code === code); return r ? r.debit - r.credit : 0; };
const handover = (from: string, to: string, amount: number, extra: object = {}, cookie = admin) =>
  call('POST', `/api/petty-cash/funds/${fund[from]}/handover`, cookie, { toFundId: fund[to], amount, date: today, ...extra });
const spend = (box: string, amount: number) =>
  call('POST', '/api/purchase-docs', admin, {
    kind: 'EXPENSE', paidFromAccountId: acc[box], docDate: today, payee: 'Shop', postNow: true,
    lines: [{ description: 'Site supplies', quantity: 1, unitPrice: amount, accountId: acc['5040'], taxCodeId: tax['NV-UNREG'] }],
  });
const position = async (name: string) => (await call('GET', '/api/petty-cash/funds')).body.find((f: any) => f.id === fund[name]);

beforeAll(async () => {
  k = await makeKit();
  [admin, accountant, clerk, viewer, betaOnly] = await Promise.all([k.login('admin'), k.login('accountant'), k.login('clerk'), k.login('viewer'), k.login('betaonly')]);
  for (const a of (await call('GET', '/api/accounts')).body) acc[a.code] = a.id;
  for (const t of (await call('GET', '/api/tax-codes')).body) tax[t.code] = t.id;
  // one cash account and one box for each of the three people, next to the admin's own box (1030)
  for (const [code, name] of [['1031', 'Petty Cash - Ahmed'], ['1032', 'Petty Cash - Bilal'], ['1033', 'Petty Cash - Chandra']]) {
    acc[code] = (await ok(call('POST', '/api/accounts', admin, { code, name, type: 'Asset', isBank: true }))).id;
  }
  const mk = async (key: string, account: string, name: string, custodian: string, float: number) => {
    fund[key] = (await ok(call('POST', '/api/petty-cash/funds', admin, { accountId: acc[account], name, custodian, floatAmount: float, requireReceipt: false }))).id;
  };
  await mk('admin', '1030', 'Admin petty cash', 'Office admin', 200_000);
  await mk('ahmed', '1031', 'Petty cash - Ahmed', 'Ahmed', 70_000);
  await mk('bilal', '1032', 'Petty cash - Bilal', 'Bilal', 70_000);
  await mk('chandra', '1033', 'Petty cash - Chandra', 'Chandra', 60_000);
}, 180_000);

describe('the owner gives cash to the admin', () => {
  it('lists only accounts the owner\'s cash may come from: loan and capital, never receivables, payables, VAT or cash', async () => {
    const list = (await call('GET', '/api/petty-cash/owner-accounts', accountant)).body as any[];
    const codes = list.map((a) => a.code);
    expect(codes).toContain('2400'); // Loans
    expect(codes).toContain('3010'); // Share capital
    // not receivables, payables, VAT (incl. VAT payable to the FTA), WPS, leave, accruals, retention, intercompany, retained earnings, cash or revenue
    for (const bad of ['2010', '2020', '2030', '2100', '2110', '2120', '2210', '2230', '2300', '3030', '1010', '1030', '1100', '4010']) expect(codes, bad).not.toContain(bad);
    expect((await call('GET', '/api/petty-cash/owner-accounts', clerk)).status).toBe(403);
  });

  it('posts Dr admin box / Cr owner loan, leaves the bank untouched, and keeps the owner as the source on the cash book', async () => {
    const bank0 = await bal('1010');
    const t = await ok(call('POST', `/api/petty-cash/funds/${fund.admin}/topup`, accountant, { ownerAccountId: acc['2400'], amount: 200_000, date: today, reference: 'Cash from owner' }));
    expect(t.voucherNo).toMatch(/^PCT-/);
    expect(await bal('1030')).toBe(200_000);
    expect(await bal('2400')).toBe(-200_000); // owes the owner 2,000.00 (credit balance)
    expect(await bal('1010')).toBe(bank0);
    const j = (await call('GET', `/api/journals/${t.id}`)).body;
    expect(j.narration).toMatch(/received from the owner/);
  });

  it('refuses a wrong source: a control account, a cash account, a revenue account, both or neither', async () => {
    const t = (body: object, cookie = accountant) => call('POST', `/api/petty-cash/funds/${fund.ahmed}/topup`, cookie, { date: today, amount: 100, ...body });
    expect((await t({ ownerAccountId: acc['2010'] })).status).toBe(422); // payables
    expect((await t({ ownerAccountId: acc['2100'] })).status).toBe(422); // VAT output
    expect((await t({ ownerAccountId: acc['2120'] })).status).toBe(422); // VAT payable to the FTA: would break the VAT tie-out
    expect((await t({ ownerAccountId: acc['3030'] })).status).toBe(422); // retained earnings
    expect((await t({ ownerAccountId: acc['2300'] })).status).toBe(422); // intercompany: not the owner
    expect((await t({ ownerAccountId: acc['1010'] })).status).toBe(422); // a bank account is not the owner
    expect((await t({ ownerAccountId: acc['4010'] })).status).toBe(422); // revenue
    expect((await t({ ownerAccountId: acc['2400'], fromAccountId: acc['1010'] })).status).toBe(400); // both
    expect((await t({})).status).toBe(400); // neither
    expect((await t({ ownerAccountId: acc['2400'] }, clerk)).status).toBe(403);
    expect(await bal('1031')).toBe(0);
  });

  it('cannot take the admin box above its float', async () => {
    const r = await call('POST', `/api/petty-cash/funds/${fund.admin}/topup`, accountant, { ownerAccountId: acc['2400'], amount: 100, date: today });
    expect(r.status).toBe(422);
    expect(r.body.error).toMatch(/above its float/);
  });
});

describe('the admin hands the cash to three people', () => {
  it('moves cash between boxes without any expense, and the total cash never changes', async () => {
    const expenses0 = await bal('5040');
    await ok(handover('admin', 'ahmed', 70_000, { note: 'Site purchases this week' }));
    await ok(handover('admin', 'bilal', 70_000, { note: 'Transport and tips' }));
    const last = await ok(handover('admin', 'chandra', 60_000));
    expect(last.fromBalance).toBe(0);
    expect(last.toBalance).toBe(60_000);
    expect([await bal('1030'), await bal('1031'), await bal('1032'), await bal('1033')]).toEqual([0, 70_000, 70_000, 60_000]);
    expect((await bal('1030')) + (await bal('1031')) + (await bal('1032')) + (await bal('1033'))).toBe(200_000); // still exactly what the owner gave
    expect(await bal('5040')).toBe(expenses0); // handing cash over is not spending
  });

  it('the hand-over reads clearly in the journal and on both cash books', async () => {
    const book = (await call('GET', `/api/petty-cash/funds/${fund.ahmed}`, clerk)).body;
    const row = book.ledger.find((x: any) => /Cash handed over/.test(x.narration));
    expect(row.narration).toMatch(/Admin petty cash to Petty cash - Ahmed — Site purchases this week/);
    expect(row.moneyIn).toBe(70_000);
    const adminBook = (await call('GET', `/api/petty-cash/funds/${fund.admin}`, clerk)).body;
    expect(adminBook.ledger.filter((x: any) => x.moneyOut > 0)).toHaveLength(3);
    expect(adminBook.closing).toBe(0);
  });

  it('refuses a hand-over the giver cannot cover, to itself, to a closed box, or above the receiver\'s float', async () => {
    const over = await handover('admin', 'ahmed', 100);
    expect(over.status).toBe(422);
    expect(over.body.error).toMatch(/holds 0\.00/);
    expect((await handover('ahmed', 'ahmed', 100)).status).toBe(422);
    // a closed box cannot receive
    const spare = (await ok(call('POST', '/api/accounts', admin, { code: '1034', name: 'Petty Cash - Spare', type: 'Asset', isBank: true }))).id;
    const sf = (await ok(call('POST', '/api/petty-cash/funds', admin, { accountId: spare, name: 'Spare', floatAmount: 0, requireReceipt: false }))).id;
    await ok(call('PUT', `/api/petty-cash/funds/${sf}`, admin, { name: 'Spare', custodian: '', floatAmount: 0, perSpendLimit: null, requireReceipt: false, isActive: false }));
    const closed = await call('POST', `/api/petty-cash/funds/${fund.ahmed}/handover`, admin, { toFundId: sf, amount: 100, date: today });
    expect(closed.status).toBe(422);
    expect(closed.body.error).toMatch(/must be open/);
    // returning cash is the same action the other way; then the float of the receiver is enforced
    await ok(handover('ahmed', 'admin', 20_000, { note: 'Not needed' }));
    await ok(handover('bilal', 'admin', 20_000, { note: 'Not needed' })); // the admin now holds 400.00, enough to try the next one
    const cap = await handover('admin', 'ahmed', 30_000); // Ahmed would be at 80,000 > his float of 70,000
    expect(cap.status).toBe(422);
    expect(cap.body.error).toMatch(/above its float/);
    await ok(handover('admin', 'ahmed', 20_000)); // exactly back to the float is fine
  });

  it('each person\'s spending comes out of their own box, and cannot exceed what they hold', async () => {
    await ok(spend('1031', 12_500));
    expect(await bal('1031')).toBe(70_000 - 12_500);
    const tooMuch = await spend('1032', 70_001);
    expect(tooMuch.status).toBe(422);
    expect(tooMuch.body.error).toMatch(/only holds/);
    expect(await bal('5040')).toBe(12_500);
  });

  it('only the right people can hand cash over; another company sees none of it', async () => {
    expect((await handover('admin', 'bilal', 100, {}, clerk)).status).toBe(403);
    expect((await handover('admin', 'bilal', 100, {}, viewer)).status).toBe(403);
    expect((await handover('admin', 'bilal', 100, {}, betaOnly)).status).toBeGreaterThanOrEqual(404);
    expect((await call('GET', '/api/petty-cash/funds', betaOnly)).body).toEqual([]);
  });

  it('the same hand-over sent twice posts once', async () => {
    const key = 'handover-retry-0001';
    await ok(handover('bilal', 'admin', 5_000, { idempotencyKey: key }));
    const again = await ok(handover('bilal', 'admin', 5_000, { idempotencyKey: key }));
    expect(again.duplicate).toBe(true);
    expect(await bal('1032')).toBe(50_000 - 5_000); // Bilal had 500.00 after handing 200.00 back, then 50.00 went once, not twice
    await ok(handover('admin', 'bilal', 5_000)); // put it back
  });
});

describe('who holds how much cash', () => {
  it('shows each person\'s balance and this month\'s received, handed on and spent, from the ledger', async () => {
    const a = await position('ahmed');
    expect(a).toMatchObject({ custodian: 'Ahmed', balance: 57_500, spentThisMonth: 12_500 });
    expect(a.receivedThisMonth).toBe(70_000 + 20_000); // two hand-overs in
    expect(a.handedOnThisMonth).toBe(20_000);          // and 200.00 handed back
    const ad = await position('admin');
    // gave out 2,000.00; got back 200.00 + 200.00 + 50.00; handed 200.00 to Ahmed and 50.00 to Bilal again: 200.00 left
    expect(ad.balance).toBe(20_000);
    const all = (await call('GET', '/api/petty-cash/funds')).body as any[];
    const held = all.filter((f) => /1030|1031|1032|1033/.test(f.accountCode)).reduce((t, f) => t + f.balance, 0);
    expect(held).toBe(200_000 - 12_500); // what the owner gave less what was really spent
  });

  it('flags a box that holds cash but has not been counted for over a month, and clears the flag after a count', async () => {
    expect((await position('chandra')).needsCount).toBe(true); // never counted
    const book = (await position('chandra')).balance;
    await ok(call('POST', `/api/petty-cash/funds/${fund.chandra}/counts`, accountant, { countDate: today, counted: book }));
    const p = await position('chandra');
    expect(p.needsCount).toBe(false);
    expect(p.daysSinceCount).toBe(0);
    expect((await position('admin')).needsCount).toBe(true); // the admin box was never counted
  });
});
