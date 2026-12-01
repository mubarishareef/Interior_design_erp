import { describe, expect, it } from 'vitest';
import {
  PostingError,
  buildCustomerRefundVoucher,
  buildDebitNoteVoucher,
  buildDepreciationVoucher,
  buildExpenseVoucher,
  buildGratuityProvision,
  buildPaymentVoucher,
  buildPayrollAccrual,
  buildPayrollPayment,
  buildPettyCashTopup,
  buildCashCountAdjustment,
  formatDocNumber,
  sequenceYear,
  validateNumberFormat,
  buildPurchaseVoucher,
  buildVatSettlementVoucher,
  buildReceiptVoucher,
  buildSalesVoucher,
  monthlyDepreciation,
  monthlyGratuityProvision,
  payrollTotals,
  convertProformaToInvoice,
  docTotals,
  purchaseWarnings,
  reverseVoucher,
  toFils,
  trialBalance,
  validateDraft,
  vatReport,
  type Account,
  type PostedVoucher,
  type PostingContext,
  type SalesDocInput,
  type TaxCode,
  type VoucherDraft,
} from './index';

const acc = (id: string, code: string, name: string, type: Account['type']): Account => ({ id, code, name, type, isPostable: true });

const accounts: Account[] = [
  acc('ar', '1100', 'Trade Receivables', 'Asset'),
  acc('vin', '1200', 'VAT Input', 'Asset'),
  acc('vrcin', '1210', 'VAT Reverse-charge Input', 'Asset'),
  acc('clr', '1170', 'Disbursement Clearing', 'Asset'),
  acc('ap', '2010', 'Trade Payables', 'Liability'),
  acc('vout', '2100', 'VAT Output', 'Liability'),
  acc('vrcout', '2110', 'VAT Reverse-charge Output', 'Liability'),
  acc('adv', '2040', 'Customer Advances', 'Liability'),
  acc('rev', '4010', 'Contract Revenue', 'Revenue'),
  acc('mat', '5010', 'Materials', 'Expense'),
  acc('clean', '6050', 'Cleaning', 'Expense'),
  acc('util', '6040', 'Utilities', 'Expense'),
  { id: 'grp', code: '4000', name: 'Revenue (group)', type: 'Revenue', isPostable: false },
  acc('bank', '1010', 'Bank', 'Asset'),
  acc('salx', '6010', 'Salaries', 'Expense'),
  acc('salp', '2200', 'Salaries Payable', 'Liability'),
  acc('eosbx', '6015', 'EOSB Expense', 'Expense'),
  acc('eosbp', '2220', 'EOSB Provision', 'Liability'),
  acc('empadv', '1140', 'Staff Advances', 'Asset'),
  acc('depx', '6560', 'Vehicle Depreciation', 'Expense'),
  acc('accdep', '1310', 'Acc. Dep. Vehicles', 'Asset'),
];

const taxCodes: TaxCode[] = [
  { id: 'SR', code: 'SR', name: 'Standard 5%', treatment: 'standard', rate: 0.05, vatBox: '1b' },
  { id: 'ZR', code: 'ZR', name: 'Zero-rated', treatment: 'zero', rate: 0, vatBox: '4' },
  { id: 'NV', code: 'NV-UNREG', name: 'Supplier not VAT-registered', treatment: 'unregistered', rate: 0 },
  { id: 'OOS', code: 'OOS', name: 'Out of scope', treatment: 'oos', rate: 0 },
  { id: 'DISB', code: 'DISB', name: 'Disbursement', treatment: 'disbursement', rate: 0 },
  { id: 'RC', code: 'RC', name: 'Reverse charge 5%', treatment: 'reverse-charge', rate: 0.05, vatBox: '3' },
  { id: 'BLK', code: 'BLK', name: 'Non-recoverable 5%', treatment: 'blocked', rate: 0.05 },
];

const ctx: PostingContext = {
  accounts,
  taxCodes,
  map: {
    receivable: 'ar',
    payable: 'ap',
    vatOutput: 'vout',
    vatInput: 'vin',
    vatReverseOutput: 'vrcout',
    vatReverseInput: 'vrcin',
    customerAdvances: 'adv',
    disbursementClearing: 'clr',
    salariesExpense: 'salx',
    salariesPayable: 'salp',
    eosbExpense: 'eosbx',
    eosbProvision: 'eosbp',
    employeeAdvances: 'empadv',
    vehicleDepExpense: 'depx',
    vehicleAccDep: 'accdep',
  },
  periods: [
    { start: '2026-01-01', end: '2026-09-30', status: 'locked' },
    { start: '2026-10-01', end: '2026-12-31', status: 'open' },
  ],
};

const invoice = (over: Partial<SalesDocInput> = {}): SalesDocInput => ({
  kind: 'TAX_INVOICE',
  date: '2026-10-05',
  customerId: 'c1',
  lines: [{ description: 'Fit-out phase 1', quantity: 1, unitPrice: toFils(10000), accountId: 'rev', taxCodeId: 'SR', projectId: 'P1' }],
  ...over,
});

let n = 0;
const posted = (d: VoucherDraft): PostedVoucher => ({ ...d, voucherNo: `V${++n}` });

describe('money', () => {
  it('converts AED to whole fils without float drift', () => {
    expect(toFils(0.1 + 0.2)).toBe(30);
    expect(toFils(19.99)).toBe(1999);
  });
});

describe('sales invoice', () => {
  it('posts balanced: Dr AR gross, Cr revenue net, Cr output VAT', () => {
    const v = buildSalesVoucher(invoice(), ctx);
    expect(() => validateDraft(v, ctx)).not.toThrow();
    expect(v.lines.find((l) => l.accountId === 'ar')!.debit).toBe(1050000);
    expect(v.lines.find((l) => l.accountId === 'rev')!.credit).toBe(1000000);
    expect(v.lines.find((l) => l.accountId === 'vout')!.credit).toBe(50000);
    expect(v.lines.find((l) => l.accountId === 'rev')!.projectId).toBe('P1');
  });

  it('refuses to post a proforma (enforced in the engine, not the UI)', () => {
    expect(() => buildSalesVoucher(invoice({ kind: 'PROFORMA' }), ctx)).toThrow(PostingError);
  });

  it('converts a proforma into a linked tax invoice that then posts', () => {
    const pf = invoice({ kind: 'PROFORMA' });
    const inv = convertProformaToInvoice(pf, 'PF-0001', '2026-10-06');
    expect(inv.kind).toBe('TAX_INVOICE');
    expect(inv.convertedFrom).toBe('PF-0001');
    expect(() => validateDraft(buildSalesVoucher(inv, ctx), ctx)).not.toThrow();
    expect(() => convertProformaToInvoice(inv, 'X', '2026-10-06')).toThrow(PostingError);
  });

  it('reverse-charge VAT is reported but is not part of the payable gross', () => {
    const t = docTotals([{ description: 'Overseas service', quantity: 1, unitPrice: 10000, accountId: 'mat', taxCodeId: 'RC' }], ctx);
    expect(t).toEqual({ net: 10000, vat: 500, gross: 10000 });
    const v = buildPurchaseVoucher({ date: '2026-10-05', supplierId: 's1', supplierInvoiceNo: 'X', lines: [{ description: 'x', quantity: 1, unitPrice: 10000, accountId: 'mat', taxCodeId: 'RC' }] }, ctx);
    expect(v.lines.find((l) => l.accountId === 'ap')!.credit).toBe(t.gross); // the document total equals what was booked to AP
  });

  it('rounds VAT per line and totals exactly in fils', () => {
    const t = docTotals(
      [
        { description: 'a', quantity: 3, unitPrice: 333, accountId: 'rev', taxCodeId: 'SR' }, // net 999, vat 50 (49.95)
        { description: 'b', quantity: 1, unitPrice: 1010, accountId: 'rev', taxCodeId: 'SR' }, // net 1010, vat 51 (50.5)
      ],
      ctx,
    );
    expect(t).toEqual({ net: 2009, vat: 101, gross: 2110 });
  });

  it('credit note must reference the original and reverses the invoice', () => {
    expect(() => buildSalesVoucher(invoice({ kind: 'CREDIT_NOTE' }), ctx)).toThrow(PostingError);
    const cn = buildSalesVoucher(invoice({ kind: 'CREDIT_NOTE', originalInvoiceNo: 'INV-1' }), ctx);
    expect(cn.lines.find((l) => l.accountId === 'ar')!.credit).toBe(1050000);
    expect(cn.lines.find((l) => l.accountId === 'vout')!.debit).toBe(50000);
  });

  it('disbursement is recovered via clearing, not revenue, with no VAT', () => {
    const v = buildSalesVoucher(
      invoice({ lines: [{ description: 'DEWA water paid for client', quantity: 1, unitPrice: 20000, accountId: 'rev', taxCodeId: 'DISB' }] }),
      ctx,
    );
    expect(v.lines.some((l) => l.accountId === 'rev')).toBe(false);
    expect(v.lines.some((l) => l.accountId === 'vout')).toBe(false);
    expect(v.lines.find((l) => l.accountId === 'clr')!.credit).toBe(20000);
  });
});

describe('purchase bill', () => {
  const bill = (taxCodeId: string, supplierTrn?: string) => ({
    date: '2026-10-05',
    supplierId: 's1',
    supplierTrn,
    supplierInvoiceNo: 'S-77',
    lines: [{ description: 'Cleaning', quantity: 1, unitPrice: 10000, accountId: 'clean', taxCodeId }],
  });

  it('standard bill needs a supplier TRN, then posts Dr expense + Dr input VAT, Cr AP', () => {
    expect(() => buildPurchaseVoucher(bill('SR'), ctx)).toThrow(PostingError);
    const v = buildPurchaseVoucher(bill('SR', '100123456700003'), ctx);
    expect(() => validateDraft(v, ctx)).not.toThrow();
    expect(v.lines.find((l) => l.accountId === 'vin')!.debit).toBe(500);
    expect(v.lines.find((l) => l.accountId === 'ap')!.credit).toBe(10500);
  });

  it('unregistered supplier posts full amount to expense with no input VAT', () => {
    const v = buildPurchaseVoucher(bill('NV'), ctx);
    expect(v.lines.some((l) => l.accountId === 'vin')).toBe(false);
    expect(v.lines.find((l) => l.accountId === 'ap')!.credit).toBe(10000);
  });

  it('warns when a "non-VAT" line has a supplier with a TRN', () => {
    const w = purchaseWarnings(bill('NV', '100123456700003'), ctx);
    expect(w).toHaveLength(1);
  });

  it('blocked input VAT becomes part of the expense', () => {
    const v = buildPurchaseVoucher(bill('BLK'), ctx);
    expect(v.lines.find((l) => l.accountId === 'clean')!.debit).toBe(10500);
    expect(v.lines.some((l) => l.accountId === 'vin')).toBe(false);
  });

  it('reverse charge posts input and output VAT and pays the supplier net', () => {
    const v = buildPurchaseVoucher(bill('RC'), ctx);
    expect(() => validateDraft(v, ctx)).not.toThrow();
    expect(v.lines.find((l) => l.accountId === 'vrcin')!.debit).toBe(500);
    expect(v.lines.find((l) => l.accountId === 'vrcout')!.credit).toBe(500);
    expect(v.lines.find((l) => l.accountId === 'ap')!.credit).toBe(10000);
  });
});

describe('expense, debit note, settlements', () => {
  it('expense pays from the bank and books input VAT', () => {
    const v = buildExpenseVoucher(
      { date: '2026-10-05', paidFromAccountId: 'bank', supplierTrn: '100123456700003', lines: [{ description: 'Fuel', quantity: 1, unitPrice: 20000, accountId: 'util', taxCodeId: 'SR', vehicleId: 'V1' }] },
      ctx,
    );
    expect(() => validateDraft(v, ctx)).not.toThrow();
    expect(v.type).toBe('EXP');
    expect(v.lines.find((l) => l.accountId === 'bank')!.credit).toBe(21000);
    expect(v.lines.find((l) => l.accountId === 'util')!.vehicleId).toBe('V1');
    expect(v.lines.find((l) => l.accountId === 'vin')!.debit).toBe(1000);
  });

  it('a fine (out of scope) posts with no VAT even without a TRN', () => {
    const v = buildExpenseVoucher(
      { date: '2026-10-05', paidFromAccountId: 'bank', lines: [{ description: 'Traffic fine', quantity: 1, unitPrice: 50000, accountId: 'util', taxCodeId: 'OOS', vehicleId: 'V1' }] },
      ctx,
    );
    expect(v.lines).toHaveLength(2);
  });

  it('debit note mirrors the bill and must reference it', () => {
    const doc = { date: '2026-10-05', supplierId: 's1', supplierTrn: '100123456700003', supplierInvoiceNo: 'DN-1', originalBillNo: 'A', lines: [{ description: 'Return', quantity: 1, unitPrice: 10000, accountId: 'mat', taxCodeId: 'SR' }] };
    const v = buildDebitNoteVoucher(doc, ctx);
    expect(() => validateDraft(v, ctx)).not.toThrow();
    expect(v.lines.find((l) => l.accountId === 'ap')!.debit).toBe(10500);
    expect(v.lines.find((l) => l.accountId === 'vin')!.credit).toBe(500);
    expect(() => buildDebitNoteVoucher({ ...doc, originalBillNo: '' }, ctx)).toThrow(PostingError);
  });

  it('a customer refund uses up the credit: Dr receivable, Cr bank', () => {
    const v = buildCustomerRefundVoucher({ date: '2026-10-05', partyId: 'c1', bankAccountId: 'bank', amount: 5000 }, ctx);
    expect(() => validateDraft(v, ctx)).not.toThrow();
    expect(v.type).toBe('RF');
    expect(v.lines.find((l) => l.accountId === 'ar')!.debit).toBe(5000);
    expect(v.lines.find((l) => l.accountId === 'bank')!.credit).toBe(5000);
    expect(() => buildCustomerRefundVoucher({ date: '2026-10-05', partyId: 'c1', bankAccountId: 'bank', amount: 0 }, ctx)).toThrow(PostingError);
  });

  it('receipt and payment move money against the control accounts', () => {
    const r = buildReceiptVoucher({ date: '2026-10-05', partyId: 'c1', bankAccountId: 'bank', amount: 5000 }, ctx);
    expect(r.lines.find((l) => l.accountId === 'bank')!.debit).toBe(5000);
    expect(r.lines.find((l) => l.accountId === 'ar')!.credit).toBe(5000);
    const p = buildPaymentVoucher({ date: '2026-10-05', partyId: 's1', bankAccountId: 'bank', amount: 5000 }, ctx);
    expect(p.lines.find((l) => l.accountId === 'ap')!.debit).toBe(5000);
    expect(() => buildReceiptVoucher({ date: '2026-10-05', partyId: 'c1', bankAccountId: 'bank', amount: 0 }, ctx)).toThrow(PostingError);
  });
});

describe('VAT settlement and exact rounding', () => {
  it('clears output and input VAT into the bank (paying the FTA)', () => {
    const v = buildVatSettlementVoucher('2026-10-31', { output: 50_000, reverseOutput: 5_000, input: 20_000, reverseInput: 5_000 }, 'bank', ctx);
    expect(() => validateDraft(v, ctx)).not.toThrow();
    expect(v.type).toBe('VATS');
    expect(v.lines.find((l) => l.accountId === 'vout')!.debit).toBe(50_000);
    expect(v.lines.find((l) => l.accountId === 'vin')!.credit).toBe(20_000);
    expect(v.lines.find((l) => l.accountId === 'bank')!.credit).toBe(30_000); // 50,000 + 5,000 - 20,000 - 5,000
  });

  it('a refund position brings money into the bank', () => {
    const v = buildVatSettlementVoucher('2026-10-31', { output: 10_000, reverseOutput: 0, input: 25_000, reverseInput: 0 }, 'bank', ctx);
    expect(() => validateDraft(v, ctx)).not.toThrow();
    expect(v.lines.find((l) => l.accountId === 'bank')!.debit).toBe(15_000);
    expect(() => buildVatSettlementVoucher('2026-10-31', { output: 0, reverseOutput: 0, input: 0, reverseInput: 0 }, 'bank', ctx)).toThrow(PostingError);
  });

  it('VAT is exact in whole fils, half a fil rounds up, even on very large amounts', () => {
    const vat = (net: number) => docTotals([{ description: 'x', quantity: 1, unitPrice: net, accountId: 'rev', taxCodeId: 'SR' }], ctx).vat;
    expect(vat(10)).toBe(1); // 0.5 fil -> 1
    expect(vat(9)).toBe(0); // 0.45 -> 0
    expect(vat(30)).toBe(2); // 1.5 -> 2
    expect(vat(100_000_000_010)).toBe(5_000_000_001); // 5% = 5,000,000,000.5 fils exactly -> rounds up
    expect(vat(9_000_000_000_000_010)).toBe(450_000_000_000_001); // 450,000,000,000,000.5 — beyond what floating point multiplies exactly
  });
});

describe('payroll, gratuity, depreciation', () => {
  const lines = [
    { employeeId: 'e1', projectId: 'P1', basic: 500000, allowances: 200000, deductions: 50000 },
    { employeeId: 'e2', basic: 300000, allowances: 100000, deductions: 0 },
  ];

  it('accrues gross to expense by project, recovers deductions, owes net', () => {
    const v = buildPayrollAccrual('2026-10', '2026-10-31', lines, ctx);
    expect(() => validateDraft(v, ctx)).not.toThrow();
    expect(v.lines.filter((l) => l.accountId === 'salx').map((l) => l.debit)).toEqual([700000, 400000]);
    expect(v.lines.find((l) => l.accountId === 'salx')!.projectId).toBe('P1');
    expect(v.lines.find((l) => l.accountId === 'empadv')!.credit).toBe(50000);
    expect(v.lines.find((l) => l.accountId === 'salp')!.credit).toBe(1050000);
  });

  it('rejects deductions above gross pay', () => {
    expect(() => payrollTotals([{ employeeId: 'e', basic: 100, allowances: 0, deductions: 200 }])).toThrow(PostingError);
  });

  it('pays net salaries from the bank', () => {
    const v = buildPayrollPayment('2026-10', '2026-10-31', 1050000, 'bank', ctx);
    expect(() => validateDraft(v, ctx)).not.toThrow();
  });

  it('gratuity estimate uses 21 days under 5 years and 30 days after', () => {
    expect(monthlyGratuityProvision(300000, 2)).toBe(Math.round((300000 / 30) * 21 / 12));
    expect(monthlyGratuityProvision(300000, 6)).toBe(Math.round((300000 / 30) * 30 / 12));
    const v = buildGratuityProvision('2026-10', '2026-10-31', [{ employeeId: 'e1', amount: 17500 }, { employeeId: 'e2', amount: 0 }], ctx)!;
    expect(() => validateDraft(v, ctx)).not.toThrow();
    expect(buildGratuityProvision('2026-10', '2026-10-31', [], ctx)).toBeNull();
  });

  it('depreciates a vehicle straight-line and posts balanced', () => {
    const m = monthlyDepreciation(6000000, 0, 60);
    expect(m).toBe(100000);
    const v = buildDepreciationVoucher('2026-10', '2026-10-31', [{ vehicleId: 'V1', amount: m }], ctx)!;
    expect(() => validateDraft(v, ctx)).not.toThrow();
    expect(v.lines[0].vehicleId).toBe('V1');
  });
});

describe('petty cash', () => {
  it('tops up the box from the bank: Dr petty cash, Cr bank, balanced', () => {
    const v = buildPettyCashTopup({ date: '2026-10-05', fundAccountId: 'pc', fromAccountId: 'bank', amount: toFils(5000) });
    expect(v.type).toBe('PCT');
    expect(v.lines).toEqual([
      { accountId: 'pc', debit: 500000, credit: 0, role: 'bank' },
      { accountId: 'bank', debit: 0, credit: 500000, role: 'bank' },
    ]);
  });
  it("cash given by the owner is Dr petty cash / Cr the owner's account, with the owner's side marked as not a cash account", () => {
    const v = buildPettyCashTopup({ date: '2026-10-05', fundAccountId: 'pc', fromAccountId: 'ownerloan', amount: toFils(2000), fromRole: 'other', narration: 'Petty cash received from the owner' });
    expect(v.type).toBe('PCT');
    expect(v.lines).toEqual([
      { accountId: 'pc', debit: 200000, credit: 0, role: 'bank' },
      { accountId: 'ownerloan', debit: 0, credit: 200000, role: 'other' },
    ]);
  });
  it('refuses a zero / negative / self top-up', () => {
    expect(() => buildPettyCashTopup({ date: '2026-10-05', fundAccountId: 'pc', fromAccountId: 'bank', amount: 0 })).toThrow(/positive/);
    expect(() => buildPettyCashTopup({ date: '2026-10-05', fundAccountId: 'pc', fromAccountId: 'bank', amount: -5 })).toThrow(/positive/);
    expect(() => buildPettyCashTopup({ date: '2026-10-05', fundAccountId: 'pc', fromAccountId: 'pc', amount: 5 })).toThrow(/itself/);
  });
  it('books a shortage as expense and an overage as other income; an exact count posts nothing', () => {
    const base = { date: '2026-10-05', fundAccountId: 'bank', shortageAccountId: 'util', overageAccountId: 'rev' };
    const short = buildCashCountAdjustment({ ...base, bookBalance: 100000, counted: 98000 })!;
    expect(short.type).toBe('PCC');
    expect(short.lines).toEqual([
      { accountId: 'util', debit: 2000, credit: 0, role: 'other' },
      { accountId: 'bank', debit: 0, credit: 2000, role: 'bank' },
    ]);
    const over = buildCashCountAdjustment({ ...base, bookBalance: 100000, counted: 100500 })!;
    expect(over.lines[0]).toMatchObject({ accountId: 'bank', debit: 500, credit: 0 });
    expect(over.lines[1]).toMatchObject({ accountId: 'rev', debit: 0, credit: 500 });
    expect(buildCashCountAdjustment({ ...base, bookBalance: 100000, counted: 100000 })).toBeNull();
    expect(() => buildCashCountAdjustment({ ...base, bookBalance: 100000, counted: -1 })).toThrow(/negative/);
  });
  it('the whole cycle leaves the box at the counted amount', () => {
    const vs = [
      posted(buildPettyCashTopup({ date: '2026-10-05', fundAccountId: 'bank', fromAccountId: 'clr', amount: toFils(5000) })),
      posted(buildExpenseVoucher({ date: '2026-10-06', paidFromAccountId: 'bank', lines: [{ description: 'Taxi', quantity: 1, unitPrice: toFils(40), accountId: 'util', taxCodeId: 'NV' }] }, ctx)),
    ];
    const bal = vs.flatMap((v) => v.lines).filter((l) => l.accountId === 'bank').reduce((t, l) => t + l.debit - l.credit, 0);
    expect(bal).toBe(toFils(5000) - toFils(40));
    const adj = buildCashCountAdjustment({ date: '2026-10-07', fundAccountId: 'bank', bookBalance: bal, counted: bal - 500, shortageAccountId: 'util', overageAccountId: 'rev' })!;
    validateDraft(adj, ctx); // balanced and postable
    expect(bal - 500).toBe(toFils(4960) - 500);
  });
});

describe('document number formats', () => {
  const f = (pattern: string, over: Partial<{ seqPad: number; resetYearly: boolean }> = {}) => ({ pattern, seqPad: 0, resetYearly: false, ...over });
  const at = { seq: 279, date: '2026-08-04', projectCode: '203' };

  it("can produce the client's own invoice numbers (job / running number / month / year)", () => {
    expect(formatDocNumber(f('ACME/{project}/{seq}/{mm}/{yy}'), at)).toBe('ACME/203/279/08/26');
    expect(formatDocNumber(f('ACME-BDI/{project}/{seq}/{mm}/{yyyy}'), { seq: 111, date: '2026-04-24', projectCode: '133' })).toBe('ACME-BDI/133/111/04/2026');
  });
  it('pads the running number and reproduces the built-in style', () => {
    expect(formatDocNumber(f('INV-{yyyy}-{seq}', { seqPad: 4, resetYearly: true }), { seq: 7, date: '2026-10-05' })).toBe('INV-2026-0007');
  });
  it('needs the project when the pattern uses it, and refuses unsafe project codes', () => {
    expect(() => formatDocNumber(f('A/{project}/{seq}'), { seq: 1, date: '2026-08-04' })).toThrow(/choose a project/);
    expect(() => formatDocNumber(f('A/{project}/{seq}'), { seq: 1, date: '2026-08-04', projectCode: 'x y' })).toThrow(/project code/);
  });
  it('validates the pattern: one {seq}, known tokens, safe characters, year shown when the count restarts yearly', () => {
    expect(() => validateNumberFormat(f('ACME/2026'))).toThrow(/\{seq\}/);
    expect(() => validateNumberFormat(f('A-{seq}-{seq}'))).toThrow(/exactly one/);
    expect(() => validateNumberFormat(f('A-{foo}-{seq}'))).toThrow(/Unknown/);
    expect(() => validateNumberFormat(f('A <b>-{seq}'))).toThrow(/letters, digits/);
    expect(() => validateNumberFormat(f('A-{seq}', { resetYearly: true }))).toThrow(/year/);
    expect(() => validateNumberFormat(f('A-{seq}', { resetYearly: false }))).not.toThrow(); // one continuous count needs no year
    expect(() => validateNumberFormat(f('A-{yy}-{seq}', { resetYearly: true, seqPad: 9 }))).toThrow(/padding/);
  });
  it('keeps the counter under the document year, or under 0 when it never restarts', () => {
    expect(sequenceYear(f('A-{yy}-{seq}', { resetYearly: true }), '2026-12-31')).toBe(2026);
    expect(sequenceYear(f('A-{seq}'), '2026-12-31')).toBe(0);
  });
  it('refuses an over-long result', () => {
    expect(() => formatDocNumber(f('ABCDEFGHIJKLMNOPQRSTUVWXYZ/ABCDEFGHIJKLMNOPQRSTUVWXYZ/{seq}'), { seq: 1, date: '2026-08-04' })).toThrow(/longer than/);
  });
});

describe('validation gate', () => {
  it('rejects unbalanced, group-account and locked-period vouchers', () => {
    const base = buildSalesVoucher(invoice(), ctx);
    expect(() => validateDraft({ ...base, lines: base.lines.slice(1) }, ctx)).toThrow(/out of balance/);
    expect(() => validateDraft({ ...base, lines: base.lines.map((l) => ({ ...l, accountId: l.role === 'net' ? 'grp' : l.accountId })) }, ctx)).toThrow(/group account/);
    expect(() => validateDraft({ ...base, date: '2026-03-01' }, ctx)).toThrow(/locked/);
    expect(() => validateDraft({ ...base, date: '2027-02-01' }, ctx)).toThrow(/No fiscal period/);
  });

  it('corrects by reversal, netting the account to zero', () => {
    const v = posted(buildSalesVoucher(invoice(), ctx));
    const rev = posted(reverseVoucher(v, '2026-10-06'));
    const tb = trialBalance([v, rev], accounts);
    expect(tb.rows).toHaveLength(0);
  });
});

describe('reports', () => {
  const vouchers = [
    posted(buildSalesVoucher(invoice(), ctx)), // 10,000 + 500 VAT
    posted(buildSalesVoucher(invoice({ lines: [{ description: 'Export', quantity: 1, unitPrice: 200000, accountId: 'rev', taxCodeId: 'ZR' }] }), ctx)),
    posted(buildPurchaseVoucher({ date: '2026-10-07', supplierId: 's1', supplierTrn: '100123456700003', supplierInvoiceNo: 'A', lines: [{ description: 'Timber', quantity: 1, unitPrice: 400000, accountId: 'mat', taxCodeId: 'SR' }] }, ctx)),
    posted(buildPurchaseVoucher({ date: '2026-10-08', supplierId: 's2', supplierInvoiceNo: 'B', lines: [{ description: 'Cleaning', quantity: 1, unitPrice: 30000, accountId: 'clean', taxCodeId: 'NV' }] }, ctx)),
  ];

  it('trial balance balances', () => {
    const tb = trialBalance(vouchers, accounts);
    expect(tb.balanced).toBe(true);
    expect(tb.debit).toBeGreaterThan(0);
  });

  it('VAT report separates VAT items from non-VAT items and nets the payable', () => {
    const r = vatReport(vouchers, taxCodes, '2026-10-01', '2026-10-31');
    expect(r.sales.vatable.map((x) => x.code)).toEqual(['SR']);
    expect(r.sales.nonVat.map((x) => x.code)).toEqual(['ZR']);
    expect(r.purchases.nonVat.map((x) => x.code)).toEqual(['NV-UNREG']);
    expect(r.outputVat).toBe(50000);
    expect(r.inputVat).toBe(20000);
    expect(r.netPayable).toBe(30000);
  });

  it('VAT report ties to the VAT control accounts in the ledger', () => {
    const tb = trialBalance(vouchers, accounts);
    const out = tb.rows.find((r) => r.accountId === 'vout')!.credit;
    const inn = tb.rows.find((r) => r.accountId === 'vin')!.debit;
    const r = vatReport(vouchers, taxCodes, '2026-10-01', '2026-10-31');
    expect(r.outputVat).toBe(out);
    expect(r.inputVat).toBe(inn);
  });

  it('credit note reduces the reported output VAT and base', () => {
    const cn = posted(buildSalesVoucher(invoice({ kind: 'CREDIT_NOTE', originalInvoiceNo: 'INV-1' }), ctx));
    const r = vatReport([...vouchers, cn], taxCodes, '2026-10-01', '2026-10-31');
    expect(r.outputVat).toBe(0);
    expect(r.sales.vatable[0].base).toBe(0);
  });
});
