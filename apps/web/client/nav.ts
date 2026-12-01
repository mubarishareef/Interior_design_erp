import type { IconName } from './ui/Icon';

export interface NavItem { to: string; label: string; icon: IconName; perm?: string; end?: boolean; match?: string[] }
export interface NavGroup { label: string; items: NavItem[] }

/** The sidebar. An item shows only when the signed-in user has its permission (the server enforces it regardless). */
export const NAV: NavGroup[] = [
  { label: 'Overview', items: [{ to: '/', label: 'Dashboard', icon: 'dashboard', end: true }] },
  {
    label: 'Sales',
    items: [
      { to: '/sales', label: 'Invoices', icon: 'invoice', perm: 'sales.read', match: ['/sales'] },
      { to: '/proformas', label: 'Proformas', icon: 'proforma', perm: 'sales.read' },
      { to: '/credit-notes', label: 'Credit notes', icon: 'credit', perm: 'sales.read' },
      { to: '/receipts', label: 'Receipts', icon: 'receipt', perm: 'sales.read' },
      { to: '/customers', label: 'Customers', icon: 'users', perm: 'sales.read' },
    ],
  },
  {
    label: 'Purchases',
    items: [
      { to: '/purchases', label: 'Supplier bills', icon: 'cart', perm: 'purchases.read' },
      { to: '/expenses', label: 'Expenses', icon: 'wallet', perm: 'purchases.read' },
      { to: '/payments', label: 'Payments', icon: 'bank', perm: 'purchases.read' },
      { to: '/petty-cash', label: 'Petty cash', icon: 'cash', perm: 'purchases.read' },
      { to: '/suppliers', label: 'Suppliers', icon: 'truck', perm: 'purchases.read' },
    ],
  },
  {
    label: 'Accounting',
    items: [
      { to: '/journals', label: 'Journals', icon: 'book', perm: 'reports.read' },
      { to: '/vat-payment', label: 'VAT payments', icon: 'percent', perm: 'reports.read' },
      { to: '/accounts', label: 'Chart of accounts', icon: 'chart', perm: 'masters.read' },
      { to: '/tax-codes', label: 'Tax codes', icon: 'percent', perm: 'masters.read' },
      { to: '/projects', label: 'Projects', icon: 'folder', perm: 'masters.read' },
    ],
  },
  {
    label: 'People & fleet',
    items: [
      { to: '/employees', label: 'Employees', icon: 'id', perm: 'payroll.access' },
      { to: '/payroll', label: 'Payroll', icon: 'cash', perm: 'payroll.access' },
      { to: '/vehicles', label: 'Vehicles', icon: 'car', perm: 'vehicles.read' },
    ],
  },
  {
    label: 'Reporting',
    items: [
      { to: '/reports', label: 'Reports', icon: 'report', perm: 'reports.read' },
      { to: '/settings', label: 'Settings', icon: 'sliders' },
    ],
  },
];
