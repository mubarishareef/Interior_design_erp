import type { ReactElement } from 'react';
import { Link, useParams } from 'react-router-dom';
import { qs } from '../../lib/api';
import { monthEnd, monthStart } from '../../lib/fmt';
import { useSession } from '../../lib/session';
import { Empty, Icon, LinkButton, PageHeader, type IconName } from '../../ui/kit';
import { Guard } from '../../ui/Guard';
import { ArAging, ApAging } from './aging';
import { BalanceSheet, CashMovements, GeneralLedger, ProfitLoss, TrialBalance } from './financial';
import { PayrollSummary, ProjectProfit, VehicleCosts } from './operations';
import { Disbursements, NonVat, VatRegister, VatReturn } from './vat';

interface Def { id: string; title: string; text: string; icon: IconName; perm?: string }
const GROUPS: { title: string; items: Def[] }[] = [
  { title: 'Financial statements', items: [
    { id: 'trial-balance', title: 'Trial balance', text: 'Every account with a balance — debits and credits must agree.', icon: 'scale' },
    { id: 'profit-loss', title: 'Profit and loss', text: 'Revenue, costs and profit for a period, or for a single project.', icon: 'chart' },
    { id: 'balance-sheet', title: 'Balance sheet', text: 'What the company owns and owes on a given date.', icon: 'bank' },
    { id: 'general-ledger', title: 'General ledger', text: 'Every posting to one account, with a running balance.', icon: 'book' },
    { id: 'cash-movements', title: 'Cash and bank movements', text: 'Money in and out of each bank and cash account, by source.', icon: 'cash' },
  ] },
  { title: 'All companies', items: [
    { id: 'group', title: 'Both companies', text: 'Profit and loss, balance sheet, cash and petty cash for all your companies side by side, with a total.', icon: 'scale' },
  ] },
  { title: 'Receivables & payables', items: [
    { id: 'ar-aging', title: 'Receivables aging', text: 'Which customers owe you money and how overdue it is.', icon: 'users' },
    { id: 'ap-aging', title: 'Payables aging', text: 'What you owe suppliers and when it falls due.', icon: 'truck' },
  ] },
  { title: 'VAT', items: [
    { id: 'vat-return', title: 'VAT return working paper', text: 'Output and input VAT, reverse charge and the net payable, checked against the ledger.', icon: 'percent' },
    { id: 'vat-register', title: 'Sales and purchases VAT register', text: 'Every invoice and bill line that went into the return.', icon: 'invoice' },
    { id: 'non-vat', title: 'Non-VAT register', text: 'Income and costs with no VAT, and why — kept apart from the return.', icon: 'shield' },
    { id: 'disbursements', title: 'Disbursement recovery', text: 'Paid for clients and not yet billed back.', icon: 'receipt' },
  ] },
  { title: 'Projects & fleet', items: [
    { id: 'projects', title: 'Project profitability', text: 'Billed, cost, profit and margin for every project.', icon: 'folder' },
    { id: 'vehicle-costs', title: 'Vehicle costs', text: 'Fuel, Salik, fines, maintenance and depreciation per vehicle.', icon: 'car' },
  ] },
  { title: 'People', items: [
    { id: 'payroll-summary', title: 'Payroll summary', text: 'Net pay and end-of-service provision by month and project.', icon: 'id', perm: 'payroll.access' },
  ] },
];

export function ReportsHub() {
  const { can } = useSession();
  const range = qs({ from: monthStart(), to: monthEnd() });
  return (
    <div className="page rep">
      <PageHeader title="Reports" sub="Every report is calculated from the same ledger, so they always agree with each other." />
      <div className="vat-pack">
        <h3>VAT pack for this month</h3>
        <div className="muted" style={{ color: 'var(--accent-ink)' }}>The four reports to review before filing the VAT return — the current month is pre-selected.</div>
        <div className="links">
          <LinkButton to={`/reports/vat-return${range}`} variant="primary" icon="percent">VAT return working paper</LinkButton>
          <LinkButton to={`/reports/vat-register${qs({ side: 'sales', from: monthStart(), to: monthEnd() })}`} icon="invoice">Sales register</LinkButton>
          <LinkButton to={`/reports/vat-register${qs({ side: 'purchases', from: monthStart(), to: monthEnd() })}`} icon="cart">Purchases register</LinkButton>
          <LinkButton to={`/reports/non-vat${range}`} icon="shield">Non-VAT register</LinkButton>
        </div>
      </div>
      {GROUPS.map((g) => {
        const items = g.items.filter((i) => !i.perm || can(i.perm));
        if (!items.length) return null;
        return (
          <div className="hub-group" key={g.title}>
            <h3>{g.title}</h3>
            <div className="grid c3">
              {items.map((i) => (
                <Link key={i.id} to={`/reports/${i.id}`} className="hub-card">
                  <h4>{i.title}<Icon name={i.icon} /></h4>
                  <p>{i.text}</p>
                </Link>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

const PAGES: Record<string, { el: () => ReactElement; perm: string }> = {
  'trial-balance': { el: TrialBalance, perm: 'reports.read' },
  'profit-loss': { el: ProfitLoss, perm: 'reports.read' },
  'balance-sheet': { el: BalanceSheet, perm: 'reports.read' },
  'general-ledger': { el: GeneralLedger, perm: 'reports.read' },
  'cash-movements': { el: CashMovements, perm: 'reports.read' },
  'ar-aging': { el: ArAging, perm: 'reports.read' },
  'ap-aging': { el: ApAging, perm: 'reports.read' },
  'vat-return': { el: VatReturn, perm: 'reports.read' },
  'vat-register': { el: VatRegister, perm: 'reports.read' },
  'non-vat': { el: NonVat, perm: 'reports.read' },
  'disbursements': { el: Disbursements, perm: 'reports.read' },
  'projects': { el: ProjectProfit, perm: 'reports.read' },
  'vehicle-costs': { el: VehicleCosts, perm: 'reports.read' },
  'payroll-summary': { el: PayrollSummary, perm: 'payroll.access' },
};

export function ReportRouter() {
  const { name = '' } = useParams();
  const def = Object.prototype.hasOwnProperty.call(PAGES, name) ? PAGES[name] : null;
  if (!def) {
    return <div className="page"><Empty title="Report not found" action={<LinkButton to="/reports">Back to all reports</LinkButton>}>There is no report called "{name}".</Empty></div>;
  }
  const Page = def.el;
  // key on the name so switching reports resets any local state (expanded rows, etc.)
  return <Guard perm={def.perm}><Page key={name} /></Guard>;
}
