/**
 * First-visit help: ONE entry per section, shown once per person (see ui/HelpTips.tsx) and reopened any time with the "?" button.
 * Keys are the first part of the address ("/sales" -> "sales"); an editor page can have its own entry ("sales/new").
 * Plain words on purpose: this is the text a brand-new user reads. Keep every entry short (what it is, how to start, one thing to watch).
 * When a screen changes, change its entry here: this file is the only place the tips live.
 */
export interface HelpEntry {
  /** Short heading of the dialog. */
  title: string;
  /** One or two sentences: what this section is for. */
  what: string;
  /** The first steps, in order. */
  steps: string[];
  /** The one thing that surprises new users most. */
  watch?: string;
}

export const HELP: Record<string, HelpEntry> = {
  '': {
    title: 'Your dashboard',
    what: 'A one-page picture of the open company: what customers owe you, what you owe suppliers, cash, profit for the year and the VAT you will have to pay.',
    steps: [
      'Check the company name at the top left: every figure belongs to that company only.',
      'Click any figure to jump to the list behind it.',
      '"Needs attention" lists things that are late or about to expire.',
    ],
    watch: 'You only see the figures your role allows. If a figure is missing, your role does not include it.',
  },
  sales: {
    title: 'Tax invoices',
    what: 'The invoices you send to customers. A posted invoice is what counts in the accounts and in the VAT return.',
    steps: [
      'Press New, pick the customer, add the lines and choose a tax code on each line.',
      'Save as a draft to check it. A draft has no number and changes nothing in the accounts.',
      'Post it (accountant or administrator) to give it its number and put it into the books.',
      'Print it from the invoice page, or record the customer\'s payment in Receipts.',
    ],
    watch: 'A posted invoice is never edited or deleted. If it is wrong, void it (with a reason) and issue a new one.',
  },
  'sales/new': {
    title: 'Writing an invoice',
    what: 'Fill in the customer, dates and lines. The totals and VAT are worked out for you, and the server checks them again when you save.',
    steps: [
      'Choose the customer. Not in the list yet? Press "Add a new customer" under the field: you do not lose what you typed, and the new customer is chosen for you.',
      'Choose the project if this job has one.',
      'On each line enter the description, quantity, price, the tax code and the revenue account.',
      'Use "Save draft" if you want someone to check it first, "Save & post" if you are allowed to post.',
    ],
    watch: 'The tax code decides the VAT. Zero-rated, exempt and disbursement lines are different from 5% lines.',
  },
  proformas: {
    title: 'Proforma invoices',
    what: 'A request for payment before the work. It is not a tax invoice and never touches the accounts or the VAT return.',
    steps: [
      'Press New and fill it in like an invoice.',
      'Mark it sent when you give it to the customer.',
      'When the customer agrees, use Convert to create the real tax invoice from it.',
    ],
    watch: 'A proforma cannot be posted. It becomes "Converted" only when the invoice made from it is posted.',
  },
  'credit-notes': {
    title: 'Credit notes',
    what: 'Reduce an invoice you already sent (a returned item, a discount, an error). It also reduces the VAT you owe on it.',
    steps: [
      'Open the invoice you are correcting and create the credit note from there.',
      'Post it. Then apply it against the invoice, or refund the customer.',
    ],
    watch: 'A credit note changes the VAT return for the month it is dated in.',
  },
  receipts: {
    title: 'Receipts (money in)',
    what: 'Record when a customer pays you, and which invoices that payment settles.',
    steps: [
      'Press New, choose the customer (not in the list? use "Add a new customer" under the field), the bank or cash account and the amount.',
      'Tick the invoices the money pays. Any left-over amount stays as an advance for the customer.',
    ],
    watch: 'Receipts reduce what the customer owes. The invoice itself is not changed.',
  },
  customers: {
    title: 'Customers',
    what: 'The people and companies you invoice, with their VAT number (TRN) and payment terms.',
    steps: [
      'Press New and enter the name, TRN if they have one, and the payment terms.',
      'Open a customer to see their statement: every invoice, payment and what is still owed.',
    ],
    watch: 'Once a customer has posted invoices, changing their name or TRN needs an accountant. This protects past invoices.',
  },
  purchases: {
    title: 'Supplier bills',
    what: 'Bills you receive from suppliers and will pay later. They go into the accounts and, when the supplier charges VAT, into the VAT you can reclaim.',
    steps: [
      'Press New, choose the supplier (not in the list? use "Add a new supplier" under the field) and enter the bill number and date.',
      'Add the lines with the right tax code. Choose "supplier not VAT registered" when there is no VAT on the bill.',
      'Post it, then pay it from Payments.',
    ],
    watch: 'Pick the tax code carefully: it decides whether the VAT goes to the return, or is a cost you cannot reclaim.',
  },
  expenses: {
    title: 'Expenses',
    what: 'Costs you pay at once (no supplier bill first): fuel, cleaning, water. Choose the account they are paid from.',
    steps: [
      'Press New, choose what it was for, the amount and the account that paid.',
      'Attach the receipt photo. Post it.',
    ],
    watch: 'Expenses without VAT (cleaning, water supply) use the "not VAT registered" code, so they appear in the non-VAT report.',
  },
  payments: {
    title: 'Payments to suppliers',
    what: 'Record money you pay out against supplier bills.',
    steps: [
      'Press New, choose the supplier (not in the list? use "Add a new supplier" under the field) and the bank or cash account.',
      'Tick the bills this payment settles.',
    ],
    watch: 'You cannot pay from a petty cash box here. Petty cash has its own section.',
  },
  'petty-cash': {
    title: 'Petty cash',
    what: 'A small cash box with a limit. Money goes in as a top-up, comes out as expenses with receipts, and is counted now and then.',
    steps: [
      'An administrator creates the box and sets its limit.',
      'Top it up from the owner or from the bank. Hand money over to people who spend for the company.',
      'Record each spend as an expense paid from the box, then count the cash to check it matches.',
    ],
    watch: 'The box refuses a spend bigger than the cash in it, or without a receipt when one is required.',
  },
  suppliers: {
    title: 'Suppliers',
    what: 'The people and companies you buy from, with their TRN and payment terms.',
    steps: [
      'Press New and enter the name and TRN. Leave the TRN empty if they are not VAT registered.',
      'Open a supplier to see what you owe them and every bill and payment.',
    ],
    watch: 'A supplier cannot also be a customer under the same entry. Create it in the right list.',
  },
  journals: {
    title: 'Journals',
    what: 'The record of every accounting entry. Invoices and bills create theirs automatically. Here you can also post a manual entry.',
    steps: [
      'Open any journal to see its debits and credits and the document it came from.',
      'Press New for a manual entry. Debits must equal credits, and the date must be in an open month.',
      'To undo an entry, use Reverse. Entries are never edited or deleted.',
    ],
    watch: 'Manual journals are for accountants. Use them only when no invoice, bill or payment fits.',
  },
  'vat-payment': {
    title: 'VAT payments',
    what: 'Pay the VAT balance to the tax authority (FTA) and see how much is currently due.',
    steps: [
      'Check the VAT return report first, so you know the figure is right.',
      'Record the payment with its date. This clears the VAT balance in the books.',
    ],
    watch: 'Check the return with your accountant before you record a payment.',
  },
  accounts: {
    title: 'Chart of accounts',
    what: 'The list of accounts every entry is posted to: bank, receivables, revenue, expenses and so on.',
    steps: [
      'Add an account when you need a new type of income or cost.',
      'Do not rename or reuse an account that already has entries for a different purpose.',
    ],
    watch: 'Some accounts are tied to a role (for example VAT output or receivables). Change those only if you know why.',
  },
  'tax-codes': {
    title: 'Tax codes',
    what: 'The VAT treatments you pick on every invoice and bill line. Each one decides the rate, the accounts used and the box in the VAT return.',
    steps: [
      'Standard (5%), zero-rated, exempt, out of scope and not-registered are already set up.',
      'You will rarely need to change these. Ask your accountant first.',
    ],
    watch: 'A mistake here shows up in the VAT return.',
  },
  projects: {
    title: 'Projects',
    what: 'One entry per job. Tag invoice and bill lines with a project and you get profit per job.',
    steps: [
      'Press New and give the job a name and a customer.',
      'Choose the project on invoice and bill lines. Open a project to see what it earned and cost.',
    ],
    watch: 'A line with no project of its own takes the project of its document.',
  },
  employees: {
    title: 'Employees',
    what: 'The staff list with contract details, salary parts, visa and ID expiry dates. Only HR and administrators see it.',
    steps: [
      'Press New and fill in the name, job, salary parts and expiry dates.',
      'Open an employee to see the gratuity (end-of-service) estimate.',
    ],
    watch: 'Bank (IBAN) and ID numbers are hidden until you reveal them. Every reveal is recorded.',
  },
  payroll: {
    title: 'Payroll',
    what: 'The monthly salary run. Preview first, then create the run, then pay it.',
    steps: [
      'Press New run, choose the month and check the preview.',
      'Create the run. An administrator marks it paid from the bank account.',
    ],
    watch: 'A paid run is locked. If something is wrong, an administrator can unpay or void it.',
  },
  vehicles: {
    title: 'Vehicles',
    what: 'The vehicle register with registration and insurance expiry, plus fuel, Salik, fines, maintenance and depreciation per vehicle.',
    steps: [
      'Add each vehicle with its plate, value and expiry dates.',
      'Add costs on the vehicle page. Run depreciation each month if you use it.',
    ],
    watch: 'Vehicle costs are part of the accounts. They appear in the vehicle cost report.',
  },
  reports: {
    title: 'Reports',
    what: 'Trial balance, profit and loss, balance sheet, VAT, aging and more. They are built live from the posted entries.',
    steps: [
      'Choose a report and a date range, then print or export it.',
      '"Both companies" combines the two companies, but never combines VAT.',
    ],
    watch: 'Drafts never appear in reports. If a figure looks low, check that the document is posted.',
  },
  settings: {
    title: 'Settings',
    what: 'Company details, invoice logo and numbering, users and roles, two-step sign-in, accounting periods and imports.',
    steps: [
      'Check the company name, address and TRN first: they print on every invoice.',
      'Add your team under Users and give each person the lowest role that lets them do their job.',
      'Turn on two-step sign-in for yourself, and require it for everyone if you wish.',
    ],
    watch: 'Keep the recovery codes for two-step sign-in somewhere safe. Without them a lost phone needs an administrator reset.',
  },
};

/** The entry for an address: "/sales/new" -> "sales/new" when there is one, else the section ("sales"). */
export function helpKeyFor(pathname: string): string | null {
  const parts = pathname.split('/').filter(Boolean);
  if (parts.length === 0) return '';
  const two = `${parts[0]}/${parts[1] ?? ''}`;
  if (parts[1] === 'new' && HELP[two]) return two;
  if (parts[0] === 'reports') return 'reports';
  return HELP[parts[0]!] ? parts[0]! : null;
}
