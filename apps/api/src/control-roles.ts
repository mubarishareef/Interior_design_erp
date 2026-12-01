// Account roles that are fed by documents (invoices, bills, receipts, VAT, payroll). Posting to them by hand, or using them as the other
// side of a cash movement, would break the sub-ledger tie-out (AR / AP / VAT). One list, used everywhere.
export const CONTROL_ROLES = [
  'receivable', 'payable', 'vatOutput', 'vatInput', 'vatReverseOutput', 'vatReverseInput',
  'customerAdvances', 'disbursementClearing', 'salariesPayable', 'eosbProvision',
] as const;
