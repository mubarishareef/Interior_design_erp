import { beforeAll, describe, expect, it } from 'vitest';
import { today as serverToday } from './ledger';
import { makeKit, PW, type Kit } from './testkit';

// Regression tests for every finding of the independent security and accounting reviews.
let k: Kit;
let admin: string, accountant: string, accpay: string, hr: string, viewer: string;
const acc: Record<string, string> = {};
const tax: Record<string, string> = {};
const ids: Record<string, string> = {};
const today = serverToday();
const Y = Number(today.slice(0, 4));
const call = (m: string, u: string, cookie = admin, body?: unknown) => k.call(m, u, { cookie, body });
const ok = async (p: Promise<{ status: number; body: any }>) => {
  const r = await p;
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
const L = (description: string, unitPrice: number, account: string, taxCode: string, extra: object = {}) => ({ description, quantity: 1, unitPrice, accountId: acc[account], taxCodeId: tax[taxCode], ...extra });
const periodEnd = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0)).toISOString().slice(0, 10);

function multipart(filename: string, content: Buffer | string) {
  const boundary = '----rev' + Math.random().toString(16).slice(2);
  const body = Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`), Buffer.isBuffer(content) ? content : Buffer.from(content), Buffer.from(`\r\n--${boundary}--\r\n`)]);
  return { body, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}
const csvUpload = (url: string, content: string | Buffer, cookie = admin) => {
  const m = multipart('data.csv', content);
  return k.call('POST', url, { cookie, body: m.body, headers: m.headers });
};

beforeAll(async () => {
  k = await makeKit();
  [admin, accountant, accpay, hr, viewer] = await Promise.all(['admin', 'accountant', 'accpay', 'hr', 'viewer'].map((u) => k.login(u)));
  for (const a of (await call('GET', '/api/accounts')).body) acc[a.code] = a.id;
  for (const t of (await call('GET', '/api/tax-codes')).body) tax[t.code] = t.id;
  ids.cust = (await ok(call('POST', '/api/parties', admin, { kind: 'customer', name: 'Review Client' }))).id;
  ids.supp = (await ok(call('POST', '/api/parties', admin, { kind: 'supplier', name: 'Review Supplier', trn: '100999888777006' }))).id;
  ids.rcSupp = (await ok(call('POST', '/api/parties', admin, { kind: 'supplier', name: 'Overseas Studio' }))).id;
  await ok(call('POST', '/api/journals', admin, { date: `${Y}-01-02`, narration: 'Capital', lines: [{ accountId: acc['1010'], debit: 90_000_000, credit: 0 }, { accountId: acc['3010'], debit: 0, credit: 90_000_000 }] }));
}, 180_000);

describe('SECURITY — payroll is not readable through the ledger', () => {
  let empA: string, empB: string;
  it('posts payroll as ONE line per project, never per employee', async () => {
    empA = (await ok(call('POST', '/api/employees', hr, { name: 'Alice Smith', basic: 950_000, joinDate: '2020-01-01' }))).id;
    empB = (await ok(call('POST', '/api/employees', hr, { name: 'Bob Jones', basic: 300_000, joinDate: '2020-01-01' }))).id;
    await ok(call('POST', '/api/payroll/runs', hr, { period: today.slice(0, 7) }));
    const rows = await k.owner((q) => q(`select l.debit, l.account_id from journal_lines l join journal_entries e on e.id = l.entry_id where e.type = 'PAY' and l.debit > 0`));
    expect(rows).toHaveLength(1); // 2 employees -> 1 salary line
    expect(rows[0].debit).toBe(1_250_000);
    const eosb = await k.owner((q) => q(`select count(*)::int n from journal_lines l join journal_entries e on e.id = l.entry_id where e.type = 'EOSB' and l.debit > 0`));
    expect(eosb[0].n).toBe(1);
  });

  it('viewers and plain accountants cannot open payroll journal entries or list them', async () => {
    for (const who of [viewer, accountant]) {
      const list = (await call('GET', '/api/journals', who)).body;
      expect(list.some((e: any) => e.type === 'PAY' || e.type === 'EOSB')).toBe(false);
      const some = (await k.owner((q) => q(`select id from journal_entries where type = 'PAY' limit 1`)))[0].id;
      expect((await call('GET', `/api/journals/${some}`, who)).status).toBe(404);
    }
    const all = (await call('GET', '/api/journals', accpay)).body;
    expect(all.some((e: any) => e.type === 'PAY')).toBe(true); // people with payroll access still can
  });

  it('the general ledger collapses payroll to one line without payroll access', async () => {
    const gl = (await call('GET', `/api/reports/general-ledger?accountId=${acc['6010']}&from=${Y}-01-01&to=${periodEnd}`, viewer)).body;
    expect(gl.rows.filter((r: any) => r.type === 'PAY')).toHaveLength(1);
    expect(gl.rows[0].projectCode ?? null).toBeNull();
  });
});

describe('SECURITY — Excel/CSV import hardening', () => {
  it('rejects a workbook whose archive declares an enormous unpacked size (zip bomb) without crashing', async () => {
    const name = Buffer.from('xl/workbook.xml');
    const cd = Buffer.alloc(46 + name.length);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt32LE(900_000_000, 24); cd.writeUInt16LE(name.length, 28); name.copy(cd, 46);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10); eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(4 + name.length, 16);
    const zip = Buffer.concat([Buffer.from('PK\u0003\u0004'), name, cd, eocd]);
    const m = multipart('bomb.xlsx', zip);
    const r = await k.call('POST', '/api/import/parties', { cookie: admin, body: m.body, headers: m.headers });
    expect(r.status).toBe(400);
    expect((await k.call('GET', '/api/health')).status).toBe(200); // still alive
  });

  it('semicolon files use decimal commas; comma files with unquoted thousands are refused instead of mis-read', async () => {
    const eu = await ok(csvUpload(`/api/import/opening-balances?asOf=${Y}-01-01&commit=1`, 'account;debit;credit\n1020;1.234,50;\n3010;;1.234,50\n'));
    expect(eu.errors).toEqual([]);
    expect(eu.summary.debit).toBe(123_450);
    const bad = await csvUpload(`/api/import/opening-balances?asOf=${Y}-01-01`, 'account,debit,credit\n1020,12,345.00,\n3010,,12345.00\n');
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/more columns/);
  });

  it('opening balances can be redone after the first load was reversed, and VAT accounts may carry an opening balance', async () => {
    const first = (await call('GET', '/api/journals?type=OB')).body[0];
    await ok(call('POST', `/api/journals/${first.id}/reverse`, admin, { reason: 'wrong date' }));
    const again = await ok(csvUpload(`/api/import/opening-balances?asOf=${Y}-01-02&commit=1`, 'account,debit,credit\n1020,500.00,\n2100,,500.00\n'));
    expect(again.errors).toEqual([]);
  });
});

describe('ACCOUNTING — paying the FTA, Box 3, and registers that tie', () => {
  it('settles VAT: clears the VAT accounts into the bank, and cannot be run twice', async () => {
    await ok(call('POST', '/api/sales-docs', admin, { kind: 'TAX_INVOICE', customerId: ids.cust, docDate: today, postNow: true, lines: [L('Works', 2_000_000, '4010', 'SR')] }));
    await ok(call('POST', '/api/purchase-docs', admin, { kind: 'BILL', supplierId: ids.supp, supplierInvoiceNo: 'RV-1', docDate: today, postNow: true, lines: [L('Timber', 400_000, '5010', 'SR')] }));
    const before = (await call('GET', '/api/vat/balance')).body;
    expect(before.netPayable).toBeGreaterThan(0);
    const s = await ok(call('POST', '/api/vat/settle', admin, { date: today, bankAccountId: acc['1010'], reference: 'FTA Q-test' }));
    expect(s.netPayable).toBe(before.netPayable);
    const after = (await call('GET', '/api/vat/balance')).body;
    expect(after.netPayable).toBe(0);
    expect(after.output).toBe(0);
    expect((await call('POST', '/api/vat/settle', admin, { date: today, bankAccountId: acc['1010'] })).status).toBe(422); // nothing left
    // the settlement is not "VAT activity": the return still ties to the ledger
    const vr = (await call('GET', `/api/reports/vat-return?from=${today.slice(0, 7)}-01&to=${today}`)).body;
    expect(vr.reconciliation).toEqual({ outputDifference: 0, inputDifference: 0, reverseChargeDifference: 0 });
    expect((await call('POST', '/api/vat/settle', viewer, { date: today, bankAccountId: acc['1010'] })).status).toBe(403);
  });

  it('reverse charge is reported in Box 3 (output) AND Box 10 (input)', async () => {
    await ok(call('POST', '/api/purchase-docs', admin, { kind: 'BILL', supplierId: ids.rcSupp, supplierInvoiceNo: 'MI-1', docDate: today, postNow: true, lines: [L('Design services', 1_000_000, '6070', 'RC')] }));
    const vr = (await call('GET', `/api/reports/vat-return?from=${today.slice(0, 7)}-01&to=${today}`)).body;
    const box = (b: string) => vr.boxes.find((x: any) => x.box === b);
    expect(box('sales:3').base).toBe(1_000_000);
    expect(box('sales:3').vat).toBe(50_000);
    expect(box('purchases:10').vat).toBe(50_000);
  });

  it('a document voided in a LATER period: register, return and ledger all agree in both months', async () => {
    const prev = `${Y}-${String(Number(today.slice(5, 7)) - 1 || 1).padStart(2, '0')}`;
    const prevMonth = Number(today.slice(5, 7)) > 1;
    if (!prevMonth) return; // January: no previous month in the same year
    const d = `${prev}-15`;
    const inv = await ok(call('POST', '/api/sales-docs', admin, { kind: 'TAX_INVOICE', customerId: ids.cust, docDate: d, postNow: true, lines: [L('To be voided', 1_000_000, '4010', 'SR')] }));
    await ok(call('POST', `/api/sales-docs/${inv.id}/void`, admin, { reason: 'wrong client', date: today }));
    const range = (from: string, to: string) => `from=${from}&to=${to}`;
    const prevEnd = new Date(Date.UTC(Y, Number(today.slice(5, 7)) - 1, 0)).toISOString().slice(0, 10);
    for (const [from, to] of [[`${prev}-01`, prevEnd], [`${today.slice(0, 7)}-01`, today]]) {
      const ret = (await call('GET', `/api/reports/vat-return?${range(from, to)}`)).body;
      const reg = (await call('GET', `/api/reports/vat-register?side=sales&${range(from, to)}`)).body;
      expect(reg.totals.vat).toBe(ret.totals.outputVat); // register == return, always
      expect(ret.reconciliation.outputDifference).toBe(0);
    }
    const reg = (await call('GET', `/api/reports/vat-register?side=sales&${range(`${today.slice(0, 7)}-01`, today)}`)).body;
    expect(reg.rows.some((r: any) => r.isVoid && r.vat === -50_000)).toBe(true);
  });

  it('a void cannot be dated before the document it voids', async () => {
    const inv = await ok(call('POST', '/api/sales-docs', admin, { kind: 'TAX_INVOICE', customerId: ids.cust, docDate: today, postNow: true, lines: [L('x', 10_000, '4010', 'SR')] }));
    expect((await call('POST', `/api/sales-docs/${inv.id}/void`, admin, { reason: 'backdated', date: `${Y}-01-03` })).status).toBe(422);
  });
});

describe('ACCOUNTING — year-aware trial balance and as-at aging', () => {
  it('last year\'s profit sits in retained earnings; trial balance, P&L and balance sheet agree', async () => {
    await ok(call('POST', '/api/sales-docs', admin, { kind: 'TAX_INVOICE', customerId: ids.cust, docDate: `${Y - 1}-06-15`, postNow: true, lines: [L('Last year job', 3_000_000, '4010', 'ZR')] }));
    const tb = (await call('GET', `/api/reports/trial-balance?asOf=${today}`)).body;
    expect(tb.balanced).toBe(true);
    expect(tb.retainedFromPriorYears).toBe(3_000_000);
    expect(tb.rows.find((r: any) => r.code === '3030').credit).toBe(3_000_000);
    const bs = (await call('GET', `/api/reports/balance-sheet?asOf=${today}`)).body;
    expect(bs.balanced).toBe(true);
    const gl = (await call('GET', `/api/reports/general-ledger?accountId=${acc['4010']}&from=${Y}-01-01&to=${today}`)).body;
    expect(gl.opening).toBe(0); // a revenue account starts the new year at zero
  });

  it('as-at aging: an on-account receipt applied later is "on account" until the day it was applied', async () => {
    const inv = await ok(call('POST', '/api/sales-docs', admin, { kind: 'TAX_INVOICE', customerId: ids.cust, docDate: `${Y - 1}-01-05`, postNow: true, lines: [L('Jan job', 1_000_000, '4010', 'ZR')] }));
    const rcpt = await ok(call('POST', '/api/settlements', admin, { kind: 'receipt', partyId: ids.cust, bankAccountId: acc['1010'], amount: 1_000_000, date: `${Y - 1}-01-10` }));
    await ok(call('POST', `/api/settlements/${rcpt.id}/allocate`, admin, { allocations: [{ docId: inv.id, amount: 1_000_000 }] })); // applied today
    const aging = async (asOf: string) => (await call('GET', `/api/reports/aging?side=ar&asOf=${asOf}`)).body;
    const jan31 = await aging(`${Y - 1}-01-31`);
    const row = jan31.rows.find((r: any) => r.partyName === 'Review Client');
    expect(row.invoices.some((i: any) => i.docNo === inv.docNo)).toBe(true); // still open then
    expect(row.onAccount).toBe(-1_000_000); // and the money was on account
    const now = await aging(today);
    expect((now.rows.find((r: any) => r.partyName === 'Review Client')?.invoices ?? []).some((i: any) => i.docNo === inv.docNo)).toBe(false);
  });

  it('Dubai date: today() is a plain YYYY-MM-DD', () => {
    expect(serverToday()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('ACCOUNTING — payroll corrections and vehicles', () => {
  it('paid payroll can be reversed (wrong bank) and paid again', async () => {
    const m = `${Y + 1}-02`;
    const run = await ok(call('POST', '/api/payroll/runs', hr, { period: m, runDate: `${m}-28` }));
    await ok(call('POST', `/api/payroll/runs/${run.id}/pay`, admin, { bankAccountId: acc['1020'], date: `${m}-28` }));
    expect((await call('POST', `/api/payroll/runs/${run.id}/unpay`, admin, { reason: 'wrong bank account', date: `${m}-28` })).status).toBe(200);
    expect((await call('GET', `/api/payroll/runs/${run.id}`, hr)).body.status).toBe('posted');
    expect((await call('POST', `/api/payroll/runs/${run.id}/pay`, admin, { bankAccountId: acc['1010'], date: `${m}-28` })).status).toBe(200);
  });

  it('a leaver is paid for their final month, and a stray deduction is refused', async () => {
    const m = `${Y + 1}-04`;
    const leaver = (await ok(call('POST', '/api/employees', hr, { name: 'Leaver One', basic: 200_000, joinDate: '2021-01-01', endDate: `${m}-10`, status: 'inactive' }))).id;
    const preview = (await call('POST', '/api/payroll/preview', hr, { period: m })).body;
    expect(preview.lines.some((l: any) => l.employeeId === leaver)).toBe(true);
    const stray = await call('POST', '/api/payroll/runs', hr, { period: m, runDate: `${m}-28`, deductions: [{ employeeId: '30000000-0000-4000-8000-000000000000', amount: 100 }] });
    expect(stray.status).toBe(422);
  });

  it('depreciation honours depreciation already booked before this system', async () => {
    const v = (await ok(call('POST', '/api/vehicles', admin, { plate: 'DXB X 1', purchaseDate: '2021-01-01', purchaseCost: 6_000_000, openingAccumulated: 5_950_000 }))).id;
    const m = `${Y + 1}-05`;
    const r = await ok(call('POST', '/api/vehicles/depreciation', admin, { period: m }));
    expect(r.total).toBe(50_000); // only what is left (60,000 - 59,500), not a fresh 100,000
    expect(v).toBeTruthy();
  });

  it('a vehicle cost with a malformed supplier TRN is a clean 400, not a server error', async () => {
    const veh = (await call('GET', '/api/vehicles', admin)).body[0].id;
    const r = await call('POST', `/api/vehicles/${veh}/costs`, admin, { date: today, category: 'fuel', amount: 1000, taxCodeId: tax.SR, paidFromAccountId: acc['1010'], supplierTrn: '123' });
    expect(r.status).toBe(400);
  });
});

describe('ACCOUNTING — guards', () => {
  it('a tax code that has postings cannot change treatment or rate (that would restate filed returns)', async () => {
    const sr = (await call('GET', '/api/tax-codes')).body.find((t: any) => t.code === 'SR');
    const r = await call('PUT', `/api/tax-codes/${sr.id}`, admin, { code: 'SR', name: 'Standard', treatment: 'standard', rateBp: 1000, vatBox: '1b', vatBoxPurchase: '9' });
    expect(r.status).toBe(409);
    expect((await call('PUT', `/api/tax-codes/${sr.id}`, admin, { code: 'SR', name: 'Standard rated (5%)', treatment: 'standard', rateBp: 500, vatBox: '1b', vatBoxPurchase: '9' })).status).toBe(200); // renaming is fine
  });

  it('duplicate supplier invoice numbers are caught regardless of case and spaces', async () => {
    await ok(call('POST', '/api/purchase-docs', admin, { kind: 'BILL', supplierId: ids.supp, supplierInvoiceNo: 'INV-001', docDate: today, lines: [L('a', 1000, '5010', 'SR')] }));
    const dup = await call('POST', '/api/purchase-docs', admin, { kind: 'BILL', supplierId: ids.supp, supplierInvoiceNo: ' inv-001 ', docDate: today, lines: [L('a', 1000, '5010', 'SR')] });
    expect(dup.status).toBe(409);
  });

  it('manual journals cannot touch customer advances, disbursement clearing, salaries payable or the EOSB provision', async () => {
    for (const code of ['2040', '1170', '2200', '2220']) {
      const r = await call('POST', '/api/journals', admin, { date: today, narration: 'sneaky', lines: [{ accountId: acc[code], debit: 100, credit: 0 }, { accountId: acc['3010'], debit: 0, credit: 100 }] });
      expect(r.status, code).toBe(422);
    }
  });

  it('two credit notes cannot both exceed the invoice (the original is locked while checking)', async () => {
    const inv = await ok(call('POST', '/api/sales-docs', admin, { kind: 'TAX_INVOICE', customerId: ids.cust, docDate: today, postNow: true, lines: [L('Big', 100_000, '4010', 'ZR')] }));
    const cn = (amount: number) => call('POST', '/api/sales-docs', admin, { kind: 'CREDIT_NOTE', notes: 'Scope reduced', customerId: ids.cust, originalDocId: inv.id, docDate: today, postNow: true, lines: [L('credit', amount, '4010', 'ZR')] });
    const [a, b] = await Promise.all([cn(60_000), cn(60_000)]);
    expect([a.status, b.status].sort()).toEqual([200, 422]);
  });

  it('the append-only tables cannot be emptied with TRUNCATE, even by the database owner', async () => {
    await expect(k.owner((q) => q('truncate journal_lines'))).rejects.toThrow(/append-only|not allowed/i);
    await expect(k.owner((q) => q('truncate audit_log'))).rejects.toThrow(/append-only|not allowed/i);
  });
});

describe('SECURITY — authentication and users', () => {
  it('login lockout is atomic: a burst of parallel wrong guesses still locks the account', async () => {
    await Promise.all(Array.from({ length: 12 }, () => k.call('POST', '/api/auth/login', { body: { email: 'viewer@alpha.test', password: 'wrong-wrong-wrong-1' } })));
    const u = (await k.db.tx((q) => q(`select locked_until from users where email = 'viewer@alpha.test'`)))[0];
    expect(u.locked_until).not.toBeNull();
    expect((await k.call('POST', '/api/auth/login', { body: { email: 'viewer@alpha.test', password: PW } })).status).toBe(401);
  });

  it('a percent-encoded /api path cannot skip the CSRF and auth hooks', async () => {
    const r = await k.call('POST', '/%61pi/auth/login', { csrf: false, body: { email: 'admin@alpha.test', password: PW } });
    expect(r.status).toBe(403);
    expect((await k.call('GET', '/%61pi/members')).status).toBe(401);
  });

  it('adding a user looks identical whether or not the email exists elsewhere (no enumeration)', async () => {
    const strong = 'Another-Strong-Pass-77';
    const a = await call('POST', '/api/members', admin, { email: 'brandnew@alpha.test', password: strong, role: 'clerk' });
    const b = await call('POST', '/api/members', admin, { email: 'beta@beta.test', password: strong, role: 'clerk' }); // exists in company B only
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(Object.keys(a.body)).toEqual(Object.keys(b.body));
    const weakNew = await call('POST', '/api/members', admin, { email: 'x1@alpha.test', password: 'short', role: 'clerk' });
    const weakOld = await call('POST', '/api/members', admin, { email: 'beta@beta.test', password: 'short', role: 'clerk' });
    expect(weakNew.status).toBe(400);
    expect(weakOld.status).toBe(400);
  });

  it("deactivating a user in company A does not switch them off in company B", async () => {
    const adminB = await k.login('admin');
    await k.call('POST', '/api/auth/company', { cookie: adminB, body: { companyId: k.companyB } });
    const members = (await call('GET', '/api/members', admin)).body;
    const target = members.find((m: any) => m.email === 'beta@beta.test');
    await ok(call('PUT', `/api/members/${target.id}`, admin, { isActive: false }));
    const betaCookie = await k.login('betaonly'); // still signs in to their own company
    expect((await k.call('GET', '/api/auth/me', { cookie: betaCookie })).status).toBe(200);
    const mine = (await call('GET', '/api/members', adminB)).body.find((m: any) => m.email === 'beta@beta.test');
    expect(mine.isActive).toBe(true);
  });

  it('an administrator cannot be demoted through the add-user path when they are the last one', async () => {
    const r = await call('POST', '/api/members', admin, { email: 'admin@alpha.test', password: 'Another-Strong-Pass-77', role: 'viewer' });
    expect(r.status).toBe(409);
  });

  it('malformed query values are a 400, not a 500', async () => {
    expect((await call('GET', '/api/sales-docs?from=not-a-date')).status).toBe(400);
    expect((await call('GET', '/api/audit?limit=-5')).status).toBe(200);
  });

  it('encrypted IBAN is bound to its employee: moving ciphertext to another employee does not decrypt', async () => {
    const e1 = (await ok(call('POST', '/api/employees', hr, { name: 'Cipher One', basic: 100_000, iban: 'AE000000000000000000001' }))).id;
    const e2 = (await ok(call('POST', '/api/employees', hr, { name: 'Cipher Two', basic: 100_000, iban: 'AE000000000000000000002' }))).id;
    expect((await call('GET', `/api/employees/${e1}/sensitive`, hr)).body.iban).toBe('AE000000000000000000001');
    await k.owner((q) => q('update employees set iban_enc = (select iban_enc from employees where id = $1) where id = $2', [e1, e2]));
    const r = await call('GET', `/api/employees/${e2}/sensitive`, hr);
    expect(r.status === 200 ? r.body.iban : null).not.toBe('AE000000000000000000001'); // swapped value does not open
  });

  it('only people who may manage vehicles can list employee names', async () => {
    expect((await call('GET', '/api/lookups/employees', viewer)).status).toBe(403);
    expect((await call('GET', '/api/lookups/employees', accountant)).status).toBe(200);
  });
});
