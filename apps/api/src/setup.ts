import type { Db, Q } from '@interior-books/db';
import { hashPassword, passwordPolicy } from './security';
import type { Role } from './perms';

type AccType = 'Asset' | 'Liability' | 'Equity' | 'Revenue' | 'Expense';
// [code, name, type, isBank]
const CHART: [string, string, AccType, boolean?][] = [
  ['1010', 'Bank - Main Account', 'Asset', true], ['1020', 'Cash on Hand', 'Asset', true], ['1030', 'Petty Cash', 'Asset', true],
  ['1100', 'Trade Receivables', 'Asset'], ['1110', 'Retention Receivable', 'Asset'], ['1120', 'Unbilled Revenue (Contract Assets)', 'Asset'],
  ['1130', 'Work in Progress - Projects', 'Asset'], ['1140', 'Staff Advances', 'Asset'], ['1150', 'Prepayments', 'Asset'],
  ['1160', 'Security Deposits', 'Asset'], ['1170', 'Disbursement Clearing', 'Asset'], ['1175', 'Due from Related Company', 'Asset'],
  ['1200', 'VAT Input (Recoverable)', 'Asset'], ['1210', 'VAT Reverse-Charge Input', 'Asset'],
  ['1300', 'Vehicles', 'Asset'], ['1310', 'Accumulated Depreciation - Vehicles', 'Asset'],
  ['1320', 'Furniture and Equipment', 'Asset'], ['1330', 'Accumulated Depreciation - Equipment', 'Asset'],
  ['2010', 'Trade Payables', 'Liability'], ['2020', 'Retention Payable', 'Liability'], ['2030', 'Accrued Expenses', 'Liability'],
  ['2040', 'Customer Advances (Deferred Revenue)', 'Liability'], ['2100', 'VAT Output', 'Liability'],
  ['2110', 'VAT Reverse-Charge Output', 'Liability'], ['2120', 'VAT Payable (FTA)', 'Liability'],
  ['2200', 'Salaries Payable', 'Liability'], ['2210', 'WPS Clearing', 'Liability'], ['2220', 'End-of-Service Provision', 'Liability'],
  ['2230', 'Leave Provision', 'Liability'], ['2300', 'Due to Related Company', 'Liability'], ['2400', 'Loans', 'Liability'],
  ['3010', 'Share Capital', 'Equity'], ['3020', 'Owner Drawings', 'Equity'], ['3030', 'Retained Earnings', 'Equity'],
  ['4010', 'Contract Revenue - Fit-out', 'Revenue'], ['4020', 'Design Fees', 'Revenue'], ['4030', 'Variation Orders', 'Revenue'],
  ['4090', 'Other Income', 'Revenue'], ['4100', 'Non-VAT Income', 'Revenue'],
  ['5010', 'Materials', 'Expense'], ['5020', 'Subcontractors', 'Expense'], ['5030', 'Direct Labour', 'Expense'],
  ['5040', 'Site Costs', 'Expense'], ['5050', 'Equipment Hire', 'Expense'], ['5060', 'Transport and Delivery', 'Expense'],
  ['6010', 'Salaries and Wages', 'Expense'], ['6015', 'End-of-Service Expense', 'Expense'], ['6020', 'Visa and Labour Card Costs', 'Expense'],
  ['6030', 'Rent', 'Expense'], ['6040', 'Utilities (Electricity and Water)', 'Expense'], ['6050', 'Cleaning', 'Expense'],
  ['6060', 'Insurance', 'Expense'], ['6070', 'Professional Fees', 'Expense'], ['6080', 'Bank Charges', 'Expense'],
  ['6090', 'Non-recoverable VAT', 'Expense'], ['6100', 'Office Supplies', 'Expense'], ['6110', 'Telephone and Internet', 'Expense'],
  ['6120', 'Marketing', 'Expense'], ['6900', 'Miscellaneous Expense', 'Expense'],
  ['6510', 'Vehicle Fuel', 'Expense'], ['6520', 'Salik and Tolls', 'Expense'], ['6530', 'Traffic Fines', 'Expense'],
  ['6540', 'Vehicle Maintenance', 'Expense'], ['6550', 'Vehicle Insurance and Registration', 'Expense'], ['6560', 'Vehicle Depreciation', 'Expense'],
];

// account role -> code. Roles are per company, so a different chart can be mapped differently.
const ROLE_CODES: Record<string, string> = {
  receivable: '1100', payable: '2010', vatOutput: '2100', vatInput: '1200', vatReverseOutput: '2110', vatReverseInput: '1210',
  customerAdvances: '2040', disbursementClearing: '1170', salariesExpense: '6010', salariesPayable: '2200',
  eosbExpense: '6015', eosbProvision: '2220', employeeAdvances: '1140', vehicleDepExpense: '6560', vehicleAccDep: '1310',
  retainedEarnings: '3030', veh_fuel: '6510', veh_salik: '6520', veh_fines: '6530', veh_maintenance: '6540',
  veh_insurance: '6550', veh_registration: '6550', veh_other: '6900',
};

// [code, name, treatment, rate_bp, sales box, purchase box]  — box numbers MUST be verified against the current FTA VAT 201 form
const TAX: [string, string, string, number, string | null, string | null][] = [
  ['SR', 'Standard rated 5%', 'standard', 500, '1b', '9'],
  ['ZR', 'Zero-rated', 'zero', 0, '4', null],
  ['EX', 'Exempt', 'exempt', 0, '5', null],
  ['RC', 'Reverse charge 5%', 'reverse-charge', 500, '3', '10'],
  ['OOS', 'Out of scope (no VAT)', 'oos', 0, null, null],
  ['NV-UNREG', 'Supplier not VAT-registered (no VAT)', 'unregistered', 0, null, null],
  ['DISB', 'Disbursement / pass-through', 'disbursement', 0, null, null],
  ['BLK', 'Non-recoverable VAT 5%', 'blocked', 500, null, null],
];

export interface NewCompany {
  name: string;
  trn?: string;
  legalName?: string;
  address?: string;
  phone?: string;
  email?: string;
  bankDetails?: string;
  invoiceFooter?: string;
}

/** Create a company with a starter chart, account roles, tax codes and monthly periods (previous, current, next year). */
export async function createCompany(db: Db, c: NewCompany): Promise<string> {
  return db.tx(async (q) => {
    const co = (
      await q(
        `insert into companies (name, trn, legal_name, address, phone, email, bank_details, invoice_footer) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
        [c.name, c.trn ?? null, c.legalName ?? c.name, c.address ?? null, c.phone ?? null, c.email ?? null, c.bankDetails ?? null, c.invoiceFooter ?? null],
      )
    )[0].id as string;
    const ids = new Map<string, string>();
    for (const [code, name, type, bank] of CHART) {
      const r = await q(`insert into accounts (company_id, code, name, type, is_bank) values ($1,$2,$3,$4,$5) returning id`, [co, code, name, type, !!bank]);
      ids.set(code, r[0].id);
    }
    for (const [role, code] of Object.entries(ROLE_CODES)) {
      await q(`insert into account_mappings (company_id, role, account_id) values ($1,$2,$3)`, [co, role, ids.get(code)]);
    }
    for (const [code, name, treatment, bp, box, pbox] of TAX) {
      await q(`insert into tax_codes (company_id, code, name, treatment, rate_bp, vat_box, vat_box_purchase) values ($1,$2,$3,$4,$5,$6,$7)`, [co, code, name, treatment, bp, box, pbox]);
    }
    const y = new Date().getUTCFullYear();
    for (const year of [y - 1, y, y + 1]) await addYearPeriods(q, co, year);
    return co;
  });
}

export async function addYearPeriods(q: Q, companyId: string, year: number) {
  for (let m = 1; m <= 12; m++) {
    const start = `${year}-${String(m).padStart(2, '0')}-01`;
    const end = new Date(Date.UTC(year, m, 0)).toISOString().slice(0, 10);
    await q(`insert into fiscal_periods (company_id, start_date, end_date) values ($1,$2,$3) on conflict (company_id, start_date) do nothing`, [companyId, start, end]);
  }
}

export async function createUser(db: Db, u: { email: string; password: string; displayName?: string }): Promise<string> {
  const email = u.email.trim().toLowerCase();
  const problem = passwordPolicy(u.password, email);
  if (problem) throw new Error(problem);
  const hash = await hashPassword(u.password);
  return db.tx(async (q) => (await q(`insert into users (email, password_hash, display_name) values ($1,$2,$3) returning id`, [email, hash, u.displayName ?? null]))[0].id as string);
}

export async function addMembership(db: Db, userId: string, companyId: string, role: Role, canAccessPayroll = false) {
  await db.tx((q) =>
    q(
      `insert into memberships (user_id, company_id, role, can_access_payroll) values ($1,$2,$3,$4)
       on conflict (user_id, company_id) do update set role = excluded.role, can_access_payroll = excluded.can_access_payroll`,
      [userId, companyId, role, canAccessPayroll],
    ),
  );
}
