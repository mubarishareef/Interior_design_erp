import { today as dubaiToday } from './ledger';
import { beforeAll, describe, expect, it } from 'vitest';
import { makeKit, type Kit } from './testkit';

let k: Kit;
let admin: string; // cookie
let accountant: string;
let clerk: string;
let viewer: string;
const ids: Record<string, string> = {};
const acc: Record<string, string> = {};
const tax: Record<string, string> = {};

const call = (method: string, url: string, cookie: string, body?: unknown) => k.call(method, url, { cookie, body });
const line = (over: Record<string, unknown> = {}) => ({
  description: 'Fit-out works phase 1', quantity: 1, unitPrice: 1_000_000, accountId: acc['4010'], taxCodeId: tax.SR, ...over,
});
const today = dubaiToday(); // the same Dubai-time date the server uses (UTC differs from midnight to 4 am)

async function newInvoice(extra: Record<string, unknown> = {}, cookie = admin) {
  return call('POST', '/api/sales-docs', cookie, { kind: 'TAX_INVOICE', customerId: ids.cust, docDate: today, lines: [line()], ...extra });
}

beforeAll(async () => {
  k = await makeKit();
  admin = await k.login('admin');
  accountant = await k.login('accountant');
  clerk = await k.login('clerk');
  viewer = await k.login('viewer');
  for (const a of (await call('GET', '/api/accounts', admin)).body) acc[a.code] = a.id;
  for (const t of (await call('GET', '/api/tax-codes', admin)).body) tax[t.code] = t.id;
  ids.cust = (await call('POST', '/api/parties', admin, { kind: 'customer', name: 'Emaar Villa Client', trn: '100200300400005' })).body.id;
  ids.supp = (await call('POST', '/api/parties', admin, { kind: 'supplier', name: 'Gulf Timber Trading', trn: '100999888777006' })).body.id;
  ids.suppNoTrn = (await call('POST', '/api/parties', admin, { kind: 'supplier', name: 'Al Noor Cleaning (unregistered)' })).body.id;
  ids.proj = (await call('POST', '/api/projects', admin, { name: 'Palm Villa Fit-out', clientId: ids.cust, contractValue: 50_000_000 })).body.id;
}, 120_000);

describe('proforma -> tax invoice', () => {
  let pf: string;
  let inv: string;

  it('a proforma gets its own number and can never be posted', async () => {
    const r = await call('POST', '/api/sales-docs', admin, { kind: 'PROFORMA', customerId: ids.cust, projectId: ids.proj, docDate: today, lines: [line()] });
    expect(r.status).toBe(200);
    pf = r.body.id;
    expect(r.body.docNo).toMatch(/^PF-\d{4}-0001$/);
    const post = await call('POST', `/api/sales-docs/${pf}/post`, admin);
    expect(post.status).toBe(422);
    expect(post.body.error).toMatch(/proforma/i);
    // and it posted nothing to the ledger
    const j = await call('GET', '/api/journals', admin);
    expect(j.body.length).toBe(0);
  });

  it('server computes totals itself (client numbers are never trusted)', async () => {
    const d = await call('GET', `/api/sales-docs/${pf}`, admin);
    expect(d.body.net).toBe(1_000_000);
    expect(d.body.vat).toBe(50_000);
    expect(d.body.gross).toBe(1_050_000);
    const tampered = await call('POST', '/api/sales-docs', admin, { kind: 'PROFORMA', customerId: ids.cust, docDate: today, lines: [line()], gross: 1, vat: 0 });
    const t = await call('GET', `/api/sales-docs/${tampered.body.id}`, admin);
    expect(t.body.gross).toBe(1_050_000);
  });

  it('converts to a linked draft invoice; posting numbers it and marks the proforma converted', async () => {
    const c = await call('POST', `/api/sales-docs/${pf}/convert`, admin, {});
    expect(c.status).toBe(200);
    inv = c.body.id;
    expect((await call('POST', `/api/sales-docs/${pf}/convert`, admin, {})).status).toBe(409); // not twice
    const draft = await call('GET', `/api/sales-docs/${inv}`, admin);
    expect(draft.body.docNo).toBeNull();
    expect(draft.body.convertedFromId).toBe(pf);
    const posted = await call('POST', `/api/sales-docs/${inv}/post`, admin);
    expect(posted.status).toBe(200);
    expect(posted.body.docNo).toMatch(/^INV-\d{4}-0001$/);
    expect((await call('GET', `/api/sales-docs/${pf}`, admin)).body.status).toBe('converted');
    expect((await call('POST', `/api/sales-docs/${inv}/post`, admin)).status).toBe(409); // never double-post
  });

  it('posts Dr receivable, Cr revenue (with project), Cr output VAT', async () => {
    const d = await call('GET', `/api/sales-docs/${inv}`, admin);
    const e = await call('GET', `/api/journals/${d.body.entryId}`, admin);
    const by = (code: string) => e.body.lines.find((l: any) => l.accountCode === code);
    expect(by('1100').debit).toBe(1_050_000);
    expect(by('4010').credit).toBe(1_000_000);
    expect(by('4010').projectCode).toBeTruthy();
    expect(by('2100').credit).toBe(50_000);
    expect(d.body.outstanding).toBe(1_050_000);
  });

  it('a posted invoice cannot be edited or deleted', async () => {
    expect((await call('PUT', `/api/sales-docs/${inv}`, admin, { kind: 'TAX_INVOICE', customerId: ids.cust, docDate: today, lines: [line({ unitPrice: 1 })] })).status).toBe(409);
    expect((await call('DELETE', `/api/sales-docs/${inv}`, admin)).status).toBe(409);
  });

  it('a clerk can save a draft but cannot post it', async () => {
    const d = await newInvoice({}, clerk);
    expect(d.status).toBe(200);
    expect(d.body.status).toBe('draft');
    expect((await call('POST', `/api/sales-docs/${d.body.id}/post`, clerk)).status).toBe(403);
    expect((await newInvoice({ postNow: true }, clerk)).status).toBe(422);
    expect((await call('POST', `/api/sales-docs/${d.body.id}/post`, accountant)).status).toBe(200);
  });

  it('a viewer cannot create anything', async () => {
    expect((await newInvoice({}, viewer)).status).toBe(403);
  });

  it('is idempotent: the same key twice makes one document', async () => {
    const key = 'idem-key-12345';
    const a = await newInvoice({ idempotencyKey: key });
    const b = await newInvoice({ idempotencyKey: key });
    expect(b.body.id).toBe(a.body.id);
    expect(b.body.duplicate).toBe(true);
  });

  it('invoice numbers are gapless: a failed post does not burn a number', async () => {
    const d = await newInvoice({ docDate: '2020-01-15' }); // no period exists for 2020
    expect((await call('POST', `/api/sales-docs/${d.body.id}/post`, admin)).status).toBe(422);
    const next = await newInvoice({ postNow: true });
    const prev = await call('GET', '/api/sales-docs?kind=TAX_INVOICE&status=posted', admin);
    const nos = prev.body.map((x: any) => Number(x.docNo.split('-')[2])).sort((a: number, b: number) => a - b);
    expect(nos).toEqual(nos.map((_: number, i: number) => i + 1)); // 1,2,3... no gaps
    expect(next.status).toBe(200);
  });

  it('rejects non-sales tax codes and non-revenue accounts', async () => {
    expect((await newInvoice({ lines: [line({ taxCodeId: tax.RC })] })).status).toBe(422);
    expect((await newInvoice({ lines: [line({ accountId: acc['5010'] })] })).status).toBe(422);
    expect((await newInvoice({ customerId: ids.supp })).status).toBe(422); // a supplier is not a customer
  });
});

describe('VAT vs non-VAT lines on one invoice', () => {
  it('splits VAT, zero-rated and a disbursement correctly', async () => {
    const r = await newInvoice({
      postNow: true,
      lines: [
        line({ description: 'Design fee', unitPrice: 200_000 }),
        line({ description: 'Export fit-out', unitPrice: 300_000, taxCodeId: tax.ZR }),
        line({ description: 'DEWA water paid for client', unitPrice: 50_000, taxCodeId: tax.DISB }),
      ],
    });
    expect(r.status).toBe(200);
    expect(r.body.net).toBe(550_000);
    expect(r.body.vat).toBe(10_000);
    const d = await call('GET', `/api/sales-docs/${r.body.id}`, admin);
    const e = await call('GET', `/api/journals/${d.body.entryId}`, admin);
    expect(e.body.lines.some((l: any) => l.accountCode === '1170' && l.credit === 50_000)).toBe(true); // clearing, not revenue
  });
});

describe('receipts and credit notes', () => {
  let inv: string;
  it('allocates a receipt to an invoice and refuses over-allocation', async () => {
    const i = await newInvoice({ postNow: true });
    inv = i.body.id;
    const over = await call('POST', '/api/settlements', admin, { kind: 'receipt', partyId: ids.cust, bankAccountId: acc['1010'], amount: 2_000_000, date: today, allocations: [{ docId: inv, amount: 2_000_000 }] });
    expect(over.status).toBe(422);
    const ok = await call('POST', '/api/settlements', admin, { kind: 'receipt', partyId: ids.cust, bankAccountId: acc['1010'], amount: 500_000, date: today, allocations: [{ docId: inv, amount: 500_000 }] });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.docNo).toMatch(/^RV-/);
    expect((await call('GET', `/api/sales-docs/${inv}`, admin)).body.outstanding).toBe(550_000);
  });

  it('keeps an on-account receipt unapplied, then applies it later', async () => {
    const r = await call('POST', '/api/settlements', admin, { kind: 'receipt', partyId: ids.cust, bankAccountId: acc['1010'], amount: 100_000, date: today });
    expect(r.body.unapplied).toBe(100_000);
    const al = await call('POST', `/api/settlements/${r.body.id}/allocate`, admin, { allocations: [{ docId: inv, amount: 100_000 }] });
    expect(al.status).toBe(200);
    expect((await call('GET', `/api/sales-docs/${inv}`, admin)).body.outstanding).toBe(450_000);
    expect((await call('POST', `/api/settlements/${r.body.id}/allocate`, admin, { allocations: [{ docId: inv, amount: 1 }] })).status).toBe(422); // nothing left to apply
  });

  it('refuses a receipt from the wrong kind of party, or into a non-bank account', async () => {
    expect((await call('POST', '/api/settlements', admin, { kind: 'receipt', partyId: ids.supp, bankAccountId: acc['1010'], amount: 100, date: today })).status).toBe(422);
    expect((await call('POST', '/api/settlements', admin, { kind: 'receipt', partyId: ids.cust, bankAccountId: acc['4010'], amount: 100, date: today })).status).toBe(422);
  });

  it('a credit note cannot exceed the invoice, and is applied automatically', async () => {
    const big = await call('POST', '/api/sales-docs', admin, { kind: 'CREDIT_NOTE', notes: 'Scope reduced', customerId: ids.cust, originalDocId: inv, docDate: today, lines: [line({ unitPrice: 5_000_000 })] });
    expect(big.status).toBe(422);
    const cn = await call('POST', '/api/sales-docs', admin, { kind: 'CREDIT_NOTE', notes: 'Scope reduced', customerId: ids.cust, originalDocId: inv, docDate: today, postNow: true, lines: [line({ unitPrice: 100_000 })] });
    expect(cn.status).toBe(200);
    expect(cn.body.docNo).toMatch(/^CN-/);
    expect((await call('GET', `/api/sales-docs/${inv}`, admin)).body.outstanding).toBe(450_000 - 105_000);
  });

  it('an invoice with receipts or credits applied cannot be voided until they are reversed', async () => {
    expect((await call('POST', `/api/sales-docs/${inv}/void`, admin, { reason: 'wrong customer' })).status).toBe(409);
  });

  it('voiding a receipt reverses the ledger and reopens the invoice', async () => {
    const list = await call('GET', `/api/settlements?kind=receipt&partyId=${ids.cust}`, admin);
    for (const s of list.body.filter((x: any) => x.status === 'posted')) await call('POST', `/api/settlements/${s.id}/void`, admin, { reason: 'bounced' });
    const d = await call('GET', `/api/sales-docs/${inv}`, admin);
    expect(d.body.outstanding).toBe(1_050_000 - 105_000); // only the credit note remains applied
  });
});

describe('purchases and expenses', () => {
  const bill = (over: Record<string, unknown> = {}) => ({
    kind: 'BILL', supplierId: ids.supp, supplierInvoiceNo: 'GT-1001', docDate: today,
    lines: [line({ description: 'Teak plywood', unitPrice: 400_000, accountId: acc['5010'] })], ...over,
  });

  it('input VAT needs the supplier TRN; with one it posts Dr expense, Dr input VAT, Cr payable', async () => {
    const noTrn = await call('POST', '/api/purchase-docs', admin, bill({ supplierId: ids.suppNoTrn, supplierInvoiceNo: 'AN-1', postNow: true }));
    expect(noTrn.status).toBe(422);
    expect(noTrn.body.error).toMatch(/TRN/);
    const ok = await call('POST', '/api/purchase-docs', admin, bill({ postNow: true }));
    expect(ok.status).toBe(200);
    expect(ok.body.docNo).toMatch(/^PINV-/);
    const d = await call('GET', `/api/purchase-docs/${ok.body.id}`, admin);
    const e = await call('GET', `/api/journals/${d.body.entryId}`, admin);
    expect(e.body.lines.find((l: any) => l.accountCode === '1200').debit).toBe(20_000);
    expect(e.body.lines.find((l: any) => l.accountCode === '2010').credit).toBe(420_000);
  });

  it('rejects the same supplier invoice number twice (duplicate bill)', async () => {
    const dup = await call('POST', '/api/purchase-docs', admin, bill());
    expect(dup.status).toBe(409);
    expect(dup.body.error).toMatch(/already recorded/);
  });

  it('flags a "non-VAT" line when the supplier actually has a TRN', async () => {
    const r = await call('POST', '/api/purchase-docs', admin, bill({ supplierInvoiceNo: 'GT-1002', lines: [line({ description: 'Site cleaning', unitPrice: 30_000, accountId: acc['6050'], taxCodeId: tax['NV-UNREG'] })] }));
    expect(r.status).toBe(200);
    expect(r.body.warnings.length).toBe(1);
    expect(r.body.warnings[0]).toMatch(/TRN/);
  });

  it('an unregistered supplier (cleaning) posts with no input VAT', async () => {
    const r = await call('POST', '/api/purchase-docs', admin, bill({ supplierId: ids.suppNoTrn, supplierInvoiceNo: 'AN-7', postNow: true, lines: [line({ description: 'Office cleaning', unitPrice: 25_000, accountId: acc['6050'], taxCodeId: tax['NV-UNREG'] })] }));
    expect(r.status).toBe(200);
    expect(r.body.vat).toBe(0);
  });

  it('a direct expense must be paid from a bank/cash account', async () => {
    const x = await call('POST', '/api/purchase-docs', admin, { kind: 'EXPENSE', payee: 'ADNOC', paidFromAccountId: acc['6010'], docDate: today, lines: [line({ accountId: acc['6040'], taxCodeId: tax.OOS })] });
    expect(x.status).toBe(422);
    const ok = await call('POST', '/api/purchase-docs', admin, { kind: 'EXPENSE', payee: 'DEWA', paidFromAccountId: acc['1010'], docDate: today, postNow: true, lines: [line({ description: 'Water bill', accountId: acc['6040'], taxCodeId: tax.OOS, unitPrice: 15_000 })] });
    expect(ok.status).toBe(200);
    expect(ok.body.docNo).toMatch(/^EXP-/);
  });

  it('pays a bill, partly, and cannot overpay it', async () => {
    const b = await call('POST', '/api/purchase-docs', admin, bill({ supplierInvoiceNo: 'GT-2000', postNow: true }));
    const pay = await call('POST', '/api/settlements', admin, { kind: 'payment', partyId: ids.supp, bankAccountId: acc['1010'], amount: 100_000, date: today, allocations: [{ docId: b.body.id, amount: 100_000 }] });
    expect(pay.status, JSON.stringify(pay.body)).toBe(200);
    expect(pay.body.docNo).toMatch(/^PV-/);
    expect((await call('GET', `/api/purchase-docs/${b.body.id}`, admin)).body.outstanding).toBe(320_000);
    expect((await call('POST', '/api/settlements', admin, { kind: 'payment', partyId: ids.supp, bankAccountId: acc['1010'], amount: 999_999, date: today, allocations: [{ docId: b.body.id, amount: 999_999 }] })).status).toBe(422);
  });
});

describe('manual journals', () => {
  it('must balance, and cannot touch receivable/payable/VAT control accounts', async () => {
    const jv = (lines: any[]) => call('POST', '/api/journals', admin, { date: today, narration: 'Owner capital introduced', lines });
    expect((await jv([{ accountId: acc['1010'], debit: 100, credit: 0 }, { accountId: acc['3010'], debit: 0, credit: 99 }])).status).toBe(422);
    expect((await jv([{ accountId: acc['1100'], debit: 100, credit: 0 }, { accountId: acc['3010'], debit: 0, credit: 100 }])).status).toBe(422);
    const ok = await jv([{ accountId: acc['1010'], debit: 5_000_000, credit: 0 }, { accountId: acc['3010'], debit: 0, credit: 5_000_000 }]);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.voucherNo).toMatch(/^JV-/);
    const rev = await call('POST', `/api/journals/${ok.body.id}/reverse`, admin, { reason: 'posted in error' });
    expect(rev.status).toBe(200);
    expect((await call('POST', `/api/journals/${ok.body.id}/reverse`, admin, { reason: 'again' })).status).toBe(409);
  });

  it('entries that came from a document cannot be reversed by hand', async () => {
    const list = await call('GET', '/api/journals?type=INV', admin);
    expect((await call('POST', `/api/journals/${list.body[0].id}/reverse`, admin, { reason: 'trying to cheat' })).status).toBe(409);
  });
});

describe('period lock', () => {
  it('a locked period rejects posting; only an admin with a reason can reopen it', async () => {
    const periods = (await call('GET', '/api/periods', admin)).body;
    const p = periods.find((x: any) => x.startDate <= today && x.endDate >= today);
    expect((await call('POST', `/api/periods/${p.id}/status`, accountant, { status: 'locked' })).status).toBe(200);
    expect((await newInvoice({ postNow: true })).status).toBe(422);
    expect((await call('POST', `/api/periods/${p.id}/status`, accountant, { status: 'open', reason: 'need to post' })).status).toBe(403);
    expect((await call('POST', `/api/periods/${p.id}/status`, admin, { status: 'open' })).status).toBe(400); // reason required
    expect((await call('POST', `/api/periods/${p.id}/status`, admin, { status: 'open', reason: 'late supplier invoice' })).status).toBe(200);
    expect((await newInvoice({ postNow: true })).status).toBe(200);
    const audit = (await call('GET', '/api/audit?entity=period', admin)).body;
    expect(audit.some((a: any) => a.action === 'reopen')).toBe(true);
  });
});

describe('tenant isolation (company A vs company B)', () => {
  let adminB: string;
  let aDoc: string;
  beforeAll(async () => {
    aDoc = (await newInvoice({ postNow: true })).body.id;
    adminB = (await k.login('admin')).toString();
    await k.call('POST', '/api/auth/company', { cookie: adminB, body: { companyId: k.companyB } });
  });

  it("company B cannot see or open company A's documents", async () => {
    expect((await call('GET', '/api/sales-docs', adminB)).body).toEqual([]);
    expect((await call('GET', `/api/sales-docs/${aDoc}`, adminB)).status).toBe(404);
    expect((await call('GET', '/api/parties', adminB)).body).toEqual([]);
    expect((await call('GET', '/api/journals', adminB)).body).toEqual([]);
  });

  it("company B cannot post, void, edit or pay against company A's records", async () => {
    expect((await call('POST', `/api/sales-docs/${aDoc}/void`, adminB, { reason: 'sabotage' })).status).toBe(404);
    expect((await call('POST', `/api/sales-docs/${aDoc}/post`, adminB)).status).toBe(404);
    expect((await call('DELETE', `/api/sales-docs/${aDoc}`, adminB)).status).toBe(404);
  });

  it("company B cannot reference company A's customer, accounts or tax codes", async () => {
    const bAcc: Record<string, string> = {};
    for (const a of (await call('GET', '/api/accounts', adminB)).body) bAcc[a.code] = a.id;
    const bTax = (await call('GET', '/api/tax-codes', adminB)).body.find((t: any) => t.code === 'SR').id;
    const mine = (await call('POST', '/api/parties', adminB, { kind: 'customer', name: 'B Customer' })).body.id;
    const withAcust = await call('POST', '/api/sales-docs', adminB, { kind: 'TAX_INVOICE', customerId: ids.cust, docDate: today, lines: [{ description: 'x', quantity: 1, unitPrice: 100, accountId: bAcc['4010'], taxCodeId: bTax }] });
    expect([422, 404]).toContain(withAcust.status);
    const withAacct = await call('POST', '/api/sales-docs', adminB, { kind: 'TAX_INVOICE', customerId: mine, docDate: today, lines: [{ description: 'x', quantity: 1, unitPrice: 100, accountId: acc['4010'], taxCodeId: bTax }] });
    expect(withAacct.status).toBe(422);
    const withAtax = await call('POST', '/api/sales-docs', adminB, { kind: 'TAX_INVOICE', customerId: mine, docDate: today, lines: [{ description: 'x', quantity: 1, unitPrice: 100, accountId: bAcc['4010'], taxCodeId: tax.SR }] });
    expect(withAtax.status).toBe(422);
    // and company B's own numbering starts at 1 independently
    const own = await call('POST', '/api/sales-docs', adminB, { kind: 'TAX_INVOICE', customerId: mine, docDate: today, postNow: true, lines: [{ description: 'x', quantity: 1, unitPrice: 100, accountId: bAcc['4010'], taxCodeId: bTax }] });
    expect(own.body.docNo).toMatch(/^INV-\d{4}-0001$/);
  });

  it("a user who belongs only to company B cannot switch to A", async () => {
    const c = await k.login('betaonly');
    expect((await k.call('POST', '/api/auth/company', { cookie: c, body: { companyId: k.companyA } })).status).toBe(403);
    // company B's own documents are visible to B's user, but none of company A's are
    const seen = (await call('GET', '/api/sales-docs', c)).body;
    expect(seen.every((d: any) => d.customerName !== 'Emaar Villa Client')).toBe(true);
  });

  it('ignores a company id smuggled in the request body or query', async () => {
    const c = await k.login('betaonly');
    const r = await call('POST', '/api/parties', c, { kind: 'customer', name: 'Smuggled', companyId: k.companyA });
    expect(r.status).toBe(200);
    const inA = await call('GET', '/api/parties?q=Smuggled', admin);
    expect(inA.body).toEqual([]);
  });
});

describe('audit trail', () => {
  it('records who did what, and cannot be changed', async () => {
    const a = (await call('GET', '/api/audit?limit=500', admin)).body;
    expect(a.length).toBeGreaterThan(20);
    expect(a.some((x: any) => x.action === 'post' && x.entity === 'sales_doc' && x.userEmail === 'admin@alpha.test')).toBe(true);
    await expect(k.owner((q) => q('delete from audit_log'))).rejects.toThrow(/append-only/);
  });
  it('is readable only by roles with audit.read', async () => {
    expect((await call('GET', '/api/audit', clerk)).status).toBe(403);
    expect((await call('GET', '/api/audit', viewer)).status).toBe(403);
  });
});

describe('user management', () => {
  it('only admins manage members; the last admin cannot be removed', async () => {
    expect((await call('GET', '/api/members', accountant)).status).toBe(403);
    const m = await call('GET', '/api/members', admin);
    expect(m.body.length).toBeGreaterThanOrEqual(6);
    const self = m.body.find((x: any) => x.email === 'admin@alpha.test');
    expect((await call('DELETE', `/api/members/${self.id}`, admin)).status).toBe(409); // cannot remove yourself
    expect((await call('PUT', `/api/members/${self.id}`, admin, { role: 'viewer' })).status).toBe(409); // last admin
  });

  it('creates a user with a policy-compliant password only', async () => {
    expect((await call('POST', '/api/members', admin, { email: 'new@alpha.test', password: 'short', role: 'clerk' })).status).toBe(400);
    const ok = await call('POST', '/api/members', admin, { email: 'new@alpha.test', password: 'Another-Strong-Pass-42', role: 'clerk' });
    expect(ok.status).toBe(200);
  });

  it('demoting a user takes effect immediately (their session ends)', async () => {
    const victim = await k.login('clerk');
    const members = (await call('GET', '/api/members', admin)).body;
    const target = members.find((x: any) => x.email === 'clerk@alpha.test');
    await call('PUT', `/api/members/${target.id}`, admin, { role: 'viewer' });
    expect((await k.call('GET', '/api/auth/me', { cookie: victim })).status).toBe(401);
  });
});


