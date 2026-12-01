// Domain types for the Interior Books posting engine.
// All money is an integer number of fils (1 AED = 100 fils). Never use floats for money.

export type Fils = number;

export type AccountType = 'Asset' | 'Liability' | 'Equity' | 'Revenue' | 'Expense';

export interface Account {
  id: string;
  code: string;
  name: string;
  type: AccountType;
  isPostable: boolean;
}

/** Which treatment a tax code applies. Rates and box maps are data, not code. */
export type TaxTreatment =
  | 'standard' // SR 5%
  | 'zero' // ZR
  | 'exempt' // EX
  | 'oos' // out of scope (salaries, fines, government fees)
  | 'unregistered' // supplier not VAT-registered — no VAT charged
  | 'disbursement' // pass-through paid on the client's behalf
  | 'reverse-charge' // RC
  | 'blocked'; // VAT charged but not recoverable — becomes expense

export interface TaxCode {
  id: string;
  code: string;
  name: string;
  treatment: TaxTreatment;
  /** 0.05 = 5%. Zero for every treatment except standard / reverse-charge / blocked. */
  rate: number;
  /** FTA VAT 201 box — verify against the current form before go-live. */
  vatBox?: string;
}

/** Per-company account roles; each company maps these onto its own chart. */
export interface AccountMap {
  receivable: string;
  payable: string;
  vatOutput: string;
  vatInput: string;
  vatReverseOutput: string;
  vatReverseInput: string;
  customerAdvances: string;
  disbursementClearing: string;
  salariesExpense: string;
  salariesPayable: string;
  eosbExpense: string;
  eosbProvision: string;
  employeeAdvances: string;
  vehicleDepExpense: string;
  vehicleAccDep: string;
}

export type LineRole = 'party' | 'net' | 'vat' | 'bank' | 'other';

export interface JournalLine {
  accountId: string;
  debit: Fils;
  credit: Fils;
  role: LineRole;
  narration?: string;
  partyId?: string;
  projectId?: string;
  vehicleId?: string;
  taxCodeId?: string;
  /** On `net` lines: the VAT base. On `vat` lines: undefined. */
  taxBase?: Fils;
}

export type VoucherType = 'JV' | 'OB' | 'INV' | 'CN' | 'PINV' | 'DN' | 'RV' | 'PV' | 'EXP' | 'PAY' | 'EOSB' | 'DEP' | 'VATS' | 'RF' | 'PCT' | 'PCC';

export interface VoucherDraft {
  type: VoucherType;
  date: string; // yyyy-mm-dd
  narration: string;
  reference?: string;
  lines: JournalLine[];
}

export interface PostedVoucher extends VoucherDraft {
  voucherNo: string;
  reversesNo?: string;
}

export interface DocLine {
  description: string;
  quantity: number;
  /** Unit price in fils, before tax. */
  unitPrice: Fils;
  /** Revenue (sales) or expense (purchase) account. */
  accountId: string;
  taxCodeId: string;
  projectId?: string;
  vehicleId?: string;
}

export type SalesDocKind = 'PROFORMA' | 'TAX_INVOICE' | 'CREDIT_NOTE';

export interface SalesDocInput {
  kind: SalesDocKind;
  date: string;
  customerId: string;
  reference?: string;
  narration?: string;
  lines: DocLine[];
  /** Set on a tax invoice created from a proforma. */
  convertedFrom?: string;
  /** Set on a credit note. */
  originalInvoiceNo?: string;
}

export interface PurchaseDocInput {
  date: string;
  supplierId: string;
  supplierTrn?: string;
  supplierInvoiceNo: string;
  narration?: string;
  lines: DocLine[];
}

export interface ExpenseInput {
  date: string;
  /** Bank / cash / card account the money came out of. */
  paidFromAccountId: string;
  payeeId?: string;
  supplierTrn?: string;
  reference?: string;
  narration?: string;
  lines: DocLine[];
}

export interface SettlementInput {
  date: string;
  partyId: string;
  bankAccountId: string;
  amount: Fils;
  reference?: string;
  narration?: string;
}

export interface PayrollLineInput {
  employeeId: string;
  projectId?: string;
  basic: Fils;
  allowances: Fils;
  deductions: Fils;
}

export interface FiscalPeriod {
  start: string;
  end: string;
  status: 'open' | 'locked' | 'closed';
}

export interface PostingContext {
  accounts: Account[];
  taxCodes: TaxCode[];
  map: AccountMap;
  periods: FiscalPeriod[];
}
