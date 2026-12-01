import { roundFils } from './money';
import { PostingError } from './posting';
import type { Fils, PayrollLineInput, PostingContext, SettlementInput, VoucherDraft } from './types';

function positive(amount: Fils, what: string) {
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new PostingError(`${what} must be a positive amount`);
}

/** Customer receipt: Dr bank, Cr receivable (party). Allocation to invoices is tracked outside the ledger. */
export function buildReceiptVoucher(s: SettlementInput, ctx: PostingContext): VoucherDraft {
  positive(s.amount, 'Receipt');
  return {
    type: 'RV',
    date: s.date,
    narration: s.narration ?? 'Receipt from customer',
    reference: s.reference,
    lines: [
      { accountId: s.bankAccountId, debit: s.amount, credit: 0, role: 'bank' },
      { accountId: ctx.map.receivable, debit: 0, credit: s.amount, role: 'party', partyId: s.partyId },
    ],
  };
}

/** Refund of a customer credit: Dr receivable (party) - the credit note's balance is used up -, Cr bank. */
export function buildCustomerRefundVoucher(s: SettlementInput, ctx: PostingContext): VoucherDraft {
  positive(s.amount, 'Refund');
  return {
    type: 'RF',
    date: s.date,
    narration: s.narration ?? 'Refund to customer',
    reference: s.reference,
    lines: [
      { accountId: ctx.map.receivable, debit: s.amount, credit: 0, role: 'party', partyId: s.partyId },
      { accountId: s.bankAccountId, debit: 0, credit: s.amount, role: 'bank' },
    ],
  };
}

/** Supplier payment: Dr payable (party), Cr bank. */
export function buildPaymentVoucher(s: SettlementInput, ctx: PostingContext): VoucherDraft {
  positive(s.amount, 'Payment');
  return {
    type: 'PV',
    date: s.date,
    narration: s.narration ?? 'Payment to supplier',
    reference: s.reference,
    lines: [
      { accountId: ctx.map.payable, debit: s.amount, credit: 0, role: 'party', partyId: s.partyId },
      { accountId: s.bankAccountId, debit: 0, credit: s.amount, role: 'bank' },
    ],
  };
}

export function payrollTotals(lines: PayrollLineInput[]) {
  let gross = 0;
  let deductions = 0;
  for (const l of lines) {
    if (l.basic < 0 || l.allowances < 0 || l.deductions < 0) throw new PostingError('Payroll amounts cannot be negative');
    const g = l.basic + l.allowances;
    if (l.deductions > g) throw new PostingError('Deductions exceed gross pay');
    gross += g;
    deductions += l.deductions;
  }
  return { gross, deductions, net: gross - deductions };
}

/** Salary accrual: Dr salaries expense (per employee, with project), Cr deductions recovery, Cr salaries payable (net). */
export function buildPayrollAccrual(period: string, date: string, lines: PayrollLineInput[], ctx: PostingContext): VoucherDraft {
  if (lines.length === 0) throw new PostingError('Payroll run has no employees');
  const t = payrollTotals(lines);
  const out: VoucherDraft['lines'] = [];
  // ONE line per project, never per employee: ledger entries are readable by people who must not see individual pay.
  // (Per-employee detail lives only in payroll_lines, which needs payroll access.)
  const byProject = new Map<string, number>();
  for (const l of lines) byProject.set(l.projectId ?? '', (byProject.get(l.projectId ?? '') ?? 0) + l.basic + l.allowances);
  for (const [project, g] of byProject) {
    if (g > 0) out.push({ accountId: ctx.map.salariesExpense, debit: g, credit: 0, role: 'net', projectId: project || undefined, narration: `Salaries ${period}` });
  }
  if (t.deductions > 0) out.push({ accountId: ctx.map.employeeAdvances, debit: 0, credit: t.deductions, role: 'other', narration: 'Deductions / advance recovery' });
  if (t.net > 0) out.push({ accountId: ctx.map.salariesPayable, debit: 0, credit: t.net, role: 'party', narration: `Net salaries payable ${period}` });
  return { type: 'PAY', date, narration: `Payroll ${period}`, reference: period, lines: out };
}

/** Pay out the net salaries: Dr salaries payable, Cr bank. */
export function buildPayrollPayment(period: string, date: string, net: Fils, bankAccountId: string, ctx: PostingContext): VoucherDraft {
  positive(net, 'Payroll payment');
  return {
    type: 'PAY',
    date,
    narration: `Salaries paid ${period}`,
    reference: period,
    lines: [
      { accountId: ctx.map.salariesPayable, debit: net, credit: 0, role: 'party' },
      { accountId: bankAccountId, debit: 0, credit: net, role: 'bank' },
    ],
  };
}

/**
 * Monthly end-of-service (gratuity) provision — an ESTIMATE.
 * Uses 21 days' basic per year for the first 5 years of service and 30 days after (UAE labour law summary).
 * Must be confirmed by a UAE labour consultant before it is relied on (unpaid leave, contract type, etc.).
 */
export function monthlyGratuityProvision(basicMonthly: Fils, yearsOfService: number): Fils {
  const daysPerYear = yearsOfService < 5 ? 21 : 30;
  return roundFils((basicMonthly / 30) * daysPerYear / 12);
}

export function buildGratuityProvision(
  period: string,
  date: string,
  items: { employeeId: string; projectId?: string; amount: Fils }[],
  ctx: PostingContext,
): VoucherDraft | null {
  const rows = items.filter((i) => i.amount > 0);
  if (rows.length === 0) return null;
  const total = rows.reduce((t, i) => t + i.amount, 0);
  return {
    type: 'EOSB',
    date,
    narration: `End-of-service provision ${period}`,
    reference: period,
    lines: [
      ...[...rows.reduce((m, i) => m.set(i.projectId ?? '', (m.get(i.projectId ?? '') ?? 0) + i.amount), new Map<string, number>())].map(([project, amount]) => ({ accountId: ctx.map.eosbExpense, debit: amount, credit: 0, role: 'net' as const, projectId: project || undefined })), // per project, not per person
      { accountId: ctx.map.eosbProvision, debit: 0, credit: total, role: 'other' },
    ],
  };
}

/**
 * Settle VAT with the FTA: clear the four VAT accounts into the bank. `bal` holds each account's CURRENT balance in its
 * natural direction (output accounts: credit balance positive; input accounts: debit balance positive).
 * Net payable > 0 -> money leaves the bank; < 0 -> a refund arrives.
 */
export function buildVatSettlementVoucher(
  date: string,
  bal: { output: Fils; reverseOutput: Fils; input: Fils; reverseInput: Fils },
  bankAccountId: string,
  ctx: PostingContext,
  reference?: string,
): VoucherDraft {
  const lines: VoucherDraft['lines'] = [];
  const close = (accountId: string, b: Fils, creditNature: boolean) => {
    if (b === 0) return;
    const debit = creditNature ? (b > 0 ? b : 0) : b < 0 ? -b : 0;
    const credit = creditNature ? (b < 0 ? -b : 0) : b > 0 ? b : 0;
    lines.push({ accountId, debit, credit, role: 'other', narration: 'VAT settlement' });
  };
  close(ctx.map.vatOutput, bal.output, true);
  close(ctx.map.vatReverseOutput, bal.reverseOutput, true);
  close(ctx.map.vatInput, bal.input, false);
  close(ctx.map.vatReverseInput, bal.reverseInput, false);
  if (lines.length === 0) throw new PostingError('There is no VAT balance to settle');
  const dr = lines.reduce((t, l) => t + l.debit, 0);
  const cr = lines.reduce((t, l) => t + l.credit, 0);
  const net = dr - cr; // > 0: we owe the FTA
  if (net !== 0) lines.push({ accountId: bankAccountId, debit: net < 0 ? -net : 0, credit: net > 0 ? net : 0, role: 'bank', narration: net > 0 ? 'Paid to FTA' : 'Refund from FTA' });
  return { type: 'VATS', date, narration: net >= 0 ? 'VAT settlement — paid to the FTA' : 'VAT settlement — refund from the FTA', reference, lines };
}

/**
 * Petty cash received (float funding, replenishment, a hand-over from another box, or cash given by the owner):
 * Dr the petty cash account, Cr the account it came from. `fromRole` is 'bank' when the source is another cash/bank account and
 * 'other' when it is not (the owner's loan or capital account).
 */
export function buildPettyCashTopup(
  s: { date: string; fundAccountId: string; fromAccountId: string; amount: Fils; reference?: string; narration?: string; fromRole?: 'bank' | 'other' },
): VoucherDraft {
  positive(s.amount, 'Top-up');
  if (s.fundAccountId === s.fromAccountId) throw new PostingError('A petty cash fund cannot be topped up from itself');
  return {
    type: 'PCT',
    date: s.date,
    narration: s.narration ?? 'Petty cash top-up',
    reference: s.reference,
    lines: [
      { accountId: s.fundAccountId, debit: s.amount, credit: 0, role: 'bank' },
      { accountId: s.fromAccountId, debit: 0, credit: s.amount, role: s.fromRole ?? 'bank' },
    ],
  };
}

/**
 * A physical count that differs from the books. Counted cash below the book balance is a shortage (Dr expense, Cr the fund);
 * above it is an overage (Dr the fund, Cr other income). Returns null when the count agrees: nothing to post.
 */
export function buildCashCountAdjustment(
  s: { date: string; fundAccountId: string; bookBalance: Fils; counted: Fils; shortageAccountId: string; overageAccountId: string; narration?: string },
): VoucherDraft | null {
  if (!Number.isSafeInteger(s.counted) || s.counted < 0) throw new PostingError('The counted amount cannot be negative');
  const diff = s.counted - s.bookBalance;
  if (diff === 0) return null;
  const amt = Math.abs(diff);
  return diff < 0
    ? {
        type: 'PCC', date: s.date, narration: s.narration ?? 'Petty cash shortage found at count',
        lines: [
          { accountId: s.shortageAccountId, debit: amt, credit: 0, role: 'other' },
          { accountId: s.fundAccountId, debit: 0, credit: amt, role: 'bank' },
        ],
      }
    : {
        type: 'PCC', date: s.date, narration: s.narration ?? 'Petty cash overage found at count',
        lines: [
          { accountId: s.fundAccountId, debit: amt, credit: 0, role: 'bank' },
          { accountId: s.overageAccountId, debit: 0, credit: amt, role: 'other' },
        ],
      };
}

/** Straight-line monthly depreciation, whole fils. */
export function monthlyDepreciation(cost: Fils, salvage: Fils, lifeMonths: number): Fils {
  if (lifeMonths <= 0) throw new PostingError('Useful life must be positive');
  return roundFils(Math.max(0, cost - salvage) / lifeMonths);
}

export function buildDepreciationVoucher(
  period: string,
  date: string,
  items: { vehicleId: string; projectId?: string; amount: Fils }[],
  ctx: PostingContext,
): VoucherDraft | null {
  const rows = items.filter((i) => i.amount > 0);
  if (rows.length === 0) return null;
  const total = rows.reduce((t, i) => t + i.amount, 0);
  return {
    type: 'DEP',
    date,
    narration: `Vehicle depreciation ${period}`,
    reference: period,
    lines: [
      ...rows.map((i) => ({ accountId: ctx.map.vehicleDepExpense, debit: i.amount, credit: 0, role: 'net' as const, vehicleId: i.vehicleId, projectId: i.projectId })),
      { accountId: ctx.map.vehicleAccDep, debit: 0, credit: total, role: 'other' },
    ],
  };
}
