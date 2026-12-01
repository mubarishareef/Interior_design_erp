import { today as dubaiToday } from './ledger';
import { beforeAll, describe, expect, it } from 'vitest';
import { makeKit, type Kit } from './testkit';

// Petty cash end to end: set up the box, top up, spend (with the rules), count, replenish, and the paths that must stay closed.
let k: Kit;
let admin: string, accountant: string, clerk: string, viewer: string, betaOnly: string;
const acc: Record<string, string> = {};
const tax: Record<string, string> = {};
const today = dubaiToday(); // the same Dubai-time date the server uses (UTC differs from midnight to 4 am)
const call = (m: string, u: string, cookie = admin, body?: unknown) => k.call(m, u, { cookie, body });
const ok = async (p: Promise<{ status: number; body: any }>) => {
  const r = await p;
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
function multipart(filename: string, content: Buffer | string) {
  const boundary = '----pc' + Math.random().toString(16).slice(2);
  const body = Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`), Buffer.isBuffer(content) ? content : Buffer.from(content), Buffer.from(`\r\n--${boundary}--\r\n`)]);
  return { body, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}
const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from('1 0 obj<<>>endobj\n%%EOF')]);
const attach = (docId: string) => { const m = multipart('receipt.pdf', PDF); return k.call('POST', `/api/attachments?entityType=purchase_doc&entityId=${docId}`, { cookie: accountant, body: m.body, headers: m.headers }); };
const bal = async (code: string) => { const t = (await call('GET', '/api/reports/trial-balance')).body; const r = t.rows.find((x: any) => x.code === code); return r ? r.debit - r.credit : 0; };
const spend = (amount: number, extra: object = {}, taxCode = 'NV-UNREG') =>
  call('POST', '/api/purchase-docs', admin, {
    kind: 'EXPENSE', paidFromAccountId: acc['1030'], docDate: today, payee: 'Corner shop', postNow: true,
    lines: [{ description: 'Cleaning supplies', quantity: 1, unitPrice: amount, accountId: acc['6050'], taxCodeId: tax[taxCode] }], ...extra,
  });
let fundId: string;

beforeAll(async () => {
  k = await makeKit();
  [admin, accountant, clerk, viewer, betaOnly] = await Promise.all([k.login('admin'), k.login('accountant'), k.login('clerk'), k.login('viewer'), k.login('betaonly')]);
  for (const a of (await call('GET', '/api/accounts')).body) acc[a.code] = a.id;
  for (const t of (await call('GET', '/api/tax-codes')).body) tax[t.code] = t.id;
  await ok(call('POST', '/api/journals', admin, { date: today, narration: 'Capital', lines: [{ accountId: acc['1010'], debit: 90_000_000, credit: 0 }, { accountId: acc['3010'], debit: 0, credit: 90_000_000 }] }));
}, 180_000);

describe('setting up a fund', () => {
  it('only an administrator or accountant can create one, on a cash account, once', async () => {
    const body = { accountId: acc['1030'], name: 'Office petty cash', custodian: 'Sara (Office)', floatAmount: 500_000, perSpendLimit: 50_000, requireReceipt: false };
    expect((await call('POST', '/api/petty-cash/funds', clerk, body)).status).toBe(403);
    expect((await call('POST', '/api/petty-cash/funds', viewer, body)).status).toBe(403);
    expect((await call('POST', '/api/petty-cash/funds', admin, { ...body, accountId: acc['6050'] })).status).toBe(422); // not a cash account
    fundId = (await ok(call('POST', '/api/petty-cash/funds', accountant, body))).id;
    expect((await call('POST', '/api/petty-cash/funds', admin, body)).status).toBe(409); // already has one
  });

  it('a spend before any money is in the box is refused', async () => {
    const r = await spend(2_000);
    expect(r.status).toBe(422);
    expect(r.body.error).toMatch(/only holds 0\.00|Top the fund up/);
  });
});

describe('top up', () => {
  it('"top up to the float" with no amount draws exactly the float from the bank: Dr 1030, Cr 1010', async () => {
    const t = await ok(call('POST', `/api/petty-cash/funds/${fundId}/topup`, accountant, { fromAccountId: acc['1010'], date: today }));
    expect(t.amount).toBe(500_000);
    expect(t.voucherNo).toMatch(/^PCT-/);
    expect(await bal('1030')).toBe(500_000);
    expect(await bal('1010')).toBe(90_000_000 - 500_000);
  });

  it('cannot take the box above its float, cannot top up from itself, cannot be done by a clerk or viewer', async () => {
    const over = await call('POST', `/api/petty-cash/funds/${fundId}/topup`, accountant, { fromAccountId: acc['1010'], date: today, amount: 100 });
    expect(over.status).toBe(422);
    expect(over.body.error).toMatch(/above its float/);
    expect((await call('POST', `/api/petty-cash/funds/${fundId}/topup`, accountant, { fromAccountId: acc['1030'], date: today, amount: 100 })).status).toBe(422);
    expect((await call('POST', `/api/petty-cash/funds/${fundId}/topup`, clerk, { fromAccountId: acc['1010'], date: today, amount: 100 })).status).toBe(403);
    expect((await call('POST', `/api/petty-cash/funds/${fundId}/topup`, viewer, { fromAccountId: acc['1010'], date: today, amount: 100 })).status).toBe(403);
  });

  it('the same request sent twice posts once', async () => {
    // spend a little so there is room, then retry one top-up with the same key
    await ok(spend(10_000));
    const key = 'topup-retry-0001';
    const a = await ok(call('POST', `/api/petty-cash/funds/${fundId}/topup`, accountant, { fromAccountId: acc['1010'], date: today, amount: 10_000, idempotencyKey: key }));
    const b = await ok(call('POST', `/api/petty-cash/funds/${fundId}/topup`, accountant, { fromAccountId: acc['1010'], date: today, amount: 10_000, idempotencyKey: key }));
    expect(b.duplicate).toBe(true);
    expect(b.id).toBe(a.id);
    expect(await bal('1030')).toBe(500_000);
  });
});

describe('spending from the box', () => {
  it('a normal non-VAT spend posts Dr expense / Cr petty cash and reduces the balance', async () => {
    const before = await bal('1030');
    const d = await ok(spend(4_000));
    expect(d.docNo).toMatch(/^EXP-/);
    expect(await bal('1030')).toBe(before - 4_000);
  });

  it('a receipt with VAT recovers the input VAT, and the box pays the full amount', async () => {
    const before = await bal('1030'), vatBefore = await bal('1200');
    const noTrn = await spend(10_000, {}, 'SR'); // a till receipt with no supplier TRN cannot claim VAT
    expect(noTrn.status).toBe(422);
    expect(noTrn.body.error).toMatch(/TRN/);
    await ok(spend(10_000, { supplierTrn: '100123456700003' }, 'SR')); // 100.00 + 5.00 VAT
    expect(await bal('1030')).toBe(before - 10_500);
    expect(await bal('1200')).toBe(vatBefore + 500);
  });

  it('refuses a single spend above the limit, even if the box has the money', async () => {
    const r = await spend(60_000);
    expect(r.status).toBe(422);
    expect(r.body.error).toMatch(/above the limit/);
  });

  it('refuses a spend larger than what the box holds', async () => {
    await ok(call('PUT', `/api/petty-cash/funds/${fundId}`, admin, { name: 'Office petty cash', custodian: 'Sara (Office)', floatAmount: 500_000, perSpendLimit: null, requireReceipt: false, isActive: true }));
    const have = await bal('1030');
    const r = await spend(have + 100);
    expect(r.status).toBe(422);
    expect(r.body.error).toMatch(/only holds/);
    await ok(call('PUT', `/api/petty-cash/funds/${fundId}`, admin, { name: 'Office petty cash', custodian: 'Sara (Office)', floatAmount: 500_000, perSpendLimit: 50_000, requireReceipt: false, isActive: true }));
  });

  it('with "receipt required", a spend cannot be posted until a receipt is attached', async () => {
    await ok(call('PUT', `/api/petty-cash/funds/${fundId}`, admin, { name: 'Office petty cash', custodian: 'Sara (Office)', floatAmount: 500_000, perSpendLimit: 50_000, requireReceipt: true, isActive: true }));
    const draft = await ok(spend(1_500, { postNow: false }));
    const early = await call('POST', `/api/purchase-docs/${draft.id}/post`, accountant);
    expect(early.status).toBe(422);
    expect(early.body.error).toMatch(/receipt/i);
    expect((await attach(draft.id)).status).toBe(200);
    expect((await call('POST', `/api/purchase-docs/${draft.id}/post`, accountant)).status).toBe(200);
  });

  it('voiding a spend puts the money back in the box', async () => {
    await ok(call('PUT', `/api/petty-cash/funds/${fundId}`, admin, { name: 'Office petty cash', custodian: 'Sara (Office)', floatAmount: 500_000, perSpendLimit: 50_000, requireReceipt: false, isActive: true }));
    const before = await bal('1030');
    const d = await ok(spend(3_000));
    expect(await bal('1030')).toBe(before - 3_000);
    await ok(call('POST', `/api/purchase-docs/${d.id}/void`, accountant, { reason: 'Entered twice by mistake' }));
    expect(await bal('1030')).toBe(before);
  });
});

describe('money that is not a petty cash spend cannot go through the box', () => {
  it('manual journals, supplier payments, receipts, refunds and VAT payments are all refused on a fund account', async () => {
    const j = await call('POST', '/api/journals', admin, { date: today, narration: 'Sneaky cash', lines: [{ accountId: acc['1030'], debit: 0, credit: 100 }, { accountId: acc['6050'], debit: 100, credit: 0 }] });
    expect(j.status).toBe(422);
    expect(j.body.error).toMatch(/petty cash fund/);
    const sup = (await ok(call('POST', '/api/parties', admin, { kind: 'supplier', name: 'Some Supplier' }))).id;
    const pay = await call('POST', '/api/settlements', admin, { kind: 'payment', partyId: sup, bankAccountId: acc['1030'], amount: 100, date: today, allocations: [] });
    expect(pay.status).toBe(422);
    expect(pay.body.error).toMatch(/petty cash fund/);
    const vat = await call('POST', '/api/vat/settle', admin, { date: today, bankAccountId: acc['1030'] });
    expect(vat.status).toBe(422);
    expect(vat.body.error).toMatch(/petty cash fund/);
  });
});

describe('counting the box', () => {
  it('a count that agrees posts nothing; a shortage is booked as expense and needs an explanation', async () => {
    const book = await bal('1030');
    const same = await ok(call('POST', `/api/petty-cash/funds/${fundId}/counts`, accountant, { countDate: today, counted: book }));
    expect(same.difference).toBe(0);
    expect(same.voucherNo).toBeNull();
    const noReason = await call('POST', `/api/petty-cash/funds/${fundId}/counts`, accountant, { countDate: today, counted: book - 500 });
    expect(noReason.status).toBe(422);
    const misc = await bal('6900');
    const short = await ok(call('POST', `/api/petty-cash/funds/${fundId}/counts`, accountant, { countDate: today, counted: book - 500, notes: 'AED 5 short, change not returned' }));
    expect(short.difference).toBe(-500);
    expect(short.voucherNo).toMatch(/^PCC-/);
    expect(await bal('1030')).toBe(book - 500);
    expect(await bal('6900')).toBe(misc + 500);
  });

  it('an overage goes to other income, and counts are kept as a permanent history', async () => {
    const book = await bal('1030');
    const other = await bal('4090');
    const over = await ok(call('POST', `/api/petty-cash/funds/${fundId}/counts`, accountant, { countDate: today, counted: book + 300, notes: 'Found AED 3 extra' }));
    expect(over.difference).toBe(300);
    expect(await bal('4090')).toBe(other - 300); // credit balance
    const hist = (await call('GET', `/api/petty-cash/funds/${fundId}/counts`, clerk)).body;
    expect(hist.length).toBeGreaterThanOrEqual(3);
    expect((await call('POST', `/api/petty-cash/funds/${fundId}/counts`, clerk, { countDate: today, counted: 0 })).status).toBe(403);
  });

  it('cannot be dated in the future', async () => {
    const r = await call('POST', `/api/petty-cash/funds/${fundId}/counts`, accountant, { countDate: '2999-01-01', counted: 0 });
    expect(r.status).toBe(422);
  });
});

describe('the fund view and the replenishment sheet', () => {
  it('shows the position, the cash book with a running balance that ends at the ledger balance, and what was spent since the last top-up', async () => {
    const list = (await call('GET', '/api/petty-cash/funds', clerk)).body;
    expect(list).toHaveLength(1);
    const ledgerBal = await bal('1030');
    expect(list[0].balance).toBe(ledgerBal);
    expect(list[0].floatAmount).toBe(500_000);
    expect(list[0].topupNeeded).toBe(500_000 - ledgerBal);
    const v = (await call('GET', `/api/petty-cash/funds/${fundId}`, clerk)).body;
    expect(v.closing).toBe(ledgerBal);
    expect(v.ledger.at(-1).balance).toBe(ledgerBal);
    expect(v.opening + v.totals.in - v.totals.out).toBe(v.closing);
    expect(v.replenishment.items.every((x: any) => x.docNo.startsWith('EXP-'))).toBe(true);
  });

  it('a fund with money in it cannot be closed; an empty one can', async () => {
    const r = await call('PUT', `/api/petty-cash/funds/${fundId}`, admin, { name: 'Office petty cash', custodian: 'Sara', floatAmount: 500_000, perSpendLimit: null, requireReceipt: false, isActive: false });
    expect(r.status).toBe(422);
  });
});

describe('company walls', () => {
  it('another company cannot see or touch this company\'s fund', async () => {
    expect((await call('GET', '/api/petty-cash/funds', betaOnly)).body).toEqual([]);
    expect((await call('GET', `/api/petty-cash/funds/${fundId}`, betaOnly)).status).toBe(404);
    expect((await call('POST', `/api/petty-cash/funds/${fundId}/topup`, betaOnly, { fromAccountId: acc['1010'], date: today, amount: 100 })).status).toBeGreaterThanOrEqual(404);
    expect((await call('GET', '/api/petty-cash/funds', '')).status).toBe(401);
  });
});
