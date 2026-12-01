import { today as dubaiToday } from './ledger';
import { beforeAll, describe, expect, it } from 'vitest';
import { makeKit, type Kit } from './testkit';

// The credit note process, end to end: rules at creation, ledger effect, VAT effect, applying leftover credit, refunding it, voiding.
let k: Kit;
let admin: string, clerk: string, accountant: string;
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
const L = (description: string, unitPrice: number, account: string, taxCode: string) => ({ description, quantity: 1, unitPrice, accountId: acc[account], taxCodeId: tax[taxCode] });
const invoice = (customerId: string, lines: any[], extra: object = {}) => ok(call('POST', '/api/sales-docs', admin, { kind: 'TAX_INVOICE', customerId, docDate: today, postNow: true, lines, ...extra }));
const creditNote = (original: string, lines: any[], extra: object = {}) =>
  call('POST', '/api/sales-docs', admin, { kind: 'CREDIT_NOTE', customerId: ids.cust, originalDocId: original, docDate: today, notes: 'Scope reduced', postNow: true, lines, ...extra });
const pay = (customerId: string, doc: { id: string }, amount: number) =>
  ok(call('POST', '/api/settlements', admin, { kind: 'receipt', partyId: customerId, bankAccountId: acc['1010'], amount, date: today, allocations: [{ docId: doc.id, amount }] }));
const tb = async () => (await call('GET', '/api/reports/trial-balance')).body;
const bal = (t: any, code: string) => { const r = t.rows.find((x: any) => x.code === code); return r ? r.debit - r.credit : 0; };
const arAging = async () => (await call('GET', '/api/reports/aging?side=ar')).body.totals;

beforeAll(async () => {
  k = await makeKit();
  [admin, clerk, accountant] = await Promise.all([k.login('admin'), k.login('clerk'), k.login('accountant')]);
  for (const a of (await call('GET', '/api/accounts')).body) acc[a.code] = a.id;
  for (const t of (await call('GET', '/api/tax-codes')).body) tax[t.code] = t.id;
  ids.cust = (await ok(call('POST', '/api/parties', admin, { kind: 'customer', name: 'Credit Client' }))).id;
  ids.other = (await ok(call('POST', '/api/parties', admin, { kind: 'customer', name: 'Other Client' }))).id;
  await ok(call('POST', '/api/journals', admin, { date: today, narration: 'Capital', lines: [{ accountId: acc['1010'], debit: 90_000_000, credit: 0 }, { accountId: acc['3010'], debit: 0, credit: 90_000_000 }] }));
}, 180_000);

describe('credit note rules', () => {
  let inv: any;
  beforeAll(async () => { inv = await invoice(ids.cust, [L('Fit-out', 1_000_000, '4010', 'SR')]); }); // 10,000 + 500 VAT = 10,500

  it('needs a reason, because the reason is printed on the document', async () => {
    const r = await creditNote(inv.id, [L('c', 10_000, '4010', 'SR')], { notes: '  ' });
    expect(r.status).toBe(422);
    expect(r.body.error).toMatch(/reason/i);
  });

  it('must refer to a posted tax invoice of the same customer, and cannot pre-date it', async () => {
    const draft = await ok(call('POST', '/api/sales-docs', admin, { kind: 'TAX_INVOICE', customerId: ids.cust, docDate: today, lines: [L('d', 1000, '4010', 'SR')] }));
    expect((await creditNote(draft.id, [L('c', 100, '4010', 'SR')])).status).toBe(422); // invoice not posted
    expect((await creditNote(inv.id, [L('c', 100, '4010', 'SR')], { customerId: ids.other })).status).toBe(422);
    expect((await creditNote(inv.id, [L('c', 100, '4010', 'SR')], { docDate: `${today.slice(0, 4)}-01-01` })).status).toBe(422);
    expect((await call('POST', '/api/sales-docs', admin, { kind: 'CREDIT_NOTE', customerId: ids.cust, docDate: today, notes: 'x y z', lines: [L('c', 100, '4010', 'SR')] })).status).toBe(422); // no original
  });

  it('can only credit VAT on value that carried VAT: a zero-rated credit against a 5% invoice is refused', async () => {
    const r = await creditNote(inv.id, [L('Zero-rated credit', 1_050_000, '4010', 'ZR')]);
    expect(r.status).toBe(422);
    expect(r.body.error).toMatch(/not on the original invoice|VAT can only be credited/);
    const tooMuchVat = await creditNote(inv.id, [L('too big', 1_100_000, '4010', 'SR')]); // more standard-rated value than carried
    expect(tooMuchVat.status).toBe(422);
  });

  it('two credit notes together can never exceed the invoice', async () => {
    const a = await creditNote(inv.id, [L('first', 600_000, '4010', 'SR')]);
    expect(a.status).toBe(200);
    const b = await creditNote(inv.id, [L('second', 500_000, '4010', 'SR')]);
    expect(b.status).toBe(422); // 6,300 + 5,250 > 10,500
    const c = await creditNote(inv.id, [L('rest', 400_000, '4010', 'SR')]);
    expect(c.status).toBe(200); // exactly the remainder
  });
});

describe('credit note ledger and VAT effect', () => {
  it('reverses revenue and VAT, reduces what the customer owes, and numbers itself CN-', async () => {
    const inv = await invoice(ids.cust, [L('Works', 2_000_000, '4010', 'SR')]); // 21,000
    const before = await tb();
    const cn = await ok(creditNote(inv.id, [L('Credit', 400_000, '4010', 'SR')])); // 4,200
    expect(cn.docNo).toMatch(/^CN-\d{4}-\d{4}$/);
    expect(cn.gross).toBe(420_000);
    const after = await tb();
    expect(bal(after, '1100') - bal(before, '1100')).toBe(-420_000); // receivable down
    expect(bal(after, '4010') - bal(before, '4010')).toBe(400_000); // revenue debited (down)
    expect(bal(after, '2100') - bal(before, '2100')).toBe(20_000); // output VAT debited (down)
    const d = (await call('GET', `/api/sales-docs/${inv.id}`)).body;
    expect(d.outstanding).toBe(2_100_000 - 420_000);
    const vr = (await call('GET', `/api/reports/vat-return?from=${today.slice(0, 7)}-01&to=${today}`)).body;
    expect(vr.reconciliation.outputDifference).toBe(0);
  });

  it('voiding the credit note restores the invoice balance and the VAT', async () => {
    const inv = await invoice(ids.cust, [L('Works', 1_000_000, '4010', 'SR')]);
    const cn = await ok(creditNote(inv.id, [L('Credit', 200_000, '4010', 'SR')]));
    expect((await call('GET', `/api/sales-docs/${inv.id}`)).body.outstanding).toBe(1_050_000 - 210_000);
    await ok(call('POST', `/api/sales-docs/${cn.id}/void`, admin, { reason: 'issued by mistake' }));
    expect((await call('GET', `/api/sales-docs/${inv.id}`)).body.outstanding).toBe(1_050_000);
    const t = await tb();
    expect(t.balanced).toBe(true);
  });

  it('a clerk may draft a credit note but not post it', async () => {
    const inv = await invoice(ids.cust, [L('Works', 100_000, '4010', 'SR')]);
    const d = await call('POST', '/api/sales-docs', clerk, { kind: 'CREDIT_NOTE', customerId: ids.cust, originalDocId: inv.id, docDate: today, notes: 'Goods returned', lines: [L('c', 10_000, '4010', 'SR')] });
    expect(d.status).toBe(200);
    expect(d.body.status).toBe('draft');
    expect((await call('POST', `/api/sales-docs/${d.body.id}/post`, clerk)).status).toBe(403);
    expect((await call('POST', `/api/sales-docs/${d.body.id}/post`, accountant)).status).toBe(200);
  });
});

describe('leftover credit: apply it to another invoice, or refund it', () => {
  let paid: any, cn: any, open: any;
  beforeAll(async () => {
    paid = await invoice(ids.cust, [L('Paid job', 1_000_000, '4010', 'SR')]);
    await pay(ids.cust, paid, 1_050_000); // fully paid
    cn = await ok(creditNote(paid.id, [L('Credit after payment', 400_000, '4010', 'SR')])); // 4,200 — nothing open to apply it to
    open = await invoice(ids.cust, [L('Next job', 500_000, '4010', 'SR')]); // 5,250 open
  });

  it('a credit on a paid invoice is held as unused customer credit, visible in the list and in aging', async () => {
    const list = (await call('GET', '/api/sales-docs?kind=CREDIT_NOTE')).body.find((x: any) => x.id === cn.id);
    expect(list.outstanding).toBe(420_000);
    const detail = (await call('GET', `/api/sales-docs/${cn.id}`)).body;
    expect(detail.creditUnapplied).toBe(420_000);
    const ag = await arAging();
    expect(ag.onAccount).toBeLessThan(0);
    const t = await tb();
    expect(ag.total).toBe(bal(t, '1100')); // aging ties to the receivable account
  });

  it('applies part of it to another open invoice of the same customer', async () => {
    const r = await ok(call('POST', `/api/sales-docs/${cn.id}/apply-credit`, admin, { allocations: [{ docId: open.id, amount: 100_000 }] }));
    expect(r.applied).toBe(100_000);
    expect(r.remaining).toBe(320_000);
    expect((await call('GET', `/api/sales-docs/${open.id}`)).body.outstanding).toBe(525_000 - 100_000);
    const d = (await call('GET', `/api/sales-docs/${cn.id}`)).body;
    expect(d.creditUnapplied).toBe(320_000);
    expect(d.applied.some((a: any) => a.source === 'applied_to' && a.amount === 100_000)).toBe(true);
    expect((await arAging()).total).toBe(bal(await tb(), '1100'));
  });

  it('refuses to apply more than is left, to another customer\'s invoice, or beyond the invoice balance', async () => {
    expect((await call('POST', `/api/sales-docs/${cn.id}/apply-credit`, admin, { allocations: [{ docId: open.id, amount: 400_000 }] })).status).toBe(422); // invoice only owes 4,250 / credit has 3,200
    const theirs = await invoice(ids.other, [L('Other', 100_000, '4010', 'SR')]);
    expect((await call('POST', `/api/sales-docs/${cn.id}/apply-credit`, admin, { allocations: [{ docId: theirs.id, amount: 1000 }] })).status).toBe(422);
    expect((await call('POST', `/api/sales-docs/${cn.id}/apply-credit`, clerk, { allocations: [{ docId: open.id, amount: 1000 }] })).status).toBe(403);
  });

  it('refunds the rest to the customer through the bank, and can refund no more than is left', async () => {
    const before = await tb();
    const r = await ok(call('POST', `/api/sales-docs/${cn.id}/refund`, admin, { bankAccountId: acc['1010'], amount: 200_000, date: today, method: 'bank_transfer', reference: 'TRF-RF-1' }));
    expect(r.docNo).toMatch(/^RF-/);
    expect(r.remaining).toBe(120_000);
    const after = await tb();
    expect(bal(after, '1010') - bal(before, '1010')).toBe(-200_000); // cash left the bank
    expect(bal(after, '1100') - bal(before, '1100')).toBe(200_000); // the customer's credit balance was used up
    expect((await call('POST', `/api/sales-docs/${cn.id}/refund`, admin, { bankAccountId: acc['1010'], amount: 500_000, date: today })).status).toBe(422);
    expect((await call('POST', `/api/sales-docs/${cn.id}/refund`, admin, { bankAccountId: acc['4010'], amount: 1000, date: today })).status).toBe(422); // not a bank account
    expect((await call('POST', `/api/sales-docs/${cn.id}/refund`, clerk, { bankAccountId: acc['1010'], amount: 1000, date: today })).status).toBe(403);
    expect((await arAging()).total).toBe(bal(await tb(), '1100'));
    const d = (await call('GET', `/api/sales-docs/${cn.id}`)).body;
    expect(d.creditUnapplied).toBe(120_000);
    expect(d.applied.some((a: any) => a.source === 'refund')).toBe(true);
  });

  it('a credit note that was partly refunded cannot be voided until the refund is voided', async () => {
    expect((await call('POST', `/api/sales-docs/${cn.id}/void`, admin, { reason: 'try' })).status).toBe(409);
    const refund = (await call('GET', '/api/settlements?kind=refund')).body[0];
    expect(refund.docNo).toMatch(/^RF-/);
    await ok(call('POST', `/api/settlements/${refund.id}/void`, admin, { reason: 'wrong bank' }));
    expect((await call('GET', `/api/sales-docs/${cn.id}`)).body.creditUnapplied).toBe(320_000); // credit is back
    expect((await arAging()).total).toBe(bal(await tb(), '1100'));
  });

  it('voiding the credit note releases what it was applied to', async () => {
    await ok(call('POST', `/api/sales-docs/${cn.id}/void`, admin, { reason: 'credit withdrawn' }));
    expect((await call('GET', `/api/sales-docs/${open.id}`)).body.outstanding).toBe(525_000); // the invoice owes its full amount again
    const t = await tb();
    expect(t.balanced).toBe(true);
    expect((await arAging()).total).toBe(bal(t, '1100'));
  });
});
