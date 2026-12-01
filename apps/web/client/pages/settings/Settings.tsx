import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, useQuery } from '../../lib/api';
import { fmtDate } from '../../lib/fmt';
import { useLookups } from '../../lib/lookups';
import { useSession } from '../../lib/session';
import { Badge, Button, Card, Check, Combobox, ErrorNote, Field, Input, Loading, Notice, PageHeader, ReasonModal, StatusBadge, Tabs, TextArea, useToast } from '../../ui/kit';
import { TrnInput } from '../../ui/TrnInput';
import { InvoiceAppearance } from './Appearance';
import { Audit } from './Audit';
import { Imports } from './Imports';
import { Members } from './Members';
import { Numbering } from './Numbering';
import { RequireTwoFactor, TwoFactorCard } from './TwoFactor';

/* ---------------------------------------------------------------- company */
function CompanyTab() {
  const toast = useToast();
  const { refresh } = useSession();
  const q = useQuery<any>('/api/company');
  const [f, setF] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { if (q.data) setF({ ...q.data, trn: q.data.trn ?? '' }); }, [q.data]);
  const set = (p: object) => setF((x: any) => ({ ...x, ...p }));

  const save = async () => {
    setErr(null);
    const trn = String(f.trn ?? '').replace(/[\s-]/g, '');
    if (trn && !/^\d{15}$/.test(trn)) return setErr('The TRN must be exactly 15 digits');
    if (!f.name?.trim()) return setErr('Enter the company name');
    setBusy(true);
    const nul = (s: string | null) => (s && s.trim() ? s.trim() : null);
    try {
      await api.put('/api/company', { name: f.name.trim(), legalName: nul(f.legalName), trn: trn || null, address: nul(f.address), phone: nul(f.phone), email: nul(f.email), bankDetails: nul(f.bankDetails), invoiceFooter: nul(f.invoiceFooter), dualControl: !!f.dualControl, invoiceStyle: f.invoiceStyle === 'simple' ? 'simple' : 'detailed', paymentMode: nul(f.paymentMode) });
      toast.ok('Company details saved');
      await refresh();
      q.reload();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  return (
    <Loading q={q}>
      {f && (
        <div className="col gap-16">
        <Card>
          <div className="form-grid">
            <Field label="Company name (shown in the sidebar)" className="s6"><Input value={f.name ?? ''} onChange={(e) => set({ name: e.target.value })} /></Field>
            <Field label="Legal name (printed on invoices)" className="s6"><Input value={f.legalName ?? ''} onChange={(e) => set({ legalName: e.target.value })} /></Field>
            <Field label="Tax registration number (TRN)" className="s6" hint="15 digits, as on your FTA registration certificate."><TrnInput className="mono" value={f.trn ?? ''} onChange={(v) => set({ trn: v })} /></Field>
            <Field label="Phone" className="s3"><Input value={f.phone ?? ''} onChange={(e) => set({ phone: e.target.value })} /></Field>
            <Field label="Email" className="s3"><Input type="email" value={f.email ?? ''} onChange={(e) => set({ email: e.target.value })} /></Field>
            <Field label="Address" className="s12"><TextArea value={f.address ?? ''} onChange={(e) => set({ address: e.target.value })} /></Field>
            <Field label="Bank details (printed on invoices)" className="s6"><TextArea value={f.bankDetails ?? ''} onChange={(e) => set({ bankDetails: e.target.value })} placeholder="Bank, account name, IBAN" /></Field>
            <Field label="Invoice footer" className="s6"><TextArea value={f.invoiceFooter ?? ''} onChange={(e) => set({ invoiceFooter: e.target.value })} placeholder="Payment terms, thank-you line..." /></Field>
          </div>
          <hr className="line" />
          <Check checked={!!f.dualControl} onChange={(v) => set({ dualControl: v })} label={<span><strong>Dual control on payroll.</strong> The person who runs payroll cannot also approve its payment.</span>} />
          <div className="small muted mt-8">Recommended once you have two people who can handle payroll. With one person it would block you, so it is off by default.</div>
          {!f.trn && <div className="mt-16"><Notice tone="warn">No TRN is set. Tax invoices must show your TRN, so add it before issuing invoices.</Notice></div>}
          <div className="mt-16"><ErrorNote error={err} /></div>
          <div className="row mt-24"><span className="grow" /><Button variant="primary" loading={busy} onClick={save}>Save changes</Button></div>
        </Card>
        <InvoiceAppearance f={f} set={set} />
        </div>
      )}
    </Loading>
  );
}

/* ---------------------------------------------------------------- periods */
function PeriodsTab() {
  const { can } = useSession();
  const toast = useToast();
  const q = useQuery<any[]>('/api/periods');
  const manage = can('periods.manage');
  const [reopen, setReopen] = useState<any>(null);
  const [closing, setClosing] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const years = useMemo(() => {
    const m = new Map<string, any[]>();
    for (const p of q.data ?? []) m.set(p.startDate.slice(0, 4), [...(m.get(p.startDate.slice(0, 4)) ?? []), p]);
    return [...m.entries()].sort((a, b) => b[0].localeCompare(a[0]));
  }, [q.data]);

  const setStatus = async (p: any, status: string, reason?: string) => {
    setErr(null);
    try { await api.post(`/api/periods/${p.id}/status`, { status, reason }); toast.ok(`Period ${status}`); q.reload(); }
    catch (e: any) { setErr(e.message); }
  };
  const addYear = async () => {
    const next = Math.max(...(q.data ?? []).map((p) => Number(p.startDate.slice(0, 4))), new Date().getFullYear()) + 1;
    try { await api.post('/api/periods/year', { year: next }); toast.ok(`${next} periods added`); q.reload(); } catch (e: any) { setErr(e.message); }
  };
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  return (
    <div className="col gap-16">
      <Notice><strong>Open</strong> periods accept postings. <strong>Locked</strong> and <strong>closed</strong> periods reject any new entry dated inside them — use this after the VAT return for a month is filed. Only an administrator can reopen a period, and must give a reason that is kept in the audit log.</Notice>
      <ErrorNote error={err} />
      <Loading q={q}>
        {years.map(([year, list]) => (
          <Card flush key={year}>
            <div className="card-head"><h3>{year}</h3><span className="small muted">{list.filter((p) => p.status !== 'open').length} of {list.length} locked or closed</span></div>
            <table className="t dense"><tbody>
              {list.map((p) => (
                <tr key={p.id}>
                  <td style={{ width: 180 }}>{MONTHS[Number(p.startDate.slice(5, 7)) - 1]}</td>
                  <td className="muted">{fmtDate(p.startDate)} – {fmtDate(p.endDate)}</td>
                  <td style={{ width: 120 }}><StatusBadge status={p.status} /></td>
                  <td className="r" style={{ width: 260 }}>
                    {manage && (
                      <span className="row" style={{ justifyContent: 'flex-end', gap: 4 }}>
                        {p.status === 'open' && <Button size="sm" icon="lock" onClick={() => setStatus(p, 'locked')}>Lock</Button>}
                        {p.status === 'locked' && <Button size="sm" onClick={() => setClosing(p)}>Close</Button>}
                        {p.status !== 'open' && <Button size="sm" variant="ghost" onClick={() => setReopen(p)}>Reopen</Button>}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody></table>
          </Card>
        ))}
      </Loading>
      {manage && <div><Button icon="plus" onClick={addYear}>Add next year</Button></div>}
      {reopen && <ReasonModal title={`Reopen ${fmtDate(reopen.startDate)} – ${fmtDate(reopen.endDate)}`} askReason confirmLabel="Reopen period"
        message="Reopening lets entries be posted into a period that may already have been reported to the FTA. Only do this when you must, and say why."
        onConfirm={async (reason) => { await api.post(`/api/periods/${reopen.id}/status`, { status: 'open', reason }); toast.ok('Period reopened'); q.reload(); }} onClose={() => setReopen(null)} />}
      {closing && <ReasonModal title="Close period" confirmLabel="Close period" message="Closing marks the period as final. It can still be reopened by an administrator if something turns up."
        onConfirm={async () => { await api.post(`/api/periods/${closing.id}/status`, { status: 'closed' }); toast.ok('Period closed'); q.reload(); }} onClose={() => setClosing(null)} />}
    </div>
  );
}

/* ---------------------------------------------------------------- account roles */
const ROLE_INFO: Record<string, [string, string]> = {
  receivable: ['Customers owe us', 'The control account that every sales invoice debits. Customer balances and aging must add up to it.'],
  payable: ['We owe suppliers', 'The control account that every supplier bill credits.'],
  vatOutput: ['VAT charged on sales', 'Output VAT you collect from customers and owe to the FTA.'],
  vatInput: ['VAT paid on purchases', 'Input VAT you can reclaim from the FTA.'],
  vatReverseOutput: ['Reverse-charge VAT owed', 'VAT you account for yourself on services bought from overseas.'],
  vatReverseInput: ['Reverse-charge VAT reclaimed', 'The matching reclaim for the above.'],
  customerAdvances: ['Customer advances', 'Money received before the work is invoiced.'],
  disbursementClearing: ['Paid on a client\'s behalf', 'Costs you pay for a client and later re-bill without VAT.'],
  salariesExpense: ['Salary cost', 'Debited by each payroll run (tagged to the project).'],
  salariesPayable: ['Salaries payable', 'Net pay owed to staff until it is paid.'],
  eosbExpense: ['End-of-service cost', 'Monthly gratuity provision expense.'],
  eosbProvision: ['End-of-service provision', 'The growing liability for staff gratuity.'],
  employeeAdvances: ['Staff advances', 'Credited when a deduction recovers an advance in payroll.'],
  vehicleDepExpense: ['Vehicle depreciation cost', 'Debited when depreciation is posted.'],
  vehicleAccDep: ['Accumulated vehicle depreciation', 'The offset against the vehicles asset account.'],
  retainedEarnings: ['Retained earnings', 'Where past years\' profit sits.'],
  veh_fuel: ['Vehicle fuel', 'Used when you add a fuel cost to a vehicle.'], veh_salik: ['Salik and tolls', 'Used for Salik costs.'], veh_fines: ['Traffic fines', 'Used for fines (no VAT).'],
  veh_maintenance: ['Vehicle maintenance', 'Repairs and servicing.'], veh_insurance: ['Vehicle insurance', 'Insurance costs.'], veh_registration: ['Vehicle registration', 'Mulkiya renewals.'], veh_other: ['Other vehicle costs', 'Anything else.'],
};

function RolesTab() {
  const toast = useToast();
  const { accounts } = useLookups();
  const q = useQuery<any[]>('/api/account-roles');
  const [err, setErr] = useState<string | null>(null);
  const opts = accounts.filter((a) => a.isPostable).map((a) => ({ id: a.id, label: `${a.code} · ${a.name}` }));
  const change = async (role: string, accountId: string | null) => {
    if (!accountId) return;
    setErr(null);
    try { await api.put(`/api/account-roles/${role}`, { accountId }); toast.ok('Account changed'); q.reload(); } catch (e: any) { setErr(e.message); }
  };
  return (
    <div className="col gap-16">
      <Notice tone="warn">These choose which account the system uses for each automatic posting. Changing one only affects entries posted from now on; past entries keep the account they were posted to. Change them only if you have restructured your chart of accounts.</Notice>
      <ErrorNote error={err} />
      <Card flush>
        <Loading q={q}>
          <table className="t"><thead><tr><th style={{ width: 280 }}>Used for</th><th>Explanation</th><th style={{ width: 300 }}>Account</th></tr></thead>
            <tbody>
              {(q.data ?? []).map((r) => (
                <tr key={r.role}>
                  <td><strong style={{ color: 'var(--ink)' }}>{ROLE_INFO[r.role]?.[0] ?? r.role}</strong><div className="small faint mono">{r.role}</div></td>
                  <td className="muted">{ROLE_INFO[r.role]?.[1]}</td>
                  <td><Combobox value={r.accountId} options={opts} onChange={(v) => change(r.role, v)} /></td>
                </tr>
              ))}
            </tbody></table>
        </Loading>
      </Card>
    </div>
  );
}

/* ---------------------------------------------------------------- my account */
function AccountTab() {
  const { me, logout } = useSession();
  const toast = useToast();
  const [f, setF] = useState({ currentPassword: '', newPassword: '', again: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const name = (me?.user.email ?? '').split('@')[0].toLowerCase();
  const ok = [
    { ok: f.newPassword.length >= 12, text: 'At least 12 characters' },
    { ok: new Set(f.newPassword).size >= 5, text: 'At least 5 different characters' },
    { ok: !(name.length >= 4 && f.newPassword.toLowerCase().includes(name)), text: 'Does not contain your email name' },
    { ok: f.newPassword.length > 0 && f.newPassword === f.again, text: 'Both new passwords match' },
  ];
  const save = async () => {
    setBusy(true); setErr(null);
    try { await api.post('/api/auth/password', { currentPassword: f.currentPassword, newPassword: f.newPassword }); toast.ok('Password changed. Your other sessions were signed out.'); setF({ currentPassword: '', newPassword: '', again: '' }); }
    catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <div className="grid c2">
      <Card>
        <h3>Change password</h3>
        <form className="col gap-16" onSubmit={(e) => { e.preventDefault(); if (f.currentPassword && ok.every((h) => h.ok) && !busy) void save(); }}>
          <input type="text" name="username" autoComplete="username" value={me?.user.email ?? ''} readOnly hidden />
          <Field label="Current password"><Input type="password" autoComplete="current-password" value={f.currentPassword} onChange={(e) => setF({ ...f, currentPassword: e.target.value })} /></Field>
          <Field label="New password"><Input type="password" autoComplete="new-password" value={f.newPassword} onChange={(e) => setF({ ...f, newPassword: e.target.value })} /></Field>
          <Field label="New password again"><Input type="password" autoComplete="new-password" value={f.again} onChange={(e) => setF({ ...f, again: e.target.value })} /></Field>
          {f.newPassword && <div className="small col gap-4">{ok.map((h) => <div key={h.text} className={`row ${h.ok ? 'pos' : 'muted'}`} style={{ gap: 6 }}>{h.ok ? '+' : '–'} {h.text}</div>)}</div>}
          <ErrorNote error={err} />
          <div><Button variant="primary" loading={busy} disabled={!f.currentPassword || !ok.every((h) => h.ok)} onClick={save}>Change password</Button></div>
        </form>
      </Card>
      <Card>
        <h3>Signed in as</h3>
        <dl className="kv">
          <dt>Name</dt><dd>{me?.user.displayName ?? '—'}</dd>
          <dt>Email</dt><dd>{me?.user.email}</dd>
          <dt>Role here</dt><dd><Badge tone="accent">{me?.role}</Badge></dd>
        </dl>
        <hr className="line" />
        <div className="small muted mb-16">Sessions end after 8 hours without activity or 24 hours in total. Changing your password signs you out everywhere else.</div>
        <Button icon="logout" onClick={() => void logout()}>Sign out</Button>
      </Card>
      <TwoFactorCard />
      <RequireTwoFactor />
    </div>
  );
}

/* ---------------------------------------------------------------- page */
export function Settings() {
  const { can } = useSession();
  const [sp, setSp] = useSearchParams();
  const all = [
    { id: 'company', label: 'Company', ok: can('company.edit') },
    { id: 'numbering', label: 'Numbering', ok: can('masters.read') },
    { id: 'periods', label: 'Periods', ok: can('masters.read') },
    { id: 'members', label: 'Users', ok: can('users.manage') },
    { id: 'roles', label: 'Account roles', ok: can('company.edit') },
    { id: 'import', label: 'Import', ok: can('import.run') },
    { id: 'audit', label: 'Audit log', ok: can('audit.read') },
    { id: 'account', label: 'My account', ok: true },
  ].filter((t) => t.ok);
  const wanted = sp.get('tab');
  const tab = (all.find((t) => t.id === wanted) ?? all[0]).id;

  return (
    <div className="page">
      <PageHeader title="Settings" sub="Company details, who can do what, and how your books are protected." />
      <Tabs tabs={all.map(({ id, label }) => ({ id, label }))} value={tab} onChange={(id) => setSp({ tab: id })} />
      {tab === 'company' && <CompanyTab />}
      {tab === 'numbering' && <Numbering />}
      {tab === 'periods' && <PeriodsTab />}
      {tab === 'members' && <Members />}
      {tab === 'roles' && <RolesTab />}
      {tab === 'import' && <Imports />}
      {tab === 'audit' && <Audit />}
      {tab === 'account' && <AccountTab />}
    </div>
  );
}
