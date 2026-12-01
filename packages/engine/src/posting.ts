import { roundFils } from './money';
import type {
  DocLine,
  ExpenseInput,
  JournalLine,
  LineRole,
  VoucherType,
  PostedVoucher,
  PostingContext,
  PurchaseDocInput,
  SalesDocInput,
  TaxCode,
  VoucherDraft,
} from './types';

export class PostingError extends Error {}

const VAT_TREATMENTS = new Set(['standard', 'reverse-charge', 'blocked']);

function taxCodeOf(ctx: PostingContext, id: string): TaxCode {
  const tc = ctx.taxCodes.find((t) => t.id === id);
  if (!tc) throw new PostingError(`Unknown tax code ${id}`);
  return tc;
}

/** Net and VAT for one line. VAT is rounded per line, then summed — this is the invoice rounding rule. */
export function lineAmounts(line: DocLine, tc: TaxCode) {
  const net = roundFils(line.quantity * line.unitPrice);
  // exact integer arithmetic (basis points), half a fil rounds up — no floating point on money
  const bp = Math.round(tc.rate * 10000);
  const vat = VAT_TREATMENTS.has(tc.treatment) && net > 0 ? Number((BigInt(net) * BigInt(bp) + 5000n) / 10000n) : 0;
  return { net, vat };
}

/**
 * `gross` is what is actually payable / receivable. Reverse-charge VAT is reported (it is in `vat`) but is NOT
 * owed to the supplier — the buyer accounts for it on both sides of the VAT return — so it is left out of `gross`.
 */
export function docTotals(lines: DocLine[], ctx: PostingContext) {
  let net = 0;
  let vat = 0;
  let reverseCharge = 0;
  for (const l of lines) {
    const tc = taxCodeOf(ctx, l.taxCodeId);
    const a = lineAmounts(l, tc);
    net += a.net;
    vat += a.vat;
    if (tc.treatment === 'reverse-charge') reverseCharge += a.vat;
  }
  return { net, vat, gross: net + vat - reverseCharge };
}

const ctxLine = (l: DocLine, extra: Partial<JournalLine>): Partial<JournalLine> => ({
  projectId: l.projectId,
  vehicleId: l.vehicleId,
  narration: l.description,
  ...extra,
});

/**
 * Build the voucher for a sales document. Pure: returns a draft, never mutates anything.
 * A PROFORMA can never be posted — this is the enforcement point (the UI is not trusted).
 */
export function buildSalesVoucher(doc: SalesDocInput, ctx: PostingContext): VoucherDraft {
  if (doc.kind === 'PROFORMA') {
    throw new PostingError('A proforma invoice is not a tax invoice and cannot be posted to the ledger');
  }
  if (doc.kind === 'CREDIT_NOTE' && !doc.originalInvoiceNo) {
    throw new PostingError('A credit note must reference the original invoice');
  }
  if (doc.lines.length === 0) throw new PostingError('Document has no lines');

  const credit = doc.kind === 'TAX_INVOICE'; // revenue side is credited on an invoice, debited on a credit note
  const lines: JournalLine[] = [];
  let gross = 0;

  for (const l of doc.lines) {
    const tc = taxCodeOf(ctx, l.taxCodeId);
    if (tc.treatment === 'reverse-charge' || tc.treatment === 'blocked' || tc.treatment === 'unregistered') {
      throw new PostingError(`Tax code ${tc.code} cannot be used on a sales document`);
    }
    const { net, vat } = lineAmounts(l, tc);
    gross += net + vat;
    // Disbursements are recovered costs, not revenue: they go to the clearing account.
    const revenueAccount = tc.treatment === 'disbursement' ? ctx.map.disbursementClearing : l.accountId;
    lines.push({
      accountId: revenueAccount,
      debit: credit ? 0 : net,
      credit: credit ? net : 0,
      role: 'net',
      taxCodeId: tc.id,
      taxBase: net,
      ...ctxLine(l, {}),
    });
    if (vat > 0) {
      lines.push({
        accountId: ctx.map.vatOutput,
        debit: credit ? 0 : vat,
        credit: credit ? vat : 0,
        role: 'vat',
        taxCodeId: tc.id,
        narration: `VAT ${tc.code}`,
      });
    }
  }

  lines.unshift({
    accountId: ctx.map.receivable,
    debit: credit ? gross : 0,
    credit: credit ? 0 : gross,
    role: 'party',
    partyId: doc.customerId,
  });

  return {
    type: credit ? 'INV' : 'CN',
    date: doc.date,
    narration: doc.narration ?? (credit ? 'Sales invoice' : `Credit note against ${doc.originalInvoiceNo}`),
    reference: doc.reference,
    lines,
  };
}

/** Warnings that should be shown but do not block posting. */
export function purchaseWarnings(doc: PurchaseDocInput, ctx: PostingContext): string[] {
  const out: string[] = [];
  for (const l of doc.lines) {
    const tc = taxCodeOf(ctx, l.taxCodeId);
    if ((tc.treatment === 'unregistered' || tc.treatment === 'oos') && doc.supplierTrn) {
      out.push(
        `"${l.description}" is coded ${tc.code} but the supplier has a TRN — registered suppliers normally charge 5% VAT.`,
      );
    }
  }
  return out;
}

interface PurchaseCoreOpts {
  /** The credit-side control/bank account (AP for bills, bank/cash for expenses). */
  creditAccount: string;
  creditRole: LineRole;
  partyId?: string;
  type: VoucherType;
  narration: string;
  reference?: string;
  /** Debit notes mirror a bill: every line is flipped. */
  reverse?: boolean;
}

function buildPurchaseCore(
  doc: { date: string; supplierTrn?: string; lines: DocLine[] },
  ctx: PostingContext,
  opts: PurchaseCoreOpts,
): VoucherDraft {
  if (doc.lines.length === 0) throw new PostingError('Document has no lines');
  const lines: JournalLine[] = [];
  let payable = 0;

  for (const l of doc.lines) {
    const tc = taxCodeOf(ctx, l.taxCodeId);
    if (tc.treatment === 'standard' && !doc.supplierTrn) {
      throw new PostingError(`Input VAT (${tc.code}) needs the supplier's TRN and a tax invoice`);
    }
    const { net, vat } = lineAmounts(l, tc);
    const expenseAccount = tc.treatment === 'disbursement' ? ctx.map.disbursementClearing : l.accountId;

    if (tc.treatment === 'blocked') {
      // VAT paid but not recoverable: it is part of the cost.
      lines.push({ accountId: expenseAccount, debit: net + vat, credit: 0, role: 'net', taxCodeId: tc.id, taxBase: net, ...ctxLine(l, {}) });
      payable += net + vat;
    } else if (tc.treatment === 'reverse-charge') {
      lines.push({ accountId: expenseAccount, debit: net, credit: 0, role: 'net', taxCodeId: tc.id, taxBase: net, ...ctxLine(l, {}) });
      if (vat > 0) {
        lines.push({ accountId: ctx.map.vatReverseInput, debit: vat, credit: 0, role: 'vat', taxCodeId: tc.id, narration: `RC input ${tc.code}` });
        lines.push({ accountId: ctx.map.vatReverseOutput, debit: 0, credit: vat, role: 'vat', taxCodeId: tc.id, narration: `RC output ${tc.code}` });
      }
      payable += net; // supplier is paid net of VAT
    } else {
      lines.push({ accountId: expenseAccount, debit: net, credit: 0, role: 'net', taxCodeId: tc.id, taxBase: net, ...ctxLine(l, {}) });
      if (vat > 0) {
        lines.push({ accountId: ctx.map.vatInput, debit: vat, credit: 0, role: 'vat', taxCodeId: tc.id, narration: `Input VAT ${tc.code}` });
      }
      payable += net + vat;
    }
  }

  lines.unshift({
    accountId: opts.creditAccount,
    debit: 0,
    credit: payable,
    role: opts.creditRole,
    partyId: opts.partyId,
  });

  return {
    type: opts.type,
    date: doc.date,
    narration: opts.narration,
    reference: opts.reference,
    lines: opts.reverse ? lines.map((l) => ({ ...l, debit: l.credit, credit: l.debit })) : lines,
  };
}

export function buildPurchaseVoucher(doc: PurchaseDocInput, ctx: PostingContext): VoucherDraft {
  return buildPurchaseCore(doc, ctx, {
    creditAccount: ctx.map.payable,
    creditRole: 'party',
    partyId: doc.supplierId,
    type: 'PINV',
    narration: doc.narration ?? `Supplier bill ${doc.supplierInvoiceNo}`,
    reference: doc.supplierInvoiceNo,
  });
}

/** Supplier debit note: mirrors the original bill. Must reference it. */
export function buildDebitNoteVoucher(doc: PurchaseDocInput & { originalBillNo: string }, ctx: PostingContext): VoucherDraft {
  if (!doc.originalBillNo) throw new PostingError('A debit note must reference the original bill');
  return buildPurchaseCore(doc, ctx, {
    creditAccount: ctx.map.payable,
    creditRole: 'party',
    partyId: doc.supplierId,
    type: 'DN',
    narration: doc.narration ?? `Debit note against ${doc.originalBillNo}`,
    reference: doc.supplierInvoiceNo,
    reverse: true,
  });
}

/** Direct expense paid at once from bank/cash/card — same VAT rules as a bill, credit goes to the money account. */
export function buildExpenseVoucher(doc: ExpenseInput, ctx: PostingContext): VoucherDraft {
  return buildPurchaseCore(doc, ctx, {
    creditAccount: doc.paidFromAccountId,
    creditRole: 'bank',
    partyId: doc.payeeId,
    type: 'EXP',
    narration: doc.narration ?? 'Expense',
    reference: doc.reference,
  });
}

/** A proforma becomes a NEW tax-invoice document with a link back; the proforma itself is then locked. */
export function convertProformaToInvoice(proforma: SalesDocInput, proformaNo: string, date: string): SalesDocInput {
  if (proforma.kind !== 'PROFORMA') throw new PostingError('Only a proforma can be converted');
  return { ...proforma, kind: 'TAX_INVOICE', date, convertedFrom: proformaNo };
}

/** Corrections are reversals, never edits or deletes. */
export function reverseVoucher(v: PostedVoucher, date: string, narration?: string): VoucherDraft {
  return {
    // Keep the original type so VAT and sales/purchase reports see the reversal as the same kind of document, with opposite sign.
    type: v.type,
    date,
    narration: narration ?? `Reversal of ${v.voucherNo}`,
    reference: v.voucherNo,
    lines: v.lines.map((l) => ({ ...l, debit: l.credit, credit: l.debit })),
  };
}

/** The single posting gate. The server calls this on every draft before persisting. */
export function validateDraft(d: VoucherDraft, ctx: PostingContext): void {
  if (d.lines.length < 2) throw new PostingError('A voucher needs at least two lines');
  let dr = 0;
  let cr = 0;
  for (const l of d.lines) {
    if (!Number.isSafeInteger(l.debit) || !Number.isSafeInteger(l.credit)) throw new PostingError('Amounts must be whole fils');
    if (l.debit < 0 || l.credit < 0) throw new PostingError('Negative amounts are not allowed');
    if (l.debit > 0 && l.credit > 0) throw new PostingError('A line cannot be both debit and credit');
    const acc = ctx.accounts.find((a) => a.id === l.accountId);
    if (!acc) throw new PostingError(`Unknown account ${l.accountId}`);
    if (!acc.isPostable) throw new PostingError(`Account ${acc.code} is a group account and cannot be posted to`);
    dr += l.debit;
    cr += l.credit;
  }
  if (dr !== cr) throw new PostingError(`Voucher is out of balance: debit ${dr} vs credit ${cr} fils`);
  if (dr === 0) throw new PostingError('Voucher has no value');

  const period = ctx.periods.find((p) => d.date >= p.start && d.date <= p.end);
  if (!period) throw new PostingError(`No fiscal period covers ${d.date}`);
  if (period.status !== 'open') throw new PostingError(`Period ${period.start}..${period.end} is ${period.status}`);
}
