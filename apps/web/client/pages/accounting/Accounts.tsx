import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, useQuery } from '../../lib/api';
import { aed } from '../../lib/fmt';
import { useLookups, type Account } from '../../lib/lookups';
import { useSession } from '../../lib/session';
import { Badge, Button, Card, Check, ErrorNote, Field, Input, Modal, PageHeader, Select, Spinner, useToast } from '../../ui/kit';
import { ImportModal } from '../purchases/ImportModal';

const TYPES = ['Asset', 'Liability', 'Equity', 'Revenue', 'Expense'] as const;
const TYPE_NOTE: Record<string, string> = {
  Asset: 'What the company owns or is owed', Liability: 'What the company owes', Equity: "The owners' stake", Revenue: 'Income from work and fees', Expense: 'Costs of running the business',
};

function AccountModal({ account, onClose }: { account: Account | null; onClose: () => void }) {
  const { reload } = useLookups();
  const toast = useToast();
  const [f, setF] = useState({ code: account?.code ?? '', name: account?.name ?? '', type: account?.type ?? 'Expense', isPostable: account?.isPostable ?? true, isBank: account?.isBank ?? false });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const save = async () => {
    setErr(null);
    if (!/^[0-9A-Za-z.\-]{2,12}$/.test(f.code)) return setErr('The code must be 2–12 letters or digits.');
    if (!f.name.trim()) return setErr('Enter a name.');
    setBusy(true);
    try {
      const body = { ...f, name: f.name.trim(), isBank: f.type === 'Asset' ? f.isBank : false };
      if (account) await api.put(`/api/accounts/${account.id}`, body); else await api.post('/api/accounts', body);
      await reload('accounts'); toast.ok(account ? 'Account updated' : 'Account added'); onClose();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <Modal title={account ? `Edit ${account.code}` : 'New account'} onClose={onClose} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={save}>Save</Button></>}>
      <div className="form-grid">
        <Field label="Code" className="s4"><Input autoFocus value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} /></Field>
        <Field label="Name" className="s8"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Type" className="s6" hint={TYPE_NOTE[f.type]}>
          <Select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value as Account['type'] })}>{TYPES.map((t) => <option key={t}>{t}</option>)}</Select>
        </Field>
        <div className="s6 col" style={{ justifyContent: 'center' }}>
          <Check checked={f.isPostable} onChange={(v) => setF({ ...f, isPostable: v })} label="Can be posted to" />
          {f.type === 'Asset' && <Check checked={f.isBank} onChange={(v) => setF({ ...f, isBank: v })} label="Bank or cash account" />}
        </div>
        {account && <p className="small muted" style={{ margin: 0 }}>Once an account has postings its code and type are locked — rename it or create a new one instead.</p>}
        <ErrorNote error={err} />
      </div>
    </Modal>
  );
}

export function Accounts() {
  const { can } = useSession();
  const { accounts, ready, reload } = useLookups();
  const tb = useQuery<any>(can('reports.read') ? '/api/reports/trial-balance' : null);
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState<Account | 'new' | null>(null);
  const [imp, setImp] = useState(false);
  const bal = useMemo(() => new Map<string, number>((tb.data?.rows ?? []).map((r: any) => [r.accountId, r.debit - r.credit])), [tb.data]);
  const list = accounts.filter((a) => !q || `${a.code} ${a.name}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="page">
      <PageHeader title="Chart of accounts" sub="Every place money can be recorded. Click a code to see its ledger."
        actions={<>
          {can('accounts.write') && <Button icon="upload" onClick={() => setImp(true)}>Import</Button>}
          {can('accounts.write') && <Button variant="primary" icon="plus" onClick={() => setEdit('new')}>New account</Button>}
        </>} />
      <Card flush>
        <div className="filter-bar"><Input className="search" placeholder="Search code or name…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search accounts" />{tb.data && <span className="small muted">Balances as at today · debit positive, credit in brackets</span>}</div>
        {!ready ? <Spinner /> : (
          <div className="table-wrap">
            <table className="t dense">
              <thead><tr><th style={{ width: 110 }}>Code</th><th>Name</th><th>Use</th><th className="r" style={{ width: 160 }}>Balance</th><th style={{ width: 60 }} /></tr></thead>
              <tbody>
                {TYPES.map((t) => {
                  const rows = list.filter((a) => a.type === t);
                  if (!rows.length) return null;
                  return [
                    <tr key={t} className="group"><td colSpan={5}>{t} <span className="muted" style={{ fontWeight: 400 }}> — {TYPE_NOTE[t]}</span></td></tr>,
                    ...rows.map((a) => {
                      const b = bal.get(a.id);
                      return (
                        <tr key={a.id}>
                          <td><Link className="link mono" to={`/reports/general-ledger?accountId=${a.id}`}>{a.code}</Link></td>
                          <td>{a.name}</td>
                          <td>{!a.isPostable && <Badge tone="yellow">Heading only</Badge>} {a.isBank && <Badge tone="blue">Bank / cash</Badge>}</td>
                          <td className="r">{b === undefined ? <span className="faint">—</span> : aed(b, { parens: true })}</td>
                          <td className="r">{can('accounts.write') && <Button size="sm" variant="ghost" icon="edit" aria-label={`Edit ${a.code}`} onClick={() => setEdit(a)} />}</td>
                        </tr>
                      );
                    }),
                  ];
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {edit && <AccountModal account={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
      {imp && <ImportModal title="Import chart of accounts" endpoint="/api/import/accounts" columns="code, name, type (Asset / Liability / Equity / Revenue / Expense), bank (yes for bank or cash)"
        example={[['code', 'name', 'type', 'bank'], ['1015', 'Savings Account', 'Asset', 'yes'], ['6130', 'Subscriptions', 'Expense', '']]} onClose={() => setImp(false)} onDone={() => void reload('accounts')} />}
    </div>
  );
}
