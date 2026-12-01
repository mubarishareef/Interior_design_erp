import { Link } from 'react-router-dom';
import { useQuery } from '../lib/api';
import { aed, daysUntil } from '../lib/fmt';
import { useSession } from '../lib/session';
import { Badge, Icon, Loading, LinkButton, Money, PageHeader, Stat, type IconName } from '../ui/kit';

const greeting = () => { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'; };

function Attention({ icon, text, to, tone }: { icon: IconName; text: React.ReactNode; to: string; tone?: 'red' | 'yellow' | 'neutral' }) {
  return (
    <Link to={to} className="attn">
      <span className={`attn-icon ${tone ?? 'neutral'}`}><Icon name={icon} size={16} /></span>
      <span className="grow">{text}</span>
      <Icon name="right" size={14} />
    </Link>
  );
}

export function Dashboard() {
  const { me, company, can } = useSession();
  const q = useQuery<any>('/api/dashboard');
  const veh = useQuery<any[]>(can('vehicles.read') ? '/api/vehicles-expiries?days=30' : null);
  const emp = useQuery<any[]>(can('payroll.access') ? '/api/employees-expiries?days=30' : null);
  const d = q.data;
  const first = (me?.user.displayName ?? me?.user.email ?? '').split(/[\s@]/)[0];
  const attention: React.ReactNode[] = [];

  if (d) {
    if (d.overdueReceivable > 0) attention.push(<Attention key="od" icon="clock" tone="red" to="/sales?open=1" text={<><strong>AED {aed(d.overdueReceivable)}</strong> is overdue from customers</>} />);
    if (d.drafts > 0 && can('sales.read')) attention.push(<Attention key="dr" icon="edit" to="/sales?status=draft" text={<><strong>{d.drafts}</strong> draft{d.drafts > 1 ? 's' : ''} waiting to be posted</>} />);
    if (d.proformasOpen > 0) attention.push(<Attention key="pf" icon="proforma" to="/proformas" text={<><strong>{d.proformasOpen}</strong> open proforma{d.proformasOpen > 1 ? 's' : ''} not yet billed</>} />);
  }
  for (const v of (veh.data ?? []).slice(0, 4)) {
    const n = daysUntil(v.expiry) ?? 0;
    attention.push(<Attention key={`v${v.id}${v.doc}`} icon="car" tone={n <= 7 ? 'red' : 'yellow'} to={`/vehicles/${v.id}`} text={<><strong>{v.plate}</strong> — {v.doc} {n < 0 ? `expired ${-n} days ago` : n === 0 ? 'expires today' : `expires in ${n} days`}</>} />);
  }
  for (const e of (emp.data ?? []).slice(0, 4)) {
    const n = daysUntil(e.expiry) ?? 0;
    attention.push(<Attention key={`e${e.id}${e.doc}`} icon="id" tone={n <= 7 ? 'red' : 'yellow'} to={`/employees/${e.id}`} text={<><strong>{e.name}</strong> — {e.doc} {n < 0 ? `expired ${-n} days ago` : `expires in ${n} days`}</>} />);
  }

  const actions: { to: string; label: string; icon: IconName; perm: string }[] = [
    { to: '/sales/new?kind=TAX_INVOICE', label: 'New invoice', icon: 'invoice', perm: 'sales.create' },
    { to: '/sales/new?kind=PROFORMA', label: 'New proforma', icon: 'proforma', perm: 'sales.create' },
    { to: '/receipts/new', label: 'Record receipt', icon: 'receipt', perm: 'settle.create' },
    { to: '/purchases/new?kind=BILL', label: 'Enter supplier bill', icon: 'cart', perm: 'purchases.create' },
    { to: '/expenses/new', label: 'Record expense', icon: 'wallet', perm: 'purchases.create' },
    { to: '/journals/new', label: 'Manual journal', icon: 'book', perm: 'journal.post' },
  ];

  return (
    <div className="page">
      <PageHeader title={<>{greeting()}{first ? `, ${first}` : ''}</>} sub={<>{company?.name}{d ? ` · figures to ${new Date(d.asOf).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}` : ''}</>} />
      <Loading q={q}>
        {d && (
          <>
            <div className="grid c4 mb-24">
              {d.receivable !== undefined && <Stat label="Customers owe you" value={<Money v={d.receivable} />} to="/sales?open=1" hint={d.overdueReceivable > 0 ? `AED ${aed(d.overdueReceivable)} overdue` : 'Nothing overdue'} />}
              {d.payable !== undefined && <Stat label="You owe suppliers" value={<Money v={d.payable} />} to="/purchases?open=1" hint="Unpaid supplier bills" />}
              {d.profitYtd !== undefined && <Stat label="Profit this year" value={<Money v={d.profitYtd} parens />} tone={d.profitYtd < 0 ? 'neg' : undefined} hint={`Revenue ${aed(d.revenueYtd)} · costs ${aed(d.expenseYtd)}`} />}
              {d.vatPosition !== undefined && <Stat label="VAT to pay (estimate)" value={<Money v={d.vatPosition} parens />} to="/vat-payment" hint="Output VAT less input VAT not yet paid to the FTA" />}
            </div>

            <div className="grid bento">
              {d.bank && (
                <div className="card span-2">
                  <h3>Cash &amp; bank</h3>
                  <div className="col gap-8">
                    {d.bank.map((b: any) => (
                      <div key={b.id} className="row"><div className="grow"><div>{b.name}</div><div className="small muted mono">{b.code}</div></div><strong><Money v={b.balance} parens /></strong></div>
                    ))}
                    <hr className="line" style={{ margin: '4px 0' }} />
                    <div className="row"><span className="grow muted">Total</span><strong><Money v={d.bank.reduce((t: number, b: any) => t + b.balance, 0)} parens /></strong></div>
                  </div>
                </div>
              )}

              <div className="card span-2">
                <h3>Needs attention</h3>
                {attention.length ? <div className="col gap-4">{attention}</div> : <div className="muted">All clear — nothing is overdue, waiting or about to expire.</div>}
              </div>

              <div className="card span-2">
                <h3>Start something</h3>
                <div className="col gap-8">
                  {actions.filter((a) => can(a.perm)).map((a) => <LinkButton key={a.to} to={a.to} icon={a.icon} variant="secondary">{a.label}</LinkButton>)}
                </div>
              </div>

              {d.topProjects && (
                <div className="card span-4">
                  <div className="row mb-16"><h3 style={{ margin: 0 }} className="grow">Active projects</h3><Link className="link small" to="/projects">All projects</Link></div>
                  {d.topProjects.length === 0 ? <div className="muted">No project activity yet. Tag invoices and bills with a project to see its profit here.</div> : (
                    <div className="col gap-16">
                      {d.topProjects.map((p: any) => {
                        const profit = p.revenue - p.cost;
                        const pct = p.revenue > 0 ? Math.max(0, Math.min(100, Math.round((profit / p.revenue) * 100))) : 0;
                        return (
                          <Link key={p.id} to={`/projects/${p.id}`} className="proj">
                            <div className="row"><div className="grow"><strong style={{ fontWeight: 500 }}>{p.name}</strong> <span className="muted mono small">{p.code}</span></div><Badge tone={profit < 0 ? 'red' : 'green'}>{p.revenue > 0 ? `${Math.round((profit / p.revenue) * 100)}% margin` : 'No revenue'}</Badge></div>
                            <div className="bar mt-8"><i style={{ width: `${pct}%` }} /></div>
                            <div className="row small muted mt-8"><span>Revenue <Money v={p.revenue} /></span><span>Costs <Money v={p.cost} /></span><span className="grow right">Profit <strong style={{ color: 'var(--ink)' }}><Money v={profit} parens /></strong></span></div>
                          </Link>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {d.revenueMtd !== undefined && (
                <div className="card span-2">
                  <h3>This month</h3>
                  <div className="col gap-16">
                    <div><div className="row small muted"><span className="grow">Revenue</span><Money v={d.revenueMtd} /></div><div className="bar mt-8"><i style={{ width: `${Math.min(100, d.revenueMtd > 0 ? 100 : 0)}%` }} /></div></div>
                    <div><div className="row small muted"><span className="grow">Costs</span><Money v={d.expenseMtd} /></div><div className="bar mt-8"><i style={{ width: `${d.revenueMtd > 0 ? Math.min(100, Math.round((d.expenseMtd / d.revenueMtd) * 100)) : d.expenseMtd > 0 ? 100 : 0}%`, background: 'var(--faint)' }} /></div></div>
                    <div className="row"><span className="grow muted">Profit</span><strong style={{ fontSize: 20, fontFamily: 'var(--serif)' }}><Money v={d.revenueMtd - d.expenseMtd} parens /></strong></div>
                  </div>
                </div>
              )}
            </div>
          </>
        )}
      </Loading>
    </div>
  );
}
