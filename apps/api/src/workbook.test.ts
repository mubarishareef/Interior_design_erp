import { beforeAll, describe, expect, it } from 'vitest';
import { makeKit, type Kit } from './testkit';
import { makeXlsx } from './xlsx-fixture';

// The client's monthly workbook, end to end: a real .xlsx with their four sheets -> preview -> commit -> the ledger.
let k: Kit;
let admin: string, accountant: string, clerk: string, hr: string, betaOnly: string;
const acc: Record<string, string> = {};
const call = (m: string, u: string, cookie = admin, body?: unknown) => k.call(m, u, { cookie, body });
const ok = async (p: Promise<{ status: number; body: any }>) => {
  const r = await p;
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};

const VAT_HEAD = ['SL NO', 'DATE', 'DESCRIPTIONS', 'VAT No', 'AMOUNT', 'VAT', 'TOTAL', 'INVOICE NUMBER'];
const FUEL_HEAD = ['SL NO', 'DATE', 'AMOUNT', 'VAT', 'TOTAL', 'VEHICLE-NO'];
const NOVAT_HEAD = ['SL NO', 'DATE', 'MATERIALS & DETAILS', 'AMOUNT', 'REMARKS'];
const EMP_HEAD = ['SL.NO', 'EMPLOYEE NAME', 'DESIGNATION', 'CONTACT NO (UAE).', 'EMIRATES ID NO.', 'LABOUR CARD EXPIRY DATE', 'EID/VISA EXPIRY DATE', 'COMPANY', 'PP EXPIRY DATE', 'PHONE NUMBER- HOME'];
const blank = (n: number) => Array(n).fill('');
const t = (title: string, w: number) => [title, ...blank(w - 1)];

const sheets = () => [
  { name: 'VAT BILLS', rows: [t('ACME AUGUST 2026 - VAT BILLS', 8), blank(8), VAT_HEAD,
    ['1', '04/8/2026', 'Cement 20 bags', '100123456700003', '1,000.00', '50.00', '1,050.00', 'INV-7781'],
    ['2', '06/08/2026', 'Plywood sheets', '100123456700003', '2,500.00', '125.00', '2,625.00', 'INV-7790'],
    ['', '', 'TOTAL', '', '3,500.00', '175.00', '3,675.00', '']] },
  { name: 'FUEL', rows: [t('ACME FUEL AUGUST BILLS 2026', 6), FUEL_HEAD,
    ['1', '02/08/2026', '380.00', '19.00', '399.00', 'DXB A 12345'],
    ['2', '09/08/2026', '200.00', '', '200.00', 'dxb-a-12345']] },
  { name: 'WITHOUT VAT', rows: [t('ACME WITHOUT VAT AUGUST BILLS 2026', 5), NOVAT_HEAD,
    ['1', '03/08/2026', 'Water tanker', '350.00', 'paid cash'],
    ['2', '05/08/2026', 'Cleaning labour', '600.00', '']] },
  { name: 'EMPLOYEES', rows: [EMP_HEAD,
    ['1', 'Mohammed Ali', 'Carpenter', '0501234567', '784-1990-1234567-1', '15/12/2026', '20/01/2027', 'Alpha Interiors LLC', '01/03/2028', '+91 98765 43210'],
    ['2', 'Ravi Kumar', 'Painter', '0559876543', '784-1991-7654321-2', '10/10/2026', '10/10/2026', 'Beta Contracting LLC', '', '']] },
];

/** The multipart form the screen sends: the choices as JSON in "options", the workbook in "file". */
function form(xlsx: Buffer, options: object = {}, filename = 'ACME AUGUST 2026.xlsx') {
  const boundary = '----wb' + Math.random().toString(16).slice(2);
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="options"\r\n\r\n${JSON.stringify(options)}\r\n`),
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`), xlsx, Buffer.from(`\r\n--${boundary}--\r\n`)]);
  return { body, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}
const send = (path: string, xlsx: Buffer, options: object = {}, cookie = admin) => {
  const f = form(xlsx, options);
  return k.call('POST', path, { cookie, body: f.body, headers: f.headers });
};
const preview = (x: Buffer, o: object = {}, cookie = admin) => send('/api/import/workbook/preview', x, o, cookie);
const commit = (x: Buffer, o: object = {}, cookie = admin) => send('/api/import/workbook/commit', x, o, cookie);
const bal = async (code: string, cookie = admin) => { const tb = (await call('GET', '/api/reports/trial-balance', cookie)).body; const r = tb.rows.find((x: any) => x.code === code); return r ? r.debit - r.credit : 0; };

let base: object;
let station: string;

beforeAll(async () => {
  k = await makeKit();
  [admin, accountant, clerk, hr, betaOnly] = await Promise.all([k.login('admin'), k.login('accountant'), k.login('clerk'), k.login('hr'), k.login('betaonly')]);
  for (const a of (await call('GET', '/api/accounts')).body) acc[a.code] = a.id;
  await ok(call('PUT', '/api/company', admin, { name: 'Alpha Interiors LLC', trn: '100000000000001' }));
  await ok(call('POST', '/api/journals', admin, { date: '2026-07-01', narration: 'Capital', lines: [{ accountId: acc['1010'], debit: 90_000_000, credit: 0 }, { accountId: acc['3010'], debit: 0, credit: 90_000_000 }] }));
  station = (await ok(call('POST', '/api/parties', admin, { kind: 'supplier', name: 'ENOC Station', trn: '100999888700003' }))).id;
  await ok(call('POST', '/api/vehicles', admin, { plate: 'DXB A 12345', status: 'active' }));
  base = { paidFromAccountId: acc['1010'], expenseAccountId: acc['5010'], fuelSupplierId: station };
}, 180_000);

describe('preview: reads the whole workbook and saves nothing', () => {
  it('recognises all four sheets from their headings, finds the header under the title, and checks every row', async () => {
    const p = await ok(preview(makeXlsx(sheets()), base));
    expect(p.sheets.map((s: any) => [s.name, s.kind])).toEqual([['VAT BILLS', 'vat_bills'], ['FUEL', 'fuel'], ['WITHOUT VAT', 'non_vat'], ['EMPLOYEES', 'employees']]);
    const vat = p.sheets[0];
    expect(vat.headerRow).toBe(3);
    expect(vat.counts).toMatchObject({ ok: 2, error: 0, skipped: 1 }); // the TOTAL row is not a bill
    expect(vat.totals).toMatchObject({ amount: 350_000, vat: 17_500, total: 367_500 });
    expect(p.sheets[1].counts).toMatchObject({ ok: 2, error: 0 });
    expect(p.sheets[3].counts).toMatchObject({ ok: 1, skipped: 1 }); // Ravi belongs to the other company
    expect(p.sheets[3].rows[1].messages.join()).toMatch(/Beta Contracting LLC/);
    expect((await call('GET', '/api/purchase-docs')).body).toHaveLength(0); // nothing was saved
    expect((await call('GET', '/api/employees')).body).toHaveLength(0);
  });

  it('does not echo raw employee data (ID numbers, phone numbers) back to the browser', async () => {
    const raw = JSON.stringify((await preview(makeXlsx(sheets()), base)).body);
    expect(raw).not.toContain('784199012345671');
    expect(raw).not.toContain('98765');
  });

  it('flags a fuel bill with VAT when no fuel supplier is chosen, and an unknown vehicle unless missing vehicles may be added', async () => {
    const x = makeXlsx([sheets()[1], { name: 'FUEL 2', rows: [FUEL_HEAD, ['1', '11/08/2026', '100.00', '5.00', '105.00', 'SHJ B 999']] }]);
    const p = await ok(preview(x, { paidFromAccountId: acc['1010'] }));
    expect(p.sheets[0].rows[0].messages.join()).toMatch(/choose the fuel supplier/);
    expect(p.sheets[1].rows[0].messages.join()).toMatch(/No vehicle with the number "SHJ B 999"/);
    const p2 = await ok(preview(x, { ...base, createMissingVehicles: true }));
    expect(p2.sheets[0].counts.error).toBe(0);
    expect(p2.sheets[1].counts.error).toBe(0);
  });

  it('a sheet it cannot recognise is reported, and can be classified by hand', async () => {
    const odd = makeXlsx([{ name: 'Misc', rows: [['Day', 'Spent', 'On what'], ['1/8/2026', '100', 'tea']] }]);
    const p = await ok(preview(odd, {}));
    expect(p.sheets[0].kind).toBeNull();
    expect(p.sheets[0].include).toBe(false);
    expect(p.sheets[0].hint).toMatch(/No row looks like/);
  });

  it('refuses a non-workbook, an empty request and a missing login; employees need the right permissions', async () => {
    expect((await send('/api/import/workbook/preview', Buffer.concat([Buffer.from('MZ'), Buffer.alloc(100, 0)]), {})).status).toBe(400); // binary, not a spreadsheet
    expect((await send('/api/import/workbook/preview', Buffer.concat([Buffer.from('PK\u0003\u0004'), Buffer.alloc(60, 7)]), {})).status).toBe(400); // a fake .xlsx
    expect((await call('POST', '/api/import/workbook/preview', admin)).status).toBeGreaterThanOrEqual(400);
    expect((await preview(makeXlsx(sheets()), base, clerk)).status).toBe(403);
    expect((await preview(makeXlsx(sheets()), base, '')).status).toBe(401);
    const acct = await ok(preview(makeXlsx([sheets()[3]]), base, accountant)); // an accountant can import bills but not employee data
    expect(acct.sheets[0].counts.error).toBe(2); // every employee row is refused: no payroll access
    expect(acct.sheets[0].rows[0].messages.join()).toMatch(/permission/);
  });
});

describe('commit: bills, fuel, non-VAT bills and employees reach the ledger correctly', () => {
  it('needs the account choices before it touches anything', async () => {
    expect((await commit(makeXlsx(sheets()), {})).status).toBe(422);
    expect((await commit(makeXlsx(sheets()), { paidFromAccountId: acc['6050'], expenseAccountId: acc['5010'] })).status).toBe(422); // not a bank account
    expect((await commit(makeXlsx(sheets()), { paidFromAccountId: acc['1010'], expenseAccountId: acc['1010'] })).status).toBe(422); // not an expense account
    expect((await call('GET', '/api/purchase-docs')).body).toHaveLength(0);
  });

  it('imports everything, with the right VAT, bank and expense effect', async () => {
    const bank0 = await bal('1010'), vat0 = await bal('1200');
    const r = await ok(commit(makeXlsx(sheets()), base));
    expect(r).toMatchObject({ committed: true, created: { vat_bills: 2, fuel: 2, non_vat: 2, employees: 1 }, skippedDuplicates: 0, notImported: 2 });
    // bank paid: 1,050 + 2,625 (bills) + 399 + 200 (fuel) + 350 + 600 (without VAT) = 5,224.00
    expect(await bal('1010')).toBe(bank0 - 522_400);
    expect(await bal('1200')).toBe(vat0 + 17_500 + 1_900); // input VAT recovered: 50 + 125 on bills, 19 on fuel
    expect(await bal('5010')).toBe(350_000 + 95_000);      // materials: the two bills with VAT, plus the two without VAT (350 + 600)
    expect(await bal('6510')).toBe(58_000);                // vehicle fuel: 380 + 200
    const docs = (await call('GET', '/api/purchase-docs?kind=EXPENSE')).body;
    expect(docs).toHaveLength(6);
    expect(docs.every((d: any) => d.status === 'posted')).toBe(true);
  });

  it('the bills keep the supplier VAT number and invoice number, so the VAT register is right', async () => {
    const list = (await call('GET', '/api/purchase-docs?q=INV-7781')).body;
    expect(list).toHaveLength(1);
    const d = (await call('GET', `/api/purchase-docs/${list[0].id}`)).body;
    expect(d).toMatchObject({ supplierTrn: '100123456700003', supplierInvoiceNo: 'INV-7781', gross: 105_000 });
    expect(d.reference).toMatch(/Excel import: VAT BILLS row 4/);
    const reg = (await call('GET', '/api/reports/vat-register?side=purchases&from=2026-08-01&to=2026-08-31')).body;
    expect(JSON.stringify(reg)).toContain('INV-7781');
  });

  it('fuel is tagged to the vehicle (matched by plate, ignoring spaces, dashes and case)', async () => {
    const veh = (await call('GET', '/api/vehicles')).body[0];
    const detail = (await call('GET', `/api/vehicles/${veh.id}`)).body;
    expect(detail.costs).toHaveLength(2);
    expect(detail.costs.reduce((s: number, c: any) => s + c.amount, 0)).toBe(58_000);
  });

  it('the employee is saved with encrypted ID, both phone numbers and all expiry dates, and zero pay to be completed', async () => {
    const list = (await call('GET', '/api/employees')).body;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ name: 'Mohammed Ali', designation: 'Carpenter', phoneUae: '0501234567', phoneHome: '+91 98765 43210', labourCardExpiry: '2026-12-15', visaExpiry: '2027-01-20', eidExpiry: '2027-01-20', passportExpiry: '2028-03-01', basic: 0 });
    const s = (await call('GET', `/api/employees/${list[0].id}/sensitive`)).body;
    expect(s.emiratesId).toBe('784199012345671');
  });

  it('importing the same workbook again changes nothing: every row is recognised as already imported', async () => {
    const before = (await call('GET', '/api/purchase-docs')).body.length;
    const p = await ok(preview(makeXlsx(sheets()), base));
    expect(p.sheets.slice(0, 3).map((s: any) => s.counts.duplicate)).toEqual([2, 2, 2]);
    expect(p.sheets[3].counts.duplicate).toBe(1);
    const r = await ok(commit(makeXlsx(sheets()), base));
    expect(r.created).toMatchObject({ vat_bills: 0, fuel: 0, non_vat: 0, employees: 0 });
    expect(r.skippedDuplicates).toBe(7);
    expect((await call('GET', '/api/purchase-docs')).body).toHaveLength(before);
    expect((await call('GET', '/api/employees')).body).toHaveLength(1);
  });

  it('two genuinely identical rows in one sheet are both imported (only a re-upload is deduplicated)', async () => {
    const twin = makeXlsx([{ name: 'WITHOUT VAT', rows: [NOVAT_HEAD, ['1', '20/08/2026', 'Parking', '50.00', ''], ['2', '20/08/2026', 'Parking', '50.00', '']] }]);
    expect((await ok(commit(twin, base))).created.non_vat).toBe(2);
    expect((await ok(commit(twin, base))).created.non_vat).toBe(0);
  });
});

describe('commit: mistakes are caught, and a bad row never half-imports', () => {
  const bad = () => makeXlsx([{ name: 'VAT BILLS', rows: [VAT_HEAD,
    ['1', '04/9/2026', 'Good bill', '100123456700003', '100.00', '5.00', '105.00', 'G-1'],
    ['2', '05/9/2026', 'Wrong VAT', '100123456700003', '100.00', '9.00', '109.00', 'G-2'],
    ['3', '06/9/2026', 'No TRN', '', '100.00', '5.00', '105.00', 'G-3']] }]);

  it('with a bad row nothing is saved unless the user chooses to import only the good rows', async () => {
    const before = (await call('GET', '/api/purchase-docs')).body.length;
    const r = await ok(commit(bad(), base));
    expect(r.committed).toBe(false);
    expect(r.failed).toHaveLength(2);
    expect(r.failed[0].message).toMatch(/not 5%/);
    expect((await call('GET', '/api/purchase-docs')).body).toHaveLength(before); // all or nothing
  });

  it('"import only the good rows" saves the good one and lists what was left out', async () => {
    const r = await ok(commit(bad(), { ...base, skipBadRows: true }));
    expect(r.committed).toBe(true);
    expect(r.created.vat_bills).toBe(1);
    expect(r.failed.map((f: any) => f.row)).toEqual([3, 4]); // the sheet's own row numbers (header is row 1)
    expect((await call('GET', '/api/purchase-docs?q=G-1')).body).toHaveLength(1);
    expect((await call('GET', '/api/purchase-docs?q=G-2')).body).toHaveLength(0);
  });

  it('a locked period refuses the row cleanly and the rest of the import is unaffected', async () => {
    const periods = (await call('GET', '/api/periods')).body;
    const july = periods.find((p: any) => p.startDate === '2026-07-01');
    await ok(call('POST', `/api/periods/${july.id}/status`, admin, { status: 'locked' }));
    const x = makeXlsx([{ name: 'WITHOUT VAT', rows: [NOVAT_HEAD, ['1', '10/07/2026', 'July item', '10.00', ''], ['2', '10/09/2026', 'September item', '20.00', '']] }]);
    const r = await ok(commit(x, { ...base, skipBadRows: true }));
    expect(r.created.non_vat).toBe(1);
    expect(r.failed).toHaveLength(1);
    expect(r.failed[0].message).toMatch(/locked|period/i);
    await ok(call('POST', `/api/periods/${july.id}/status`, admin, { status: 'open', reason: 'Reopen July after the import test' }));
  });

  it('unpaid-bill mode creates the supplier from the VAT number once and records a supplier bill', async () => {
    const x = makeXlsx([{ name: 'VAT BILLS', rows: [VAT_HEAD,
      ['1', '04/10/2026', 'Tiles', '100555444300003', '1,000.00', '50.00', '1,050.00', 'T-1'],
      ['2', '05/10/2026', 'Grout', '100555444300003', '200.00', '10.00', '210.00', 'T-2']] }]);
    const r = await ok(commit(x, { expenseAccountId: acc['5010'], billMode: 'bill' }));
    expect(r.created).toMatchObject({ vat_bills: 2, suppliers: 1 });
    const bills = (await call('GET', '/api/purchase-docs?kind=BILL')).body;
    expect(bills).toHaveLength(2);
    expect(bills.every((b: any) => b.outstanding === b.gross)).toBe(true); // unpaid: shows in the payables
    const aging = (await call('GET', '/api/reports/aging?side=ap')).body.totals;
    expect(JSON.stringify(aging)).toContain('126000');
  });

  it('missing vehicles are added only when the user says so', async () => {
    const x = makeXlsx([{ name: 'FUEL', rows: [FUEL_HEAD, ['1', '12/08/2026', '100.00', '', '100.00', 'AUH C 777']] }]);
    expect((await ok(commit(x, base))).committed).toBe(false);
    const r = await ok(commit(x, { ...base, createMissingVehicles: true }));
    expect(r.created).toMatchObject({ fuel: 1, vehicles: 1 });
    expect((await call('GET', '/api/vehicles')).body.map((v: any) => v.plate)).toContain('AUH C 777');
  });

  it('several fuel rows for the same NEW vehicle (and a second new vehicle) create each vehicle once', async () => {
    const x = makeXlsx([{ name: 'FUEL', rows: [FUEL_HEAD,
      ['1', '02/09/2026', '100.00', '', '100.00', 'RAK D 111'],
      ['2', '09/09/2026', '110.00', '', '110.00', 'rak-d-111'],
      ['3', '16/09/2026', '120.00', '', '120.00', 'RAK D 111'],
      ['4', '17/09/2026', '130.00', '', '130.00', 'RAK E 222']] }]);
    const r = await ok(commit(x, { ...base, createMissingVehicles: true }));
    expect(r).toMatchObject({ committed: true, created: { fuel: 4, vehicles: 2 } });
    const plates = (await call('GET', '/api/vehicles')).body.map((v: any) => v.plate).filter((p: string) => /RAK/.test(p));
    expect(plates.sort()).toEqual(['RAK D 111', 'RAK E 222']);
    const d = (await call('GET', '/api/vehicles')).body.find((v: any) => v.plate === 'RAK D 111');
    expect((await call('GET', `/api/vehicles/${d.id}`)).body.costs).toHaveLength(3); // all three rows on the one vehicle
  });

  it('draft mode saves the bills as drafts for review, with nothing in the books yet', async () => {
    const bank0 = await bal('1010');
    const x = makeXlsx([{ name: 'WITHOUT VAT', rows: [NOVAT_HEAD, ['1', '21/08/2026', 'Draft item', '77.00', '']] }]);
    const r = await ok(commit(x, { ...base, postNow: false }));
    expect(r).toMatchObject({ committed: true, posted: false });
    const d = (await call('GET', '/api/purchase-docs?q=Draft')).body;
    expect(d[0].status).toBe('draft');
    expect(await bal('1010')).toBe(bank0);
  });
});

describe('company walls', () => {
  it("another company sees none of this company's imported data, and imports into its own books only", async () => {
    expect((await call('GET', '/api/purchase-docs', betaOnly)).body).toHaveLength(0);
    expect((await call('GET', '/api/employees', betaOnly)).body).toHaveLength(0);
    const accB: Record<string, string> = {};
    for (const a of (await call('GET', '/api/accounts', betaOnly)).body) accB[a.code] = a.id;
    const x = makeXlsx([{ name: 'WITHOUT VAT', rows: [NOVAT_HEAD, ['1', '03/08/2026', 'Water tanker', '350.00', 'paid cash']] }]);
    // using company A's account ids from company B must fail, not write into A
    expect((await commit(x, { paidFromAccountId: acc['1010'], expenseAccountId: acc['5010'] }, betaOnly)).status).toBe(422);
    const r = await ok(commit(x, { paidFromAccountId: accB['1010'], expenseAccountId: accB['5010'] }, betaOnly));
    expect(r.created.non_vat).toBe(1); // the same row text is NOT treated as a duplicate across companies
    expect((await call('GET', '/api/purchase-docs?q=Water', betaOnly)).body).toHaveLength(1);
  });
});
