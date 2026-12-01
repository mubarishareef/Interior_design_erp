import { describe, expect, it } from 'vitest';
import { analyzeSheet, digitsOnly, fieldFor, normPlate, parseDateCell, parseMoneyCell, vatOf } from './routes/workbook-parse';

// The headings below are exactly what the client's Excel sheets show (from the screenshots they sent).
const VAT_HEAD = ['', 'DATE', 'DESCRIPTIONS', 'VAT No', 'AMOUNT', 'VAT', 'TOTAL', 'INVOICE NUMBER'];
const FUEL_HEAD = ['SL NO', 'DATE', 'AMOUNT', 'VAT', 'TOTAL', 'VEHICLE-NO'];
const NOVAT_HEAD = ['SL NO', 'DATE', 'MATERIALS & DETAILS', 'AMOUNT', 'REMARKS'];
const EMP_HEAD = ['SL.NO', 'EMPLOYEE NAME', 'DESIGNATION', 'CONTACT NO (UAE).', 'EMIRATES ID NO.', 'LABOUR CARD EXPIRY DATE', 'EID/VISA EXPIRY DATE', 'COMPANY', 'PP EXPIRY DATE', 'PHONE NUMBER- HOME'];
const title = (t: string, width: number) => [t, ...Array(width - 1).fill('')];

describe('cell values', () => {
  it('reads dates the way the client writes them (day first), and refuses nonsense', () => {
    expect(parseDateCell('04/8/2026')).toBe('2026-08-04');
    expect(parseDateCell('24/04/2026')).toBe('2026-04-24');
    expect(parseDateCell('2026-08-04')).toBe('2026-08-04');
    expect(parseDateCell('2026-08-04T00:00:00.000Z')).toBe('2026-08-04');
    expect(parseDateCell('4-Aug-2026')).toBe('2026-08-04');
    expect(parseDateCell('4 August 2026')).toBe('2026-08-04');
    expect(parseDateCell('4.8.26')).toBe('2026-08-04');
    expect(parseDateCell('46238')).toBe('2026-08-04'); // an Excel serial number
    for (const bad of ['', '31/02/2026', '13/13/2026', '8/24/2026', 'yesterday', '04/8', '1/1/1999']) expect(parseDateCell(bad), bad).toBeNull();
  });
  it('reads amounts in dirhams into whole fils', () => {
    expect(parseMoneyCell('25,000.00').fils).toBe(2_500_000);
    expect(parseMoneyCell('AED 1,250.50').fils).toBe(125_050);
    expect(parseMoneyCell('1250').fils).toBe(125_000);
    expect(parseMoneyCell('1250.5').fils).toBe(125_050);
    expect(parseMoneyCell('').fils).toBeNull();
    expect(parseMoneyCell('-').fils).toBeNull();
    expect(Number.isNaN(parseMoneyCell('twelve').fils)).toBe(true);
    expect(Number.isNaN(parseMoneyCell('12,5,0').fils)).toBe(true);
    expect(Number.isNaN(parseMoneyCell('12,50').fils)).toBe(true); // could be 12.50 in a European-style sheet: refused, never read as 1,250
    expect(Number.isNaN(parseMoneyCell('1,25').fils)).toBe(true);
    expect(parseMoneyCell('1,234,567.89').fils).toBe(123_456_789);
    expect(parseMoneyCell('10.004').rounded).toBe(true);
    expect(parseMoneyCell('1250.0000000001').rounded).toBe(false); // float noise from Excel is not a real third decimal
  });
  it('VAT at 5% rounds half up, in fils', () => {
    expect(vatOf(2_500_000)).toBe(125_000);
    expect(vatOf(10)).toBe(1); // 0.5 fils rounds up
    expect(vatOf(9)).toBe(0);
    expect(digitsOnly('784-1990-1234567-1')).toBe('784199012345671');
    expect(normPlate('dxb a-12345')).toBe('DXBA12345');
  });
});

describe('headings', () => {
  it('recognises every heading of the four sheets', () => {
    expect(VAT_HEAD.map((h) => fieldFor('vat_bills', h))).toEqual([null, 'date', 'description', 'vatNo', 'amount', 'vat', 'total', 'invoiceNo']);
    expect(FUEL_HEAD.map((h) => fieldFor('fuel', h))).toEqual(['slNo', 'date', 'amount', 'vat', 'total', 'vehicleNo']);
    expect(NOVAT_HEAD.map((h) => fieldFor('non_vat', h))).toEqual(['slNo', 'date', 'description', 'amount', 'remarks']);
    expect(EMP_HEAD.map((h) => fieldFor('employees', h))).toEqual(['slNo', 'name', 'designation', 'contact', 'emiratesId', 'labourCardExpiry', 'visaExpiry', 'company', 'passportExpiry', 'phoneHome']);
  });
});

describe('a bills-with-VAT sheet', () => {
  const sheet = [
    title('ACME AUGUST 2026 - VAT BILLS', 8),
    ['', '', '', '', '', '', '', ''],
    VAT_HEAD,
    ['1', '04/8/2026', 'Cement 20 bags', '100123456700003', '1,000.00', '50.00', '1,050.00', 'INV-7781'],
    ['2', '06/08/2026', 'Plywood sheets', '100123456700003', '2,500.00', '125.00', '2,625.00', 'INV-7790'],
    ['', '', 'TOTAL', '', '3,500.00', '175.00', '3,675.00', ''],
  ];
  const a = analyzeSheet('VAT BILLS', sheet);

  it('finds the header under the title, recognises the kind, and maps the columns', () => {
    expect(a.kind).toBe('vat_bills');
    expect(a.headerRow).toBe(3);
    expect(a.columns).toMatchObject({ date: 'DATE', vatNo: 'VAT No', invoiceNo: 'INVOICE NUMBER', total: 'TOTAL' });
  });
  it('imports clean rows and skips the totals row', () => {
    expect(a.rows.map((r) => r.status)).toEqual(['ok', 'ok', 'skipped']);
    expect(a.rows[0]).toMatchObject({ row: 4, data: { date: '2026-08-04', amount: 100_000, vat: 5_000, total: 105_000, trn: '100123456700003', invoiceNo: 'INV-7781', description: 'Cement 20 bags' } });
  });
  it('flags each kind of mistake with a plain message', () => {
    const bad = analyzeSheet('VAT BILLS', [
      VAT_HEAD,
      ['1', '31/02/2026', 'x', '100123456700003', '100', '5', '105', 'A1'],             // not a date
      ['2', '04/8/2026', 'x', '1001234567', '100', '5', '105', 'A2'],                  // 10-digit VAT number
      ['3', '04/8/2026', 'x', '', '100', '5', '105', 'A3'],                            // no VAT number
      ['4', '04/8/2026', 'x', '100123456700003', '100', '12', '112', 'A4'],            // VAT is not 5%
      ['5', '04/8/2026', 'x', '100123456700003', '100', '5', '110', 'A5'],             // total is wrong
      ['6', '04/8/2026', 'x', '100123456700003', '100', '0', '100', 'A6'],             // no VAT at all
      ['7', '04/8/2026', 'x', '100123456700003', 'abc', '5', '105', 'A7'],             // amount not a number
      ['8', '04/8/2026', 'x', '100123456700003', '100', '5', '105', ''],               // no invoice no: only a warning
    ]);
    const m = (i: number) => bad.rows[i].messages.join(' | ');
    expect(bad.rows.map((r) => r.status)).toEqual(['error', 'error', 'error', 'error', 'error', 'error', 'error', 'warning']);
    expect(m(0)).toMatch(/not a real date/);
    expect(m(1)).toMatch(/10 digits/);
    expect(m(2)).toMatch(/VAT number is missing/);
    expect(m(3)).toMatch(/not 5%/);
    expect(m(4)).toMatch(/does not equal the total/);
    expect(m(5)).toMatch(/VAT is zero/);
    expect(m(6)).toMatch(/not a number/);
    expect(m(7)).toMatch(/invoice number is empty/);
  });
  it('tolerates a one-fils rounding difference in the VAT and total', () => {
    const r = analyzeSheet('VAT BILLS', [VAT_HEAD, ['1', '04/8/2026', 'x', '100123456700003', '10.10', '0.51', '10.61', 'A1']]); // 5% of 10.10 = 0.505
    expect(r.rows[0].status).toBe('ok');
  });
});

describe('a fuel sheet', () => {
  it('is recognised by its Vehicle column and keeps plate numbers comparable', () => {
    const a = analyzeSheet('FUEL BILLS', [title('ACME FUEL AUGUST BILLS 2026', 6), FUEL_HEAD,
      ['1', '02/08/2026', '380.00', '19.00', '399.00', 'DXB A 12345'],
      ['2', '09/08/2026', '200.00', '', '200.00', 'dxb-a-12345'],
      ['3', '10/08/2026', '150.00', '7.50', '157.50', ''],
    ]);
    expect(a.kind).toBe('fuel');
    expect(a.rows.map((r) => r.status)).toEqual(['ok', 'ok', 'error']);
    expect(a.rows[0].data.plate).toBe(a.rows[1].data.plate);
    expect(a.rows[1].data.vat).toBe(0); // no VAT is allowed on a fuel row
    expect(a.rows[2].messages.join()).toMatch(/vehicle number is missing/);
  });
});

describe('a without-VAT sheet', () => {
  it('is recognised without any VAT column and needs a description and an amount', () => {
    const a = analyzeSheet('WITHOUT VAT', [title('ACME WITHOUT VAT AUGUST BILLS 2026', 5), NOVAT_HEAD,
      ['1', '03/08/2026', 'Water tanker', '350.00', 'paid cash'],
      ['2', '05/08/2026', '', '100.00', ''],
      ['3', '06/08/2026', 'Cleaning', '0', ''],
    ]);
    expect(a.kind).toBe('non_vat');
    expect(a.rows.map((r) => r.status)).toEqual(['ok', 'error', 'error']);
    expect(a.rows[0].data.remarks).toBe('paid cash');
  });
});

describe('an employee sheet', () => {
  const a = analyzeSheet('EMPLOYEES', [
    EMP_HEAD,
    ['1', 'Mohammed Ali', 'Carpenter', '0501234567', '784-1990-1234567-1', '15/12/2026', '20/01/2027', 'ALPHA TECHNICAL SERVICES LLC', '2028-03-01', '+91 98765 43210'],
    ['2', 'Ravi Kumar', 'Painter', '0559876543', '784-1991-1111111', 'bad date', '', 'BETA DESIGN INTERIORS & CONTRACTING LLC', '', ''],
    ['3', '', 'Helper', '', '', '', '', '', '', ''],
  ]);
  it('is recognised and every column is mapped, including the combined EID/visa date', () => {
    expect(a.kind).toBe('employees');
    expect(a.unmapped).toEqual([]);
    expect(a.rows[0].data).toMatchObject({ name: 'Mohammed Ali', emiratesId: '784199012345671', labourCardExpiry: '2026-12-15', visaExpiry: '2027-01-20', passportExpiry: '2028-03-01', phoneHome: '+91 98765 43210', contact: '0501234567' });
    expect(a.rows[0].status).toBe('ok');
  });
  it('flags a short Emirates ID, an unreadable date and a missing name', () => {
    expect(a.rows.map((r) => r.status)).toEqual(['ok', 'error', 'error']);
    expect(a.rows[1].messages.join(' | ')).toMatch(/14 digits/);
    expect(a.rows[1].messages.join(' | ')).toMatch(/labour card expiry "bad date"/);
    expect(a.rows[2].messages.join(' | ')).toMatch(/name is missing/);
  });
});

describe('sheets that are not data', () => {
  it('says why when nothing looks like the headings, and survives an empty sheet', () => {
    const n = analyzeSheet('Notes', [['Remember to send the VAT return'], ['by the 28th']]);
    expect(n.kind).toBeNull();
    expect(n.hint).toMatch(/No row looks like/);
    expect(analyzeSheet('Empty', []).hint).toBe('The sheet is empty');
  });
  it('does not mistake a fuel sheet for a VAT sheet, nor a VAT sheet for a without-VAT sheet', () => {
    expect(analyzeSheet('Sheet1', [FUEL_HEAD]).kind).toBe('fuel');
    expect(analyzeSheet('Sheet1', [VAT_HEAD]).kind).toBe('vat_bills');
    expect(analyzeSheet('Sheet1', [NOVAT_HEAD]).kind).toBe('non_vat');
    expect(analyzeSheet('Sheet1', [EMP_HEAD]).kind).toBe('employees');
  });
});
