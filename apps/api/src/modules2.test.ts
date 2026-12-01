import { beforeAll, describe, expect, it } from 'vitest';
import { today as dubaiToday } from './ledger';
import { makeKit, type Kit } from './testkit';

let k: Kit;
let admin: string, accountant: string, accpay: string, hr: string, clerk: string, viewer: string;
const acc: Record<string, string> = {};
const tax: Record<string, string> = {};
const ids: Record<string, string> = {};
const today = dubaiToday(); // the same Dubai-time date the server uses (UTC differs from midnight to 4 am)
const period = today.slice(0, 7);
const periodEnd = new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5, 7)), 0)).toISOString().slice(0, 10); // payroll/depreciation are dated at month end
const call = (m: string, u: string, cookie = admin, body?: unknown) => k.call(m, u, { cookie, body });
const ok = async (p: Promise<{ status: number; body: any }>) => {
  const r = await p;
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};

/** Build a multipart/form-data body by hand (no extra dependency). */
function multipart(filename: string, content: Buffer | string, field = 'file') {
  const boundary = '----ibtest' + Math.random().toString(16).slice(2);
  const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`);
  const body = Buffer.concat([head, Buffer.isBuffer(content) ? content : Buffer.from(content), Buffer.from(`\r\n--${boundary}--\r\n`)]);
  return { body, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}
const upload = (url: string, cookie: string, filename: string, content: Buffer | string) => {
  const m = multipart(filename, content);
  return k.call('POST', url, { cookie, body: m.body, headers: m.headers });
};
const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from('1 0 obj<<>>endobj\n%%EOF')]);

beforeAll(async () => {
  k = await makeKit();
  [admin, accountant, accpay, hr, clerk, viewer] = await Promise.all(['admin', 'accountant', 'accpay', 'hr', 'clerk', 'viewer'].map((u) => k.login(u)));
  for (const a of (await call('GET', '/api/accounts')).body) acc[a.code] = a.id;
  for (const t of (await call('GET', '/api/tax-codes')).body) tax[t.code] = t.id;
  ids.proj = (await ok(call('POST', '/api/projects', admin, { name: 'Marina Tower Fit-out' }))).id;
  ids.supp = (await ok(call('POST', '/api/parties', admin, { kind: 'supplier', name: 'ENOC Fuel', trn: '100999888777006' }))).id;
  await ok(call('POST', '/api/journals', admin, { date: today, narration: 'Capital', lines: [{ accountId: acc['1010'], debit: 50_000_000, credit: 0 }, { accountId: acc['3010'], debit: 0, credit: 50_000_000 }] }));
}, 120_000);

describe('employees: salary and ID data are HR-only, enforced on the server', () => {
  it('only roles with payroll access can read or write employees', async () => {
    const e = { name: 'Rashid Khan', designation: 'Site supervisor', basic: 500_000, housing: 100_000, transport: 30_000, otherAllowance: 20_000, joinDate: '2022-03-01', iban: 'AE070331234567890123456', emiratesId: '784-1990-1234567-1', visaExpiry: new Date(Date.now() + 20 * 86400_000).toISOString().slice(0, 10), projectId: ids.proj };
    expect((await call('POST', '/api/employees', clerk, e)).status).toBe(403);
    expect((await call('POST', '/api/employees', accountant, e)).status).toBe(403);
    expect((await call('GET', '/api/employees', accountant)).status).toBe(403); // an accountant alone cannot see salaries
    expect((await call('GET', '/api/employees', viewer)).status).toBe(403);
    ids.emp = (await ok(call('POST', '/api/employees', hr, e))).id;
    expect((await call('GET', '/api/employees', accpay)).status).toBe(200); // accountant WITH the payroll flag
    expect((await call('GET', '/api/employees', hr)).body[0].gross).toBe(650_000);
  });

  it('IBAN and ID numbers are encrypted at rest, masked in lists, and every reveal is audited', async () => {
    const raw = await k.owner((q) => q('select iban_enc, eid_no_enc from employees'));
    expect(raw[0].iban_enc).not.toContain('AE07');
    expect(raw[0].iban_enc).toMatch(/^v2:/); // v2 = bound to the employee id
    expect(raw[0].eid_no_enc).not.toContain('784');
    const list = (await call('GET', '/api/employees', hr)).body[0];
    expect(list.ibanMasked).toMatch(/3456$/);
    expect(JSON.stringify(list)).not.toContain('AE0703312');
    const s = (await call('GET', `/api/employees/${ids.emp}/sensitive`, hr)).body;
    expect(s.iban).toBe('AE070331234567890123456');
    const audit = (await call('GET', '/api/audit?entity=employee', admin)).body;
    expect(audit.some((a: any) => a.action === 'view_sensitive')).toBe(true);
  });

  it('pay figures never appear in the audit log', async () => {
    const audit = JSON.stringify((await call('GET', '/api/audit?limit=500', admin)).body);
    expect(audit).not.toContain('500000');
    expect(audit).not.toContain('AE07');
  });

  it('a name-only lookup is available for pickers without exposing pay', async () => {
    const l = await call('GET', '/api/lookups/employees', accountant);
    expect(l.status).toBe(200);
    expect(Object.keys(l.body[0]).sort()).toEqual(['code', 'id', 'name']);
  });

  it('lists documents about to expire and estimates end-of-service', async () => {
    const x = (await call('GET', '/api/employees-expiries?days=60', hr)).body;
    expect(x.find((e: any) => e.doc === 'Residence visa').daysLeft).toBeLessThanOrEqual(20);
    const g = (await call('GET', `/api/employees/${ids.emp}/gratuity`, hr)).body;
    expect(g.yearsOfService).toBeGreaterThan(3);
    expect(g.estimate).toBeGreaterThan(0);
    expect(g.note).toMatch(/labour consultant/);
  });
});

describe('payroll', () => {
  let run: string;
  it('runs from the employee master; amounts sent by the browser are ignored', async () => {
    const pv = (await call('POST', '/api/payroll/preview', hr, { period })).body;
    expect(pv.totals.gross).toBe(650_000);
    const r = await call('POST', '/api/payroll/runs', hr, { period, lines: [{ employeeId: ids.emp, basic: 1, allowances: 1 }], deductions: [{ employeeId: ids.emp, amount: 50_000 }] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    run = r.body.id;
    expect(r.body.gross).toBe(650_000);
    expect(r.body.net).toBe(600_000);
    expect(r.body.gratuityProvision).toBeGreaterThan(0);
    expect((await call('POST', '/api/payroll/runs', hr, { period })).status).toBe(409); // not twice for the same month
  });

  it('posts salary expense by project, advance recovery, net payable, and the gratuity provision', async () => {
    const tb = (await call('GET', `/api/reports/trial-balance?asOf=${periodEnd}`, admin)).body;
    const row = (c: string) => tb.rows.find((x: any) => x.code === c);
    expect(row('6010').debit).toBe(650_000);
    expect(row('2200').credit).toBe(600_000);
    expect(row('1140').credit).toBe(50_000);
    expect(row('6015').debit).toBe(row('2220').credit);
    expect(tb.balanced).toBe(true);
    const pl = (await call('GET', `/api/reports/profit-loss?projectId=${ids.proj}&to=${periodEnd}`, admin)).body;
    expect(pl.totals.overhead).toBeGreaterThanOrEqual(650_000); // salary cost reaches the project
  });

  it('an HR user cannot pay; an administrator can, and cash leaves the bank', async () => {
    expect((await call('POST', `/api/payroll/runs/${run}/pay`, hr, { bankAccountId: acc['1010'] })).status).toBe(403);
    const p = await call('POST', `/api/payroll/runs/${run}/pay`, admin, { bankAccountId: acc['1010'] });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body.net).toBe(600_000);
    expect((await call('POST', `/api/payroll/runs/${run}/pay`, admin, { bankAccountId: acc['1010'] })).status).toBe(409); // not twice
    const tb = (await call('GET', `/api/reports/trial-balance?asOf=${periodEnd}`, admin)).body;
    expect(tb.rows.find((x: any) => x.code === '2200')).toBeUndefined(); // salaries payable cleared
    expect((await call('POST', `/api/payroll/runs/${run}/void`, admin, { reason: 'test void' })).status).toBe(409); // paid payroll can't be voided
  });

  it('payroll reports are visible only with payroll access', async () => {
    expect((await call('GET', '/api/payroll/runs', accountant)).status).toBe(403);
    expect((await call('GET', '/api/reports/payroll-summary', viewer)).status).toBe(403);
    const s = (await call('GET', `/api/reports/payroll-summary?to=${periodEnd}`, accpay)).body;
    expect(s.totals.net).toBe(600_000);
    expect(s.byProject[0].projectCode).toBeTruthy();
  });

  it('dual control: the person who ran payroll cannot also approve the payment', async () => {
    await ok(call('PUT', '/api/company', admin, { name: 'Alpha Interiors LLC', trn: '100000000000001', dualControl: true }));
    const next = Number(period.slice(5)) === 12 ? `${Number(period.slice(0, 4)) + 1}-01` : `${period.slice(0, 4)}-${String(Number(period.slice(5)) + 1).padStart(2, '0')}`;
    const r = await ok(call('POST', '/api/payroll/runs', admin, { period: next })); // admin creates...
    const self = await call('POST', `/api/payroll/runs/${r.id}/pay`, admin, { bankAccountId: acc['1010'] });
    expect(self.status).toBe(403); // ...and may not approve their own run
    expect(self.body.error).toMatch(/dual control/i);
    const other = await call('POST', `/api/payroll/runs/${r.id}/pay`, accpay, { bankAccountId: acc['1010'] });
    expect(other.status, JSON.stringify(other.body)).toBe(200);
    await ok(call('PUT', '/api/company', admin, { name: 'Alpha Interiors LLC', trn: '100000000000001', dualControl: false }));
  });

  it('a voided payroll frees the month so it can be run again', async () => {
    const m2 = `${Number(period.slice(0, 4)) + 1}-03`;
    const r = await ok(call('POST', '/api/payroll/runs', hr, { period: m2, runDate: `${m2}-28` }));
    await ok(call('POST', `/api/payroll/runs/${r.id}/void`, admin, { reason: 'wrong deductions' }));
    const again = await call('POST', '/api/payroll/runs', hr, { period: m2, runDate: `${m2}-28` });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
  });

  it("another company cannot see this company's staff or payroll", async () => {
    const b = await k.login('admin');
    await k.call('POST', '/api/auth/company', { cookie: b, body: { companyId: k.companyB } });
    expect((await call('GET', '/api/employees', b)).body).toEqual([]);
    expect((await call('GET', '/api/payroll/runs', b)).body).toEqual([]);
    expect((await call('GET', `/api/employees/${ids.emp}`, b)).status).toBe(404);
  });
});

describe('vehicles', () => {
  const soon = new Date(Date.now() + 12 * 86400_000).toISOString().slice(0, 10);
  const later = new Date(Date.now() + 200 * 86400_000).toISOString().slice(0, 10);
  it('registers vehicles with driver, project and expiry dates; flags what is expiring', async () => {
    ids.veh = (await ok(call('POST', '/api/vehicles', admin, { plate: 'DXB A 12345', make: 'Toyota', model: 'Hiace', year: 2022, mulkiyaExpiry: soon, insuranceExpiry: later, purchaseDate: '2024-01-01', purchaseCost: 6_000_000, driverId: ids.emp, projectId: ids.proj }))).id;
    ids.veh2 = (await ok(call('POST', '/api/vehicles', admin, { plate: 'DXB B 67890', make: 'Nissan', model: 'Urvan', mulkiyaExpiry: later, insuranceExpiry: later }))).id;
    const list = (await call('GET', '/api/vehicles', viewer)).body;
    expect(list).toHaveLength(2);
    expect(list.find((v: any) => v.plate === 'DXB A 12345').mulkiyaDaysLeft).toBeLessThanOrEqual(12);
    const exp = (await call('GET', '/api/vehicles-expiries?days=30', viewer)).body;
    expect(exp).toHaveLength(1);
    expect(exp[0].doc).toMatch(/Mulkiya/);
    expect((await call('POST', '/api/vehicles', viewer, { plate: 'X' })).status).toBe(403);
    expect((await call('POST', '/api/vehicles', admin, { plate: 'DXB A 12345' })).status).toBe(409); // plates are unique
  });

  it('a fuel purchase is a real expense: VAT recovered, bank reduced, tagged to the vehicle and project', async () => {
    const r = await call('POST', `/api/vehicles/${ids.veh}/costs`, admin, { date: today, category: 'fuel', amount: 40_000, taxCodeId: tax.SR, paidFromAccountId: acc['1010'], supplierId: ids.supp, postNow: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.vat).toBe(2_000);
    const d = await call('GET', `/api/purchase-docs/${r.body.id}`, admin);
    const j = await call('GET', `/api/journals/${d.body.entryId}`, admin);
    const fuel = j.body.lines.find((l: any) => l.accountCode === '6510');
    expect(fuel.debit).toBe(40_000);
    expect(fuel.vehiclePlate).toBe('DXB A 12345');
    expect(fuel.projectCode).toBeTruthy();
    expect(j.body.lines.find((l: any) => l.accountCode === '1200').debit).toBe(2_000);
  });

  it('a traffic fine needs no VAT code and is out of scope for VAT', async () => {
    const r = await call('POST', `/api/vehicles/${ids.veh}/costs`, admin, { date: today, category: 'fines', amount: 100_000, paidFromAccountId: acc['1010'], postNow: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.vat).toBe(0);
    const fuel = await call('POST', `/api/vehicles/${ids.veh}/costs`, admin, { date: today, category: 'salik', amount: 5_000, paidFromAccountId: acc['1010'] });
    expect(fuel.status).toBe(422); // Salik needs an explicit tax code
  });

  it('a clerk can record a cost as a draft but cannot post it', async () => {
    const c = await call('POST', `/api/vehicles/${ids.veh2}/costs`, clerk, { date: today, category: 'maintenance', amount: 25_000, taxCodeId: tax['NV-UNREG'], paidFromAccountId: acc['1010'] });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    expect(c.body.status).toBe('draft');
    expect((await call('POST', `/api/vehicles/${ids.veh2}/costs`, clerk, { date: today, category: 'maintenance', amount: 25_000, taxCodeId: tax['NV-UNREG'], paidFromAccountId: acc['1010'], postNow: true })).status).toBe(422);
  });

  it('cost report adds up per vehicle and category', async () => {
    const rep = (await call('GET', '/api/reports/vehicle-costs', admin)).body;
    const v = rep.rows.find((x: any) => x.plate === 'DXB A 12345');
    expect(v.fuel).toBe(40_000);
    expect(v.fines).toBe(100_000);
    expect(v.total).toBe(140_000);
    expect(v.driver).toBe('Rashid Khan');
    const detail = (await call('GET', `/api/vehicles/${ids.veh}`, viewer)).body;
    expect(detail.costs.length).toBeGreaterThanOrEqual(2);
  });

  it('depreciation posts once per month, tagged to the vehicle, and never twice', async () => {
    const d = await call('POST', '/api/vehicles/depreciation', admin, { period });
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    expect(d.body.total).toBe(100_000); // 6,000,000 / 60 months
    expect((await call('POST', '/api/vehicles/depreciation', admin, { period })).status).toBe(409);
    const tb = (await call('GET', `/api/reports/trial-balance?asOf=${periodEnd}`, admin)).body;
    expect(tb.rows.find((x: any) => x.code === '1310').credit).toBe(100_000);
    expect(tb.balanced).toBe(true);
  });

  it('only accountants and admins post depreciation', async () => {
    expect((await call('POST', '/api/vehicles/depreciation', clerk, { period })).status).toBe(403);
    expect((await call('POST', '/api/vehicles/depreciation', hr, { period })).status).toBe(403);
  });
});

describe('attachments', () => {
  let bill: string;
  let attId: string;
  beforeAll(async () => {
    const b = await ok(call('POST', '/api/purchase-docs', admin, { kind: 'BILL', supplierId: ids.supp, supplierInvoiceNo: 'EF-77', docDate: today, lines: [{ description: 'Diesel', quantity: 1, unitPrice: 10_000, accountId: acc['6510'], taxCodeId: tax.SR }] }));
    bill = b.id;
  });

  it('accepts a real PDF and stores it under a server-chosen name', async () => {
    const r = await upload(`/api/attachments?entityType=purchase_doc&entityId=${bill}`, accountant, '../../evil name.pdf', PDF);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.contentType).toBe('application/pdf');
    expect(r.body.filename).not.toContain('..');
    attId = r.body.id;
    const row = (await k.owner((q) => q('select storage_name from attachments where id = $1', [attId])))[0];
    expect(row.storage_name).toMatch(/^[0-9a-f-]{36}\.pdf$/);
  });

  it('rejects disguised files: content decides, not the name or claimed type', async () => {
    const exe = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(200, 1)]);
    expect((await upload(`/api/attachments?entityType=purchase_doc&entityId=${bill}`, accountant, 'invoice.pdf', exe)).status).toBe(400);
    expect((await upload(`/api/attachments?entityType=purchase_doc&entityId=${bill}`, accountant, 'logo.png', '<svg onload=alert(1)>')).status).toBe(400); // SVG/script is not accepted
    expect((await upload(`/api/attachments?entityType=purchase_doc&entityId=${bill}`, accountant, 'empty.pdf', '')).status).toBe(400);
  });

  it('rejects files over 5 MB', async () => {
    const big = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(5 * 1024 * 1024 + 10, 65)]);
    expect((await upload(`/api/attachments?entityType=purchase_doc&entityId=${bill}`, accountant, 'big.pdf', big)).status).toBe(413);
  });

  it('checks the record exists and the role may attach to it', async () => {
    expect((await upload(`/api/attachments?entityType=purchase_doc&entityId=${'00000000-0000-4000-8000-000000000000'}`, accountant, 'a.pdf', PDF)).status).toBe(404);
    expect((await upload(`/api/attachments?entityType=purchase_doc&entityId=${bill}`, viewer, 'a.pdf', PDF)).status).toBe(403);
    expect((await upload(`/api/attachments?entityType=employee&entityId=${ids.emp}`, accountant, 'a.pdf', PDF)).status).toBe(403); // HR documents need HR permission
  });

  it('downloads as an attachment with nosniff, and only for roles allowed to read the record', async () => {
    const r = await k.app.inject({ method: 'GET', url: `/api/attachments/${attId}`, headers: { cookie: accountant } });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-disposition']).toMatch(/^attachment/);
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.rawPayload.equals(PDF)).toBe(true);
    expect((await k.call('GET', `/api/attachments/${attId}`, { cookie: hr })).status).toBe(403); // HR cannot read purchase evidence
  });

  it("another company cannot download this company's file", async () => {
    const b = await k.login('admin');
    await k.call('POST', '/api/auth/company', { cookie: b, body: { companyId: k.companyB } });
    expect((await k.call('GET', `/api/attachments/${attId}`, { cookie: b })).status).toBe(404);
  });

  it('evidence on a posted bill cannot be deleted', async () => {
    expect((await call('DELETE', `/api/attachments/${attId}`, accountant)).status).toBe(200); // draft: allowed
    const r2 = await upload(`/api/attachments?entityType=purchase_doc&entityId=${bill}`, accountant, 'tax-invoice.pdf', PDF);
    await ok(call('POST', `/api/purchase-docs/${bill}/post`, accountant));
    expect((await call('DELETE', `/api/attachments/${r2.body.id}`, accountant)).status).toBe(409);
  });
});

describe('imports', () => {
  const csv = (s: string) => {
    const m = multipart('data.csv', s);
    return (url: string, cookie = admin) => k.call('POST', url, { cookie, body: m.body, headers: m.headers });
  };

  it('previews customers with row errors and imports nothing until committed', async () => {
    const data = 'name,type,trn,email,terms\nAl Habtoor Villas,customer,100123456700003,a@x.com,45\nBad TRN Co,customer,123,,\n,customer,,,\nAl Habtoor Villas,customer,,,\n=HYPERLINK("http://evil"),customer,,,\n';
    const dry = (await ok(csv(data)('/api/import/parties'))) as any;
    expect(dry.dryRun).toBe(true);
    expect(dry.valid).toBe(2); // the first row and the formula row
    expect(dry.errors.map((e: any) => e.row).sort()).toEqual([3, 4, 5]);
    expect((await call('GET', '/api/parties?q=Habtoor')).body).toHaveLength(0);
    expect((await csv(data)('/api/import/parties?commit=1')).status).toBe(422); // errors block the commit
  });

  it('commits a clean file; spreadsheet formulas are neutralised', async () => {
    const data = 'name,type,trn\nAl Habtoor Villas,customer,100123456700003\n=cmd|calc,supplier,\nDubai Marble LLC,both,\n';
    const r = await ok(csv(data)('/api/import/parties?commit=1'));
    expect(r.created).toBe(3);
    const parties = (await call('GET', '/api/parties')).body;
    expect(parties.find((p: any) => p.name.includes('cmd')).name.startsWith("'")).toBe(true);
    expect(parties.find((p: any) => p.name === 'Al Habtoor Villas').code).toMatch(/^C-/);
  });

  it('only users with import permission can import', async () => {
    expect((await csv('name\nX\n')('/api/import/parties', clerk)).status).toBe(403);
    expect((await csv('name\nX\n')('/api/import/parties', viewer)).status).toBe(403);
  });

  it('rejects binary junk and corrupted workbooks cleanly', async () => {
    const junk = multipart('x.csv', Buffer.from([1, 2, 0, 3, 4]));
    expect((await k.call('POST', '/api/import/parties', { cookie: admin, body: junk.body, headers: junk.headers })).status).toBe(400);
    const fake = multipart('x.xlsx', Buffer.concat([Buffer.from('PK\u0003\u0004'), Buffer.alloc(50, 7)]));
    expect((await k.call('POST', '/api/import/parties', { cookie: admin, body: fake.body, headers: fake.headers })).status).toBe(400);
  });

  it('opening balances: must balance, exclude receivable/payable/VAT, load once', async () => {
    const asOf = `asOf=${today}`;
    const bad1 = await ok(csv('account,debit,credit\n1020,1000.00,\n3010,,900.00\n')(`/api/import/opening-balances?${asOf}`));
    expect(bad1.errors[0].message).toMatch(/do not balance/);
    const bad2 = await ok(csv('account,debit,credit\n1100,500.00,\n3010,,500.00\n')(`/api/import/opening-balances?${asOf}`));
    expect(bad2.errors[0].message).toMatch(/invoices\/bills/);
    expect((await csv('account,debit,credit\n9999,5,\n')(`/api/import/opening-balances?${asOf}`).then((r) => r)).body.errors[0].message).toMatch(/Unknown account/);
    const good = 'account,debit,credit\n1020,12500.50,\n1320,40000,\n3010,,52500.50\n';
    expect((await ok(csv(good)(`/api/import/opening-balances?${asOf}&commit=1`))).errors).toEqual([]);
    const again = await ok(csv(good)(`/api/import/opening-balances?${asOf}`));
    expect(again.errors[0].message).toMatch(/already loaded/);
    const tb = (await call('GET', '/api/reports/trial-balance')).body;
    expect(tb.rows.find((r: any) => r.code === '1020').debit).toBe(1_250_050);
    expect(tb.balanced).toBe(true);
  });

  it('imports a chart of accounts and refuses duplicates', async () => {
    const r = await ok(csv('code,name,type,bank\n1015,Savings Account,Asset,yes\n6130,Subscriptions,Expense,\n')('/api/import/accounts?commit=1'));
    expect(r.created).toBe(2);
    const dup = await ok(csv('code,name,type\n1015,Again,Asset\n')('/api/import/accounts'));
    expect(dup.errors.length).toBe(1);
  });
});


