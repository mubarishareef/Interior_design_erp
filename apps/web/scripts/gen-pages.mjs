// Generates one App Router page per ORIGINAL route (apps/web/src/App.tsx + pages/*/index.tsx), rendering exactly the element the
// original route rendered, including its <Guard>. Re-run after changing ROUTES:  node scripts/gen-pages.mjs
// The original route files and components are used unchanged from client/; react-router-dom is aliased to client-next/router-compat.
import fs from 'node:fs';
import path from 'node:path';

const G = (perm, el) => `<Guard perm="${perm}">${el}</Guard>`;
// [path, { component: module path (relative to client/pages) }, JSX]
const ROUTES = [
  // App.tsx
  ['/', { Dashboard: 'Dashboard' }, '<Dashboard />'],
  // sales/index.tsx
  ['/sales', { SalesList: 'sales/SalesList' }, G('sales.read', '<SalesList kind="TAX_INVOICE" />')],
  ['/proformas', { SalesList: 'sales/SalesList' }, G('sales.read', '<SalesList kind="PROFORMA" />')],
  ['/credit-notes', { SalesList: 'sales/SalesList' }, G('sales.read', '<SalesList kind="CREDIT_NOTE" />')],
  ['/sales/new', { SalesEditor: 'sales/SalesEditor' }, G('sales.create', '<SalesEditor />')],
  ['/sales/[id]', { SalesView: 'sales/SalesView' }, G('sales.read', '<SalesView />')],
  ['/sales/[id]/edit', { SalesEditor: 'sales/SalesEditor' }, G('sales.create', '<SalesEditor />')],
  ['/receipts', { ReceiptsList: 'sales/Receipts' }, G('sales.read', '<ReceiptsList />')],
  ['/receipts/new', { ReceiptNew: 'sales/Receipts' }, G('settle.create', '<ReceiptNew />')],
  ['/receipts/[id]', { ReceiptView: 'sales/Receipts' }, G('sales.read', '<ReceiptView />')],
  ['/customers', { CustomersList: 'sales/Customers' }, G('sales.read', '<CustomersList />')],
  ['/customers/[id]', { CustomerView: 'sales/Customers' }, G('sales.read', '<CustomerView />')],
  // purchases/index.tsx (read / write / pay helpers)
  ['/purchases', { PurchaseList: 'purchases/PurchaseList' }, G('purchases.read', '<PurchaseList mode="bills" />')],
  ['/purchases/new', { PurchaseEditor: 'purchases/PurchaseEditor' }, G('purchases.create', '<PurchaseEditor />')],
  ['/purchases/[id]', { PurchaseView: 'purchases/PurchaseView' }, G('purchases.read', '<PurchaseView />')],
  ['/purchases/[id]/edit', { PurchaseEditor: 'purchases/PurchaseEditor' }, G('purchases.create', '<PurchaseEditor />')],
  ['/expenses', { PurchaseList: 'purchases/PurchaseList' }, G('purchases.read', '<PurchaseList mode="expenses" />')],
  ['/expenses/new', { PurchaseEditor: 'purchases/PurchaseEditor' }, G('purchases.create', '<PurchaseEditor forcedKind="EXPENSE" />')],
  ['/expenses/[id]', { PurchaseView: 'purchases/PurchaseView' }, G('purchases.read', '<PurchaseView />')],
  ['/expenses/[id]/edit', { PurchaseEditor: 'purchases/PurchaseEditor' }, G('purchases.create', '<PurchaseEditor />')],
  ['/payments', { PaymentList: 'purchases/Payments' }, G('purchases.read', '<PaymentList />')],
  ['/payments/new', { PaymentNew: 'purchases/Payments' }, G('settle.create', '<PaymentNew />')],
  ['/payments/[id]', { PaymentDetail: 'purchases/Payments' }, G('purchases.read', '<PaymentDetail />')],
  ['/suppliers', { SupplierList: 'purchases/Suppliers' }, G('purchases.read', '<SupplierList />')],
  ['/suppliers/[id]', { SupplierDetail: 'purchases/Suppliers' }, G('purchases.read', '<SupplierDetail />')],
  // petty/index.tsx
  ['/petty-cash', { PettyCash: 'petty/PettyCash' }, G('purchases.read', '<PettyCash />')],
  ['/petty-cash/[id]', { PettyFund: 'petty/PettyFund' }, G('purchases.read', '<PettyFund />')],
  // accounting/index.tsx (g helper)
  ['/journals', { JournalList: 'accounting/Journals' }, G('reports.read', '<JournalList />')],
  ['/journals/new', { JournalNew: 'accounting/Journals' }, G('journal.post', '<JournalNew />')],
  ['/journals/[id]', { JournalView: 'accounting/Journals' }, G('reports.read', '<JournalView />')],
  ['/accounts', { Accounts: 'accounting/Accounts' }, G('masters.read', '<Accounts />')],
  ['/tax-codes', { TaxCodes: 'accounting/TaxCodes' }, G('masters.read', '<TaxCodes />')],
  ['/projects', { ProjectList: 'accounting/Projects' }, G('masters.read', '<ProjectList />')],
  ['/projects/[id]', { ProjectDetail: 'accounting/Projects' }, G('masters.read', '<ProjectDetail />')],
  // people/index.tsx
  ['/employees', { Employees: 'people/Employees' }, G('payroll.access', '<Employees />')],
  ['/employees/[id]', { EmployeeDetail: 'people/EmployeeDetail' }, G('payroll.access', '<EmployeeDetail />')],
  ['/payroll', { Payroll: 'people/Payroll' }, G('payroll.access', '<Payroll />')],
  ['/payroll/[id]', { PayrollRun: 'people/PayrollRun' }, G('payroll.access', '<PayrollRun />')],
  // fleet/index.tsx
  ['/vehicles', { Vehicles: 'fleet/Vehicles' }, G('vehicles.read', '<Vehicles />')],
  ['/vehicles/[id]', { VehicleDetail: 'fleet/VehicleDetail' }, G('vehicles.read', '<VehicleDetail />')],
  // reports/index.tsx
  ['/reports', { ReportsHub: 'reports/hub' }, G('reports.read', '<ReportsHub />')],
  ['/reports/group', { GroupReport: 'reports/group' }, G('reports.read', '<GroupReport />')],
  // each report applies its own permission (payroll-summary needs payroll access, the rest need reports.read)
  ['/reports/[name]', { ReportRouter: 'reports/hub' }, '<ReportRouter />'],
  // settings/index.tsx: every signed-in user can open Settings; the tabs apply their own permissions
  ['/settings', { Settings: 'settings/Settings' }, '<Settings />'],
  // vat/index.tsx
  ['/vat-payment', { VatPayment: 'vat/VatPayment' }, G('reports.read', '<VatPayment />')],
];

const appDir = path.resolve(import.meta.dirname, '..', 'app');
let n = 0;
for (const [route, imports, jsx] of ROUTES) {
  const dir = path.join(appDir, ...route.split('/').filter(Boolean));
  fs.mkdirSync(dir, { recursive: true });
  const depth = route.split('/').filter(Boolean).length + 1; // app/<segments>/page.tsx -> apps/web
  const up = '../'.repeat(depth);
  const lines = ["'use client';", `// GENERATED by scripts/gen-pages.mjs from the original route table. Original route: ${route.replace(/\[(\w+)\]/g, ':$1')}`];
  if (jsx.includes('<Guard')) lines.push(`import { Guard } from '${up}client/ui/Guard';`);
  const byModule = {};
  for (const [name, mod] of Object.entries(imports)) (byModule[mod] ??= []).push(name);
  for (const [mod, names] of Object.entries(byModule)) lines.push(`import { ${names.join(', ')} } from '${up}client/pages/${mod}';`);
  lines.push('', `export default function Page() {`, `  return ${jsx};`, '}', '');
  fs.writeFileSync(path.join(dir, 'page.tsx'), lines.join('\n'));
  n++;
}
console.log(`generated ${n} pages`);
