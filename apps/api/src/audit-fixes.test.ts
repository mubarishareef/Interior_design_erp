import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { today as dubaiToday } from './ledger';
import { makeLimiter } from './limiter';
import { makeKit, PW, type Kit } from './testkit';
import { totpAt } from './totp';

// One regression test per confirmed finding of the AI source audit (docs/SECURITY-AUDIT-2026-11.md), so none of them can quietly come back.

let k: Kit;
let admin: string, accountant: string, clerk: string, hr: string;
const acc: Record<string, string> = {};
const tax: Record<string, string> = {};
const ids: Record<string, string> = {};
const today = dubaiToday();
const call = (m: string, u: string, cookie = admin, body?: unknown) => k.call(m, u, { cookie, body });
const ok = async (p: Promise<{ status: number; body: any }>) => { const r = await p; expect(r.status, JSON.stringify(r.body)).toBe(200); return r.body; };
const L = (description: string, unitPrice: number, account: string, taxCode: string) => ({ description, quantity: 1, unitPrice, accountId: acc[account], taxCodeId: tax[taxCode] });
const emailOf = async (u: string) => (await k.db.tx((q) => q('select email from users where id = $1', [k.users[u]])))[0].email as string;
const unlock = (u: string) => k.owner((q) => q('update users set locked_until = null, failed_logins = 0 where id = $1', [k.users[u]]));
const loginRaw = async (u: string, password = PW) => k.call('POST', '/api/auth/login', { body: { email: await emailOf(u), password } });

beforeAll(async () => {
  k = await makeKit();
  [admin, accountant, clerk, hr] = await Promise.all(['admin', 'accountant', 'clerk', 'hr'].map((u) => k.login(u)));
  for (const a of (await call('GET', '/api/accounts')).body) acc[a.code] = a.id;
  for (const t of (await call('GET', '/api/tax-codes')).body) tax[t.code] = t.id;
  ids.cust = (await ok(call('POST', '/api/parties', admin, { kind: 'customer', name: 'Audit Customer', trn: '100200300400005', address: 'Dubai' }))).id;
  ids.supp = (await ok(call('POST', '/api/parties', admin, { kind: 'supplier', name: 'Audit Supplier', trn: '100999888777006' }))).id;
  await ok(call('POST', '/api/journals', admin, { date: today, narration: 'Capital', lines: [{ accountId: acc['1010'], debit: 50_000_000, credit: 0 }, { accountId: acc['3010'], debit: 0, credit: 50_000_000 }] }));
}, 180_000);

describe('sign-in: lockout cannot be raced, step-up routes count wrong passwords', () => {
  it('a burst of parallel wrong guesses reaches the password check at most five times (A1)', async () => {
    const email = await emailOf('viewer');
    const burst = await Promise.all(Array.from({ length: 20 }, (_, i) => loginRaw('viewer', `wrong-guess-${i}-xxxxxxxx`)));
    expect(burst.every((r) => r.status === 401)).toBe(true);
    const events = await k.owner((q) => q(`select detail from security_events where email = $1 and event = 'login_failed'`, [email]));
    const checked = events.filter((e: any) => e.detail !== 'locked or inactive').length;
    expect(checked).toBeLessThanOrEqual(5); // before the fix every one of the 20 reached the password check
    expect((await loginRaw('viewer')).status).toBe(401); // and the right password is refused while locked
    await unlock('viewer');
    expect((await loginRaw('viewer')).status).toBe(200);
  });

  it('a person who types the right password is never locked by the reservation, even on the fifth try or with two-step on (A1 regression)', async () => {
    for (let i = 0; i < 4; i++) expect((await loginRaw('accountant', 'not-the-password-xx')).status).toBe(401);
    expect((await loginRaw('accountant')).status).toBe(200); // four wrong, then the right one still works
    // two-step user: repeated correct passwords (each only gets a ticket) must not add up to a lockout
    const cookie = await k.login('viewer');
    const s = await call('POST', '/api/auth/2fa/setup', cookie, { password: PW });
    await ok(call('POST', '/api/auth/2fa/enable', cookie, { code: totpAt(s.body.secret, Date.now()) }));
    for (let i = 0; i < 8; i++) { const r = await loginRaw('viewer'); expect(r.status, `try ${i}`).toBe(200); expect(r.body.needs2fa).toBe(true); }
    for (let i = 0; i < 4; i++) expect((await loginRaw('viewer', 'not-the-password-xx')).status).toBe(401);
    expect((await loginRaw('viewer')).body.needs2fa).toBe(true); // four wrong then right: ticket, not locked
    expect((await k.owner((q) => q('select locked_until from users where id = $1', [k.users.viewer])))[0].locked_until).toBeNull();
  });

  it('wrong current passwords on password-change and two-step routes count towards the lockout and are logged (A5)', async () => {
    for (let i = 0; i < 5; i++) expect((await call('POST', '/api/auth/password', hr, { currentPassword: `guess-${i}-xxxxxxxxxxx`, newPassword: 'Another-Long-Pass-99!' })).status).toBe(400);
    expect((await loginRaw('hr')).status).toBe(401); // locked by the guesses made through the stolen-session routes
    const n = (await k.owner((q) => q(`select count(*)::int n from security_events where event = 'password_check_failed' and user_id = $1`, [k.users.hr])))[0].n;
    expect(n).toBe(5);
    await unlock('hr');
  });
});

describe('accounting: simultaneous requests cannot double-post', () => {
  it('two simultaneous reversals of one journal entry: exactly one succeeds (I2)', async () => {
    const je = await ok(call('POST', '/api/journals', admin, { date: today, narration: 'Reverse me', lines: [{ accountId: acc['1010'], debit: 10_000, credit: 0 }, { accountId: acc['3010'], debit: 0, credit: 10_000 }] }));
    const both = await Promise.all([1, 2].map(() => call('POST', `/api/journals/${je.id}/reverse`, admin, { reason: 'double click' })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const n = (await k.owner((q) => q('select count(*)::int n from journal_entries where reverses_id = $1', [je.id])))[0].n;
    expect(n).toBe(1);
  });

  it('the database itself refuses a second reversal of the same entry (I2, migration 0008)', async () => {
    const je = await ok(call('POST', '/api/journals', admin, { date: today, narration: 'Reverse me once', lines: [{ accountId: acc['1010'], debit: 5_000, credit: 0 }, { accountId: acc['3010'], debit: 0, credit: 5_000 }] }));
    await ok(call('POST', `/api/journals/${je.id}/reverse`, admin, { reason: 'first' }));
    await expect(k.owner((q) => q(`insert into journal_entries (company_id, voucher_no, type, entry_date, narration, reverses_id) select company_id, 'DUP-1', 'JV', entry_date, 'second reversal', id from journal_entries where id = $1`, [je.id]))).rejects.toThrow(/duplicate key|unique/i);
  });

  it('two simultaneous depreciation runs for one month: exactly one succeeds (I2)', async () => {
    await ok(call('POST', '/api/vehicles', admin, { plate: 'DXB A 1', make: 'Toyota', model: 'Hiace', purchaseDate: '2024-01-01', purchaseCost: 6_000_000, salvageValue: 0, lifeMonths: 60 }));
    const period = today.slice(0, 7);
    const both = await Promise.all([1, 2].map(() => call('POST', '/api/vehicles/depreciation', admin, { period })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it('VAT payment: simultaneous runs clear the VAT once, and a backdated run is refused (I1)', async () => {
    await ok(call('POST', '/api/sales-docs', admin, { kind: 'TAX_INVOICE', customerId: ids.cust, docDate: today, postNow: true, lines: [L('Fit-out', 1_000_000, '4010', 'SR')] }));
    const vat = (await call('GET', `/api/vat/balance?asOf=${today}`)).body.netPayable as number;
    expect(vat).toBe(50_000);
    const run = () => call('POST', '/api/vat/settle', admin, { date: today, bankAccountId: acc['1010'], reference: 'FTA' });
    const both = await Promise.all([run(), run()]);
    expect(both.filter((r) => r.status === 200).length).toBeGreaterThanOrEqual(1);
    const paid = (await k.owner((q) => q(`select coalesce(sum(l.credit - l.debit),0) as p from journal_lines l join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id where e.type = 'VATS' and a.is_bank`)))[0].p;
    expect(Number(paid)).toBe(50_000); // paid ONCE (before the fix two simultaneous clicks could pay it twice)
    const yesterday = new Date(Date.parse(today) - 86_400_000).toISOString().slice(0, 10);
    const back = await call('POST', '/api/vat/settle', admin, { date: yesterday, bankAccountId: acc['1010'] });
    expect(back.status, JSON.stringify(back.body)).toBe(409);
    expect(back.body.error).toMatch(/already recorded/);
  });

  it('a debit note cannot reverse more of a tax code than the bill carried, so input VAT cannot be kept while the payable is cut (I3)', async () => {
    const bill = await ok(call('POST', '/api/purchase-docs', admin, { kind: 'BILL', supplierId: ids.supp, supplierInvoiceNo: 'AF-1', docDate: today, postNow: true, lines: [L('Timber', 400_000, '5010', 'SR')] }));
    const dn = (lines: unknown[], extra: object = {}) => call('POST', '/api/purchase-docs', admin, { kind: 'DEBIT_NOTE', supplierId: ids.supp, supplierInvoiceNo: 'AF-1-DN', originalDocId: bill.id, docDate: today, ...extra, lines });
    const sneaky = await dn([L('Credit coded zero-rated', 420_000, '5010', 'ZR')], { postNow: true }); // full gross as a zero-rated line
    expect(sneaky.status, JSON.stringify(sneaky.body)).toBe(422);
    expect(sneaky.body.error).toMatch(/was not on the original bill|more .* value than is left/);
    const fine = await dn([L('Return of some timber', 100_000, '5010', 'SR')], { postNow: true });
    expect(fine.status, JSON.stringify(fine.body)).toBe(200);
    const tooMuch = await dn([L('Too much', 400_000, '5010', 'SR')], { postNow: true }); // 300,000 of net is left
    expect(tooMuch.status).toBe(422);
  });
});

describe('roles: the register is not the ledger', () => {
  it('a clerk cannot change a customer\'s name, TRN or address once it has posted invoices; an accountant can; the type is locked (I4)', async () => {
    const party = (await call('GET', '/api/parties?kind=customer')).body.find((p: any) => p.id === ids.cust);
    const body = (over: object) => ({ kind: 'customer', name: party.name, trn: party.trn, address: party.address, email: party.email, phone: party.phone, paymentTermsDays: party.paymentTermsDays ?? 30, isActive: true, ...over });
    expect((await call('PUT', `/api/parties/${ids.cust}`, clerk, body({ name: 'Somebody Else LLC' }))).status).toBe(403);
    expect((await call('PUT', `/api/parties/${ids.cust}`, clerk, body({ trn: '100111222333444' }))).status).toBe(403);
    expect((await call('PUT', `/api/parties/${ids.cust}`, clerk, body({ phone: '+971 4 000 0000', email: 'ap@audit.example' }))).status).toBe(200); // contact details are fine
    expect((await call('PUT', `/api/parties/${ids.cust}`, accountant, body({ address: 'Business Bay, Dubai' }))).status).toBe(200);
    expect((await call('PUT', `/api/parties/${ids.cust}`, admin, body({ kind: 'supplier' }))).status).toBe(409);
    const fresh = await ok(call('POST', '/api/parties', clerk, { kind: 'customer', name: 'Brand New Client' }));
    expect((await call('PUT', `/api/parties/${fresh.id}`, clerk, body({ name: 'Brand New Client (renamed)', trn: null, address: '' }))).status).toBe(200); // no posted documents yet: free to edit
  });

  it('HR sees the vehicle register but not its ledger cost lines; and cannot change the cost basis once depreciation is posted (Z2, I5)', async () => {
    const list = (await call('GET', '/api/vehicles', hr)).body as any[];
    const v = list[0];
    expect(v.totalCost).toBe(0);
    const detail = (await call('GET', `/api/vehicles/${v.id}`, hr)).body;
    expect(detail.costs).toEqual([]);
    expect(detail.costsHidden).toBe(true);
    const seen = (await call('GET', `/api/vehicles/${v.id}`, accountant)).body;
    expect(seen.costsHidden).toBe(false);
    expect(seen.costs.length).toBeGreaterThan(0); // the accountant sees the depreciation lines
    const same = { plate: 'DXB A 1', make: 'Toyota', model: 'Hiace', purchaseDate: '2024-01-01', purchaseCost: 6_000_000, salvageValue: 0, lifeMonths: 60 };
    expect((await call('PUT', `/api/vehicles/${v.id}`, hr, { ...same, notes: 'serviced' })).status).toBe(200); // register details: fine
    expect((await call('PUT', `/api/vehicles/${v.id}`, hr, { ...same, purchaseCost: 1_000_000 })).status).toBe(403);
    expect((await call('PUT', `/api/vehicles/${v.id}`, hr, { ...same, openingAccumulated: 5_999_000 })).status).toBe(403);
    expect((await call('PUT', `/api/vehicles/${v.id}`, accountant, { ...same, lifeMonths: 72 })).status).toBe(200);
  });

  it('only an administrator can remap the control accounts (VAT, receivable, payable...) (Z4)', async () => {
    const roles = (await call('GET', '/api/account-roles')).body as any[];
    const vatOut = roles.find((r) => r.role === 'vatOutput');
    expect((await call('PUT', '/api/account-roles/vatOutput', accountant, { accountId: acc['1010'] })).status).toBe(403);
    expect((await call('GET', '/api/account-roles', accountant)).status).toBe(200); // viewing is fine
    expect((await call('PUT', '/api/account-roles/vatOutput', admin, { accountId: vatOut.accountId })).status).toBe(200);
  });
});

describe('capacity: uploads and spreadsheets cannot exhaust the server', () => {
  const multipart = (filename: string, content: Buffer) => {
    const boundary = '----ibaudit' + Math.random().toString(16).slice(2);
    const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`);
    return { body: Buffer.concat([head, content, Buffer.from(`\r\n--${boundary}--\r\n`)]), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
  };
  const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from('1 0 obj<<>>endobj\n%%EOF')]);

  it('a record holds at most 20 files (F2)', async () => {
    const bill = await ok(call('POST', '/api/purchase-docs', admin, { kind: 'BILL', supplierId: ids.supp, supplierInvoiceNo: 'AF-QUOTA', docDate: today, lines: [L('Diesel', 10_000, '5010', 'SR')] }));
    const up = () => { const m = multipart('a.pdf', PDF); return k.call('POST', `/api/attachments?entityType=purchase_doc&entityId=${bill.id}`, { cookie: accountant, body: m.body, headers: m.headers }); };
    for (let i = 0; i < 20; i++) expect((await up()).status, `file ${i + 1}`).toBe(200);
    const extra = await up();
    expect(extra.status).toBe(409);
    expect(extra.body.error).toMatch(/at most 20 files/);
  }, 120_000);

  it('the spreadsheet limiter runs two at a time, queues a few, and refuses the rest with 429 (F1)', async () => {
    const run = makeLimiter(2, 1);
    const release: (() => void)[] = [];
    const job = (n: number) => run(() => new Promise<number>((res) => release.push(() => res(n))));
    const a = job(1), b = job(2), c = job(3); // 1 and 2 run, 3 waits
    await new Promise((r) => setTimeout(r, 10));
    expect(run.stats()).toEqual({ running: 2, waiting: 1 });
    await expect(job(4)).rejects.toMatchObject({ statusCode: 429 }); // the queue is full
    release[0](); // job 1 finishes: its place passes to job 3
    expect(await a).toBe(1);
    await new Promise((r) => setTimeout(r, 10));
    expect(run.stats()).toEqual({ running: 2, waiting: 0 });
    release[1](); release[2]();
    expect(await Promise.all([b, c])).toEqual([2, 3]);
    expect(run.stats()).toEqual({ running: 0, waiting: 0 });
  });
});

describe('build files', () => {
  it('the Docker build leaves local data folders, keys and .env files out of the image at any depth (D2)', () => {
    const ignore = readFileSync(join(process.cwd(), '..', '..', '.dockerignore'), 'utf8').split(/\r?\n/);
    for (const pattern of ['**/data', '**/.env', '**/node_modules', '**/backups']) expect(ignore, pattern).toContain(pattern);
  });
});
