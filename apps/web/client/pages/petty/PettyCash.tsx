import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, useQuery } from '../../lib/api';
import { fmtDate } from '../../lib/fmt';
import { useLookups } from '../../lib/lookups';
import { useSession } from '../../lib/session';
import { Badge, Button, Check, Empty, ErrorNote, Field, Input, Loading, Modal, Money, MoneyInput, Notice, PageHeader, Select, Stat, Table, useToast } from '../../ui/kit';

/** Create a fund (no `fund`) or change one (with `fund`). Closing a fund is only offered when editing. */
export function FundModal({ fund, onClose, onDone }: { fund?: any; onClose: () => void; onDone: (id?: string) => void }) {
  const toast = useToast();
  const { accounts, reload } = useLookups();
  const cash = useMemo(() => accounts.filter((a) => a.isBank), [accounts]);
  const [accountId, setAccountId] = useState('');
  const [name, setName] = useState(fund?.name ?? 'Office petty cash');
  const [custodian, setCustodian] = useState(fund?.custodian ?? '');
  const [float, setFloat] = useState<number | null>(fund?.floatAmount ?? null);
  const [limit, setLimit] = useState<number | null>(fund?.perSpendLimit ?? null);
  const [receipt, setReceipt] = useState<boolean>(fund?.requireReceipt ?? true);
  const [active, setActive] = useState<boolean>(fund?.isActive ?? true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!fund && !accountId && cash.length) setAccountId((cash.find((a) => a.code === '1030') ?? cash[0]).id);
  }, [cash, accountId, fund]);

  const save = async () => {
    setBusy(true); setErr(null);
    try {
      const body = { name: name.trim(), custodian: custodian.trim(), floatAmount: float ?? 0, perSpendLimit: limit || null, requireReceipt: receipt };
      if (fund) { await api.put(`/api/petty-cash/funds/${fund.id}`, { ...body, isActive: active }); toast.ok('Fund updated'); onDone(); }
      else { const r = await api.post('/api/petty-cash/funds', { ...body, accountId }); toast.ok('Petty cash fund created'); reload('accounts'); onDone(r.id); }
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  return (
    <Modal title={fund ? 'Edit petty cash fund' : 'Set up petty cash'} onClose={onClose} footer={<>
      <Button variant="ghost" onClick={onClose}>Cancel</Button>
      <Button variant="primary" loading={busy} disabled={!name.trim() || (!fund && !accountId)} onClick={save}>{fund ? 'Save' : 'Create fund'}</Button>
    </>}>
      <div className="col">
        <div className="muted">A fund is a cash box with a fixed float. You spend from it, keep the receipts, and top it back up to the float. Each company has its own.</div>
        {!fund && (
          <Field label="Cash account" hint="The account that holds the box's cash on the books">
            <Select value={accountId} onChange={(e) => setAccountId(e.target.value)}>{cash.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}</Select>
          </Field>
        )}
        <Field label="Fund name"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Custodian" hint="The person who keeps the box"><Input value={custodian} onChange={(e) => setCustodian(e.target.value)} placeholder="e.g. Sara (Office)" /></Field>
        <div className="form-grid">
          <Field label="Float (AED)" className="s6" hint="The box is always topped up to this amount"><MoneyInput value={float} onChange={setFloat} /></Field>
          <Field label="Limit per spend (AED)" className="s6" hint="Leave empty for no limit"><MoneyInput value={limit} onChange={setLimit} /></Field>
        </div>
        <Check checked={receipt} onChange={setReceipt} label="A receipt must be attached before a spend can be posted" />
        {fund && <Check checked={active} onChange={setActive} label="Fund is open (untick to close it once the box is empty)" />}
        <ErrorNote error={err} />
      </div>
    </Modal>
  );
}

export function PettyCash() {
  const { can } = useSession();
  const nav = useNavigate();
  const q = useQuery<any[]>('/api/petty-cash/funds');
  const [adding, setAdding] = useState(false);
  const funds = q.data ?? [];
  const active = funds.filter((f) => f.isActive);
  const notCounted = active.filter((f) => f.needsCount).length;
  const canSetUp = can('accounts.write');

  return (
    <div className="page">
      <PageHeader
        title="Petty cash"
        sub="Small cash kept in boxes: one per person who handles cash. Spend from your own box, keep every receipt, count it now and then, and the books always match the cash."
        actions={canSetUp && funds.length > 0 ? <Button variant="primary" icon="plus" onClick={() => setAdding(true)}>New fund</Button> : undefined}
      />
      <Loading q={q}>
        {funds.length > 0 && (
          <div className="grid c3 mb-24">
            <Stat label="Cash held by people" value={<Money v={active.reduce((t, f) => t + f.balance, 0)} />} hint={`${active.length} open ${active.length === 1 ? 'box' : 'boxes'}`} />
            <Stat label="Spent this month" value={<Money v={active.reduce((t, f) => t + (f.spentThisMonth ?? 0), 0)} />} hint="Real spending from the boxes, not cash handed over" />
            <Stat label="Not counted for 30+ days" value={notCounted} tone={notCounted > 0 ? 'neg' : undefined} hint={notCounted > 0 ? 'Count these boxes now' : 'Every box with cash has been counted lately'} />
          </div>
        )}
        {funds.length > 0 && (
          <div className="mb-24">
            <Notice>
              <strong>Several people handle cash?</strong> Each person who handles cash gets their own box: add a cash account under Chart of accounts (tick bank/cash), then New fund. The owner&apos;s cash goes into the admin&apos;s box (Receive cash, &ldquo;The owner gave it&rdquo;), and the admin hands it to each person with Hand over cash. Cash handed over is not an expense; spending is recorded from the person&apos;s own box with the receipt.
            </Notice>
          </div>
        )}
        <div className="card flush">
          <Table
            rows={funds} rowKey={(f: any) => f.id} onRowClick={(f: any) => nav(`/petty-cash/${f.id}`)}
            empty={<Empty title="No petty cash fund yet" action={canSetUp ? <Button variant="primary" icon="plus" onClick={() => setAdding(true)}>Set up petty cash</Button> : undefined}>
              {canSetUp ? 'Set up a fund to start recording small cash spends.' : 'An administrator or accountant needs to set up the fund.'}
            </Empty>}
            cols={[
              { key: 'n', header: 'Fund', render: (f: any) => <div><strong>{f.name}</strong><div className="faint small">{f.accountCode} · {f.accountName}</div></div> },
              { key: 'c', header: 'Custodian', render: (f: any) => f.custodian || <span className="faint">Not set</span> },
              { key: 'fl', header: 'Float', align: 'r', render: (f: any) => <Money v={f.floatAmount} /> },
              { key: 'b', header: 'In the box now', align: 'r', render: (f: any) => <strong><Money v={f.balance} tone /></strong> },
              { key: 't', header: 'To top up', align: 'r', render: (f: any) => (f.topupNeeded > 0 ? <Money v={f.topupNeeded} /> : <span className="faint">At float</span>) },
              { key: 'rc', header: 'Received this month', align: 'r', render: (f: any) => <Money v={f.receivedThisMonth} blank /> },
              { key: 'sp', header: 'Spent this month', align: 'r', render: (f: any) => <Money v={f.spentThisMonth} blank /> },
              {
                key: 'lc', header: 'Last counted',
                render: (f: any) => (
                  <div>
                    {f.lastCount
                      ? <span className={f.lastCount.difference === 0 ? 'muted' : 'neg'}>{fmtDate(f.lastCount.countDate)} · {f.lastCount.difference === 0 ? 'agreed' : <Money v={f.lastCount.difference} parens />}</span>
                      : <span className="faint">Never</span>}
                    {f.daysSinceCount !== null && f.daysSinceCount !== undefined && <div className="faint small">{f.daysSinceCount === 0 ? 'Today' : `${f.daysSinceCount} ${f.daysSinceCount === 1 ? 'day' : 'days'} ago`}</div>}
                    {f.needsCount && <div><Badge tone="yellow">Count due</Badge></div>}
                  </div>
                ),
              },
              { key: 's', header: 'Status', render: (f: any) => (!f.isActive ? <Badge>Closed</Badge> : f.status === 'low' ? <Badge tone="yellow">Running low</Badge> : <Badge tone="green">OK</Badge>) },
            ]}
          />
        </div>
      </Loading>
      {adding && <FundModal onClose={() => setAdding(false)} onDone={(id) => { setAdding(false); if (id) nav(`/petty-cash/${id}`); else q.reload(); }} />}
    </div>
  );
}
