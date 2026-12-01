import type { Account, Fils, PostedVoucher, TaxCode } from './types';

const SALES_TYPES = new Set(['INV', 'CN']);

export interface TbRow {
  accountId: string;
  code: string;
  name: string;
  debit: Fils;
  credit: Fils;
}

/** Trial balance as at `to` (inclusive). Each account shows its net balance on one side. */
export function trialBalance(vouchers: PostedVoucher[], accounts: Account[], to?: string) {
  const sums = new Map<string, { dr: number; cr: number }>();
  for (const v of vouchers) {
    if (to && v.date > to) continue;
    for (const l of v.lines) {
      const s = sums.get(l.accountId) ?? { dr: 0, cr: 0 };
      s.dr += l.debit;
      s.cr += l.credit;
      sums.set(l.accountId, s);
    }
  }
  const rows: TbRow[] = [];
  for (const a of [...accounts].sort((x, y) => x.code.localeCompare(y.code))) {
    const s = sums.get(a.id);
    if (!s) continue;
    const net = s.dr - s.cr;
    if (net === 0) continue;
    rows.push({ accountId: a.id, code: a.code, name: a.name, debit: net > 0 ? net : 0, credit: net < 0 ? -net : 0 });
  }
  const debit = rows.reduce((t, r) => t + r.debit, 0);
  const credit = rows.reduce((t, r) => t + r.credit, 0);
  return { rows, debit, credit, balanced: debit === credit };
}

export interface VatRow {
  taxCodeId: string;
  code: string;
  name: string;
  treatment: string;
  vatBox?: string;
  /** Net value of supplies / purchases under this code. */
  base: Fils;
  /** VAT amount. */
  vat: Fils;
}

/**
 * VAT report grouped by tax code, split into sales and purchases.
 * `vatable` holds codes that carry VAT (standard / reverse-charge / blocked); `nonVat` holds zero-rated,
 * exempt, out-of-scope, unregistered-supplier and disbursement items — so the two are reported separately.
 */
export function vatReport(vouchers: PostedVoucher[], taxCodes: TaxCode[], from: string, to: string) {
  const make = () => new Map<string, { base: number; vat: number }>();
  const sales = make();
  const purchases = make();

  for (const v of vouchers) {
    if (v.date < from || v.date > to) continue;
    const isSales = SALES_TYPES.has(v.type);
    const isPurchase = v.type === 'PINV' || v.type === 'DN' || v.type === 'EXP';
    if (!isSales && !isPurchase) continue;
    const bucket = isSales ? sales : purchases;
    for (const l of v.lines) {
      if (!l.taxCodeId) continue;
      const cur = bucket.get(l.taxCodeId) ?? { base: 0, vat: 0 };
      const signed = isSales ? l.credit - l.debit : l.debit - l.credit;
      if (l.role === 'net') cur.base += (l.taxBase ?? 0) * (signed < 0 ? -1 : 1); // credit notes reduce the base
      if (l.role === 'vat') {
        // Reverse-charge posts an input and an output VAT line; report it once, from the input (debit) side.
        const rc = taxCodes.find((t) => t.id === l.taxCodeId)?.treatment === 'reverse-charge';
        if (!(rc && l.debit === 0)) cur.vat += signed;
      }
      bucket.set(l.taxCodeId, cur);
    }
  }

  const build = (m: Map<string, { base: number; vat: number }>): VatRow[] =>
    [...m.entries()].map(([id, x]) => {
      const tc = taxCodes.find((t) => t.id === id)!;
      return { taxCodeId: id, code: tc.code, name: tc.name, treatment: tc.treatment, vatBox: tc.vatBox, base: x.base, vat: x.vat };
    });

  const split = (rows: VatRow[]) => ({
    vatable: rows.filter((r) => ['standard', 'reverse-charge', 'blocked'].includes(r.treatment)),
    nonVat: rows.filter((r) => !['standard', 'reverse-charge', 'blocked'].includes(r.treatment)),
  });

  const s = split(build(sales));
  const p = split(build(purchases));
  const outputVat = s.vatable.reduce((t, r) => t + r.vat, 0);
  const inputVat = p.vatable.filter((r) => r.treatment !== 'blocked').reduce((t, r) => t + r.vat, 0);
  return { sales: s, purchases: p, outputVat, inputVat, netPayable: outputVat - inputVat };
}
