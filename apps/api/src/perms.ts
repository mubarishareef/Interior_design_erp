// One place for authorization. Deny by default. The UI hides things for convenience only;
// every route checks here, on the server.

export type Role = 'admin' | 'accountant' | 'clerk' | 'hr' | 'viewer';

export const ALL_PERMS = [
  'masters.read', 'masters.write', 'accounts.write', 'tax.write', 'periods.manage', 'company.edit', 'users.manage',
  'sales.read', 'sales.create', 'sales.post',
  'purchases.read', 'purchases.create', 'purchases.post',
  'settle.create', 'journal.post', 'reports.read', 'audit.read', 'import.run', 'attachments.write',
  'vehicles.read', 'vehicles.write', 'vehicles.costs',
  // payroll data (salaries, WPS, EOSB) is its own gate
  'payroll.access', 'employees.write', 'payroll.run', 'payroll.pay',
] as const;
export type Perm = (typeof ALL_PERMS)[number];

const base: Record<Role, Perm[]> = {
  admin: [...ALL_PERMS],
  accountant: [
    'masters.read', 'masters.write', 'accounts.write', 'tax.write', 'periods.manage',
    'sales.read', 'sales.create', 'sales.post', 'purchases.read', 'purchases.create', 'purchases.post',
    'settle.create', 'journal.post', 'reports.read', 'audit.read', 'import.run', 'attachments.write',
    'vehicles.read', 'vehicles.write', 'vehicles.costs',
  ],
  clerk: [
    'masters.read', 'masters.write', 'sales.read', 'sales.create', 'purchases.read', 'purchases.create',
    'attachments.write', 'vehicles.read', 'vehicles.costs',
  ],
  hr: ['masters.read', 'vehicles.read', 'vehicles.write', 'payroll.access', 'employees.write', 'payroll.run'],
  viewer: ['masters.read', 'sales.read', 'purchases.read', 'reports.read', 'vehicles.read'],
};

/**
 * Effective permissions for a membership. Payroll data is only reachable with `payroll.access`,
 * which comes from the hr/admin role or the per-company `can_access_payroll` flag — never from "accountant" alone.
 */
export function permsFor(role: Role, canAccessPayroll: boolean): Set<Perm> {
  const s = new Set<Perm>(base[role] ?? []);
  if (canAccessPayroll) s.add('payroll.access');
  if (role === 'admin') s.add('payroll.pay');
  if (canAccessPayroll && (role === 'accountant')) {
    s.add('payroll.run');
    s.add('payroll.pay');
  }
  return s;
}

export const ROLES: Role[] = ['admin', 'accountant', 'clerk', 'hr', 'viewer'];
