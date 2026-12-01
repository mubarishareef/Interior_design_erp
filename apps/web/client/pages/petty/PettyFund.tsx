import { useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, qs, useQuery } from '../../lib/api';
import { aed, fmtDate, todayStr, yearStart } from '../../lib/fmt';
import { useLookups } from '../../lib/lookups';
import { useSession } from '../../lib/session';
import { Badge, Button, Card, DateInput, Empty, ErrorNote, Field, Input, Icon, LinkButton, Loading, Modal, Money, MoneyInput, Notice, PageHeader, Segmented, Select, Stat, Table, TextArea, useToast } from '../../ui/kit';
import { newKey } from '../purchases/util';
import { FundModal } from './PettyCash';

/** Cash coming into the box: from a bank or cash account, or given by the owner (booked as a loan to, or capital in, the company). */
function TopupModal({ fund, onClose, onDone }: { fund: any; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const { accounts } = useLookups();
  const sources = useMemo(() => accounts.filter((a) => a.isBank && a.id !== fund.accountId), [accounts, fund.accountId]);
  const ownerQ = useQuery<{ id: string; code: string; name: string; type: string }[]>('/api/petty-cash/owner-accounts');
  const owner = ownerQ.data ?? [];
  const [source, setSource] = useState<'account' | 'owner'>('account');
  const [from, setFrom] = useState(() => (sources.find((a) => a.code === '1010') ?? sources[0])?.id ?? '');
  const [ownerAcc, setOwnerAcc] = useState('');
  const [amount, setAmount] = useState<number | null>(fund.topupNeeded > 0 ? fund.topupNeeded : null);
  const [date, setDate] = useState(todayStr());
  const [ref, setRef] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const key = useRef(newKey());
  // suggest the loan account first (the usual case: the owner lends the cash and is repaid), else the first capital account
  const ownerPick = ownerAcc || (owner.find((a) => a.code === '2400') ?? owner[0])?.id || '';
  const picked = owner.find((a) => a.id === ownerPick);
  const go = async () => {
    setBusy(true); setErr(null);
    try {
      const where = source === 'owner' ? { ownerAccountId: ownerPick } : { fromAccountId: from || sources[0]?.id };
      const r = await api.post(`/api/petty-cash/funds/${fund.id}/topup`, { ...where, amount: amount ?? undefined, date, reference: ref.trim() || null, idempotencyKey: key.current });
      toast.ok(`Received ${aed(r.amount)} (${r.voucherNo})`); onDone();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const after = fund.balance + (amount ?? 0);
  return (
    <Modal title="Receive cash" onClose={onClose} footer={<>
      <Button variant="ghost" onClick={onClose}>Cancel</Button>
      <Button variant="primary" loading={busy} disabled={!amount || (source === 'account' ? !from : !ownerPick)} onClick={go}>Receive cash</Button>
    </>}>
      <div className="col">
        <Field label="Where is the cash from?">
          <Segmented value={source} onChange={setSource} options={[{ id: 'account', label: 'A bank or cash account' }, { id: 'owner', label: 'The owner gave it' }]} />
        </Field>
        <div className="muted">
          {source === 'account'
            ? <>Moves money from the bank into the box. The usual amount is what was spent, so the box is back at its float of <strong>AED {aed(fund.floatAmount)}</strong>.</>
            : <>The owner handed this cash over personally. It is booked as money the owner has put into the company, not as income, and the bank is not touched.</>}
        </div>
        <div className="form-grid">
          <Field label="Amount (AED)" className="s6" hint={fund.topupNeeded > 0 ? `Up to the float: ${aed(fund.topupNeeded)}` : fund.floatAmount > 0 ? 'The box is already at its float' : 'No float is set, so any amount is allowed'}><MoneyInput value={amount} onChange={setAmount} autoFocus /></Field>
          <Field label="Date" className="s6"><DateInput value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        </div>
        {source === 'account' ? (
          <Field label="Taken from"><Select value={from} onChange={(e) => setFrom(e.target.value)}>{sources.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}</Select></Field>
        ) : (
          <Field label="Book the owner's cash as" hint={picked ? (picked.type === 'Liability' ? 'A loan from the owner: the company owes it back.' : 'Capital the owner put in: the company does not repay it.') : 'Choose how the owner\'s money is recorded'}>
            <Select value={ownerPick} onChange={(e) => setOwnerAcc(e.target.value)}>{owner.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name} ({a.type === 'Liability' ? 'loan' : 'capital'})</option>)}</Select>
          </Field>
        )}
        <Field label="Reference" hint={source === 'account' ? 'Cheque or withdrawal number' : 'A note, e.g. who handed it over'}><Input value={ref} onChange={(e) => setRef(e.target.value)} /></Field>
        {amount ? <Notice>The box will hold <strong>AED {aed(after)}</strong> after this.</Notice> : null}
        <ErrorNote error={err} />
      </div>
    </Modal>
  );
}

/** Hand cash from this box to another box (e.g. the admin gives a person part of what the owner gave). Not an expense: cash only changes hands. */
function HandoverModal({ fund, onClose, onDone }: { fund: any; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const funds = useQuery<any[]>('/api/petty-cash/funds');
  const others = (funds.data ?? []).filter((f) => f.isActive && f.id !== fund.id);
  const [toId, setToId] = useState('');
  const to = others.find((f) => f.id === toId) ?? others[0];
  const [amount, setAmount] = useState<number | null>(null);
  const [touched, setTouched] = useState(false);
  const [date, setDate] = useState(todayStr());
  const [note, setNote] = useState('');
  const [ref, setRef] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const key = useRef(newKey());
  // until the user types an amount, suggest the smaller of what this box holds and what the receiver has room for under its float
  const room = to && to.floatAmount > 0 ? Math.max(0, to.floatAmount - to.balance) : Infinity;
  const suggested = Math.max(0, Math.min(fund.balance, room));
  const shown = touched ? amount : suggested > 0 ? suggested : null;
  const tooMuch = (shown ?? 0) > fund.balance;
  const go = async () => {
    if (!to || !shown) return;
    setBusy(true); setErr(null);
    try {
      const r = await api.post(`/api/petty-cash/funds/${fund.id}/handover`, { toFundId: to.id, amount: shown, date, note: note.trim(), reference: ref.trim() || null, idempotencyKey: key.current });
      toast.ok(`Handed over ${aed(r.amount)} to ${to.name} (${r.voucherNo})`); onDone();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <Modal title="Hand over cash" onClose={onClose} footer={<>
      <Button variant="ghost" onClick={onClose}>Cancel</Button>
      <Button variant="primary" loading={busy} disabled={!to || !shown || tooMuch} onClick={go}>Hand over</Button>
    </>}>
      <div className="col">
        <div className="muted">Gives cash from <strong>{fund.name}</strong> to another box. This is not an expense: the cash only changes hands. To take cash back, open the other box and hand it back the same way.</div>
        <Loading q={funds}>
          {others.length === 0 ? <Notice>There is no other open box to hand cash to. Add a fund for the person first (see the note on the Petty cash page).</Notice> : (
            <>
              <Field label="Hand it to">
                <Select value={to?.id ?? ''} onChange={(e) => { setToId(e.target.value); setTouched(false); }}>
                  {others.map((f) => <option key={f.id} value={f.id}>{f.name}{f.custodian ? ` (${f.custodian})` : ''} holds AED {aed(f.balance)}</option>)}
                </Select>
              </Field>
              <div className="form-grid">
                <Field label="Amount (AED)" className="s6" hint={`This box holds AED ${aed(fund.balance)}`}><MoneyInput value={shown} onChange={(v) => { setAmount(v); setTouched(true); }} autoFocus /></Field>
                <Field label="Date" className="s6"><DateInput value={date} max={todayStr()} onChange={(e) => setDate(e.target.value)} /></Field>
              </div>
              <Field label="Purpose" hint="What the cash is for, e.g. site purchases this week"><Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} /></Field>
              <Field label="Reference"><Input value={ref} onChange={(e) => setRef(e.target.value)} /></Field>
              {tooMuch
                ? <Notice tone="bad">This box holds only AED {aed(fund.balance)}, so it cannot hand over AED {aed(shown ?? 0)}.</Notice>
                : shown && to ? <Notice>After this: <strong>{fund.name}</strong> holds AED {aed(fund.balance - shown)}, <strong>{to.name}</strong> holds AED {aed(to.balance + shown)}.</Notice> : null}
            </>
          )}
        </Loading>
        <ErrorNote error={err} />
      </div>
    </Modal>
  );
}

function CountModal({ fund, onClose, onDone }: { fund: any; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [date, setDate] = useState(todayStr());
  const [counted, setCounted] = useState<number | null>(null);
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const diff = counted === null ? null : counted - fund.balance; // as at today's books; the server recomputes for the chosen date
  const go = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await api.post(`/api/petty-cash/funds/${fund.id}/counts`, { countDate: date, counted: counted ?? 0, notes: notes.trim() });
      toast.ok(r.difference === 0 ? 'Count agrees with the books' : `Count recorded, difference ${aed(r.difference)} posted (${r.voucherNo})`); onDone();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <Modal title="Count the box" onClose={onClose} footer={<>
      <Button variant="ghost" onClick={onClose}>Cancel</Button>
      <Button variant="primary" loading={busy} disabled={counted === null || (diff !== 0 && notes.trim().length < 3)} onClick={go}>Record count</Button>
    </>}>
      <div className="col">
        <div className="muted">Count only the cash in the box, not the receipts. The books say it should hold <strong>AED {aed(fund.balance)}</strong>.</div>
        <div className="form-grid">
          <Field label="Cash counted (AED)" className="s6"><MoneyInput value={counted} onChange={setCounted} autoFocus /></Field>
          <Field label="Count date" className="s6"><DateInput value={date} max={todayStr()} onChange={(e) => setDate(e.target.value)} /></Field>
        </div>
        {diff !== null && (diff === 0
          ? <Notice tone="good">The count agrees with the books. Nothing will be posted.</Notice>
          : <Notice tone="warn">{diff < 0 ? 'Short' : 'Over'} by <strong>AED {aed(Math.abs(diff))}</strong>. {diff < 0 ? 'It will be booked as a miscellaneous expense.' : 'It will be booked as other income.'}</Notice>)}
        {diff !== 0 && <Field label="Explanation" hint="Required when the count differs from the books"><TextArea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Change not returned from the courier" /></Field>}
        <ErrorNote error={err} />
      </div>
    </Modal>
  );
}

export function PettyFund() {
  const { id } = useParams();
  const { can } = useSession();
  const [from, setFrom] = useState(yearStart());
  const [to, setTo] = useState(todayStr());
  const q = useQuery<any>(`/api/petty-cash/funds/${id}${qs({ from, to })}`);
  const counts = useQuery<any[]>(`/api/petty-cash/funds/${id}/counts`);
  const [modal, setModal] = useState<'topup' | 'handover' | 'count' | 'edit' | null>(null);
  const d = q.data;
  const f = d?.fund;
  const manage = can('settle.create');
  const refresh = () => { setModal(null); q.reload(); counts.reload(); };

  return (
    <div className="page">
      <PageHeader
        crumbs={[{ to: '/petty-cash', label: 'Petty cash' }, { label: f?.name ?? '' }]}
        title={f?.name ?? 'Petty cash'}
        sub={f ? <>Custodian: {f.custodian || 'not set'} · {f.accountCode} {f.accountName}{f.perSpendLimit ? <> · limit per spend AED {aed(f.perSpendLimit)}</> : null}{f.requireReceipt ? ' · receipt required' : ''}</> : undefined}
        actions={f && f.isActive ? <>
          {can('purchases.create') && <LinkButton icon="plus" to={`/purchases/new?kind=EXPENSE&paidFrom=${f.accountId}`}>Record a spend</LinkButton>}
          {manage && <Button icon="cash" onClick={() => setModal('topup')}>Receive cash</Button>}
          {manage && <Button icon="arrow" onClick={() => setModal('handover')}>Hand over cash</Button>}
          {manage && <Button icon="check" onClick={() => setModal('count')}>Count the box</Button>}
          {can('accounts.write') && <Button variant="ghost" icon="edit" onClick={() => setModal('edit')}>Edit fund</Button>}
        </> : undefined}
      />
      <Loading q={q}>
        {d && f && (
          <>
            {!f.isActive && <Notice>This fund is closed.</Notice>}
            <div className="grid c4 mb-24">
              <Stat label="In the box now (books)" value={<Money v={f.balance} tone />} hint={f.status === 'low' && f.isActive ? 'Running low, time to top up' : undefined} tone={f.status === 'low' ? 'neg' : undefined} />
              <Stat label="Float" value={<Money v={f.floatAmount} />} hint={f.topupNeeded > 0 ? `${aed(f.topupNeeded)} needed to reach it` : 'At the float'} />
              <Stat label="Spent since last top-up" value={<Money v={f.spentSinceTopup} />} hint={f.lastTopup ? `Last top-up ${fmtDate(f.lastTopup.entryDate)}` : 'No top-up yet'} />
              <Stat label="Last count" value={f.lastCount ? (f.lastCount.difference === 0 ? 'Agreed' : <Money v={f.lastCount.difference} parens />) : 'Never'} hint={f.lastCount ? fmtDate(f.lastCount.countDate) : 'Count the cash now and then'} tone={f.lastCount && f.lastCount.difference !== 0 ? 'neg' : undefined} />
            </div>

            <div className="card flush mb-24">
              <div className="card-head">
                <h3>Cash book</h3>
                <div className="row no-print">
                  <DateInput style={{ width: 150 }} value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From date" />
                  <DateInput style={{ width: 150 }} value={to} onChange={(e) => setTo(e.target.value)} aria-label="To date" />
                </div>
              </div>
              <Table
                dense rows={d.ledger} rowKey={(r: any, i) => `${r.entryId}-${i}`}
                empty={<Empty title="No movements in this period">Cash received, handed over and spent will be listed here.</Empty>}
                footer={<tr><td colSpan={4}><strong>Closing balance</strong></td><td className="r"><Money v={d.totals.in} /></td><td className="r"><Money v={d.totals.out} /></td><td className="r"><strong><Money v={d.closing} /></strong></td></tr>}
                cols={[
                  { key: 'd', header: 'Date', render: (r: any) => fmtDate(r.date) },
                  { key: 'v', header: 'Voucher', render: (r: any) => <Link className="link mono" to={`/journals/${r.entryId}`}>{r.voucherNo}</Link> },
                  { key: 'n', header: 'Description', render: (r: any) => <span>{r.docId ? <Link className="link" to={`/expenses/${r.docId}`}>{r.payee || r.narration}</Link> : r.narration}{r.reversesId ? <> <Badge tone="red">Reversal</Badge></> : null}</span> },
                  { key: 'r', header: 'Receipt', render: (r: any) => (r.docId ? (r.receipts > 0 ? <span className="row" style={{ gap: 4 }}><Icon name="clip" size={14} />{r.receipts}</span> : <span className="faint">None</span>) : '') },
                  { key: 'i', header: 'In', align: 'r', render: (r: any) => <Money v={r.moneyIn} blank /> },
                  { key: 'o', header: 'Out', align: 'r', render: (r: any) => <Money v={r.moneyOut} blank /> },
                  { key: 'b', header: 'Balance', align: 'r', render: (r: any) => <Money v={r.balance} /> },
                ]}
              />
              {d.ledger.length > 0 && <div className="faint small" style={{ padding: '8px 16px' }}>Opening balance on {fmtDate(d.from)}: AED {aed(d.opening)}</div>}
            </div>

            <div className="card flush mb-24" id="replenish">
              <div className="card-head">
                <h3>Replenishment sheet</h3>
                <Button className="no-print" icon="print" onClick={() => window.print()}>Print</Button>
              </div>
              <div className="muted small" style={{ padding: '0 16px 8px' }}>Every spend since the last top-up. Attach this sheet and the receipts when asking for the top-up.</div>
              <Table
                dense rows={d.replenishment.items} rowKey={(r: any) => r.docId}
                empty={<Empty title="Nothing spent since the last top-up" />}
                footer={<tr><td colSpan={4}><strong>Total to replenish</strong></td><td className="r"><Money v={d.replenishment.items.reduce((t: number, x: any) => t + x.net, 0)} /></td><td className="r"><Money v={d.replenishment.items.reduce((t: number, x: any) => t + x.vat, 0)} blank /></td><td className="r"><strong><Money v={d.replenishment.total} /></strong></td><td /></tr>}
                cols={[
                  { key: 'n', header: 'Expense', render: (r: any) => <Link className="link mono" to={`/expenses/${r.docId}`}>{r.docNo}</Link> },
                  { key: 'd', header: 'Date', render: (r: any) => fmtDate(r.date) },
                  { key: 'p', header: 'Paid to', render: (r: any) => r.payee || <span className="faint">Not stated</span> },
                  { key: 'pr', header: 'Project', render: (r: any) => r.projectCode ?? '' },
                  { key: 'net', header: 'Net', align: 'r', render: (r: any) => <Money v={r.net} /> },
                  { key: 'vat', header: 'VAT', align: 'r', render: (r: any) => <Money v={r.vat} blank /> },
                  { key: 'g', header: 'Total', align: 'r', render: (r: any) => <Money v={r.gross} /> },
                  { key: 'rc', header: 'Receipts', align: 'r', render: (r: any) => (r.receipts > 0 ? r.receipts : <span className="neg">Missing</span>) },
                ]}
              />
            </div>

            <Card flush className="no-print">
              <div className="card-head"><h3>Count history</h3></div>
              <Loading q={counts}>
                <Table
                  dense rows={counts.data ?? []} rowKey={(r: any) => r.id}
                  empty={<Empty title="No counts yet">Count the cash in the box regularly and record it here.</Empty>}
                  cols={[
                    { key: 'd', header: 'Date', render: (r: any) => fmtDate(r.countDate) },
                    { key: 'b', header: 'Books said', align: 'r', render: (r: any) => <Money v={r.bookBalance} /> },
                    { key: 'c', header: 'Counted', align: 'r', render: (r: any) => <Money v={r.counted} /> },
                    { key: 'x', header: 'Difference', align: 'r', render: (r: any) => (r.difference === 0 ? <span className="faint">Agreed</span> : <span className="neg"><Money v={r.difference} parens /></span>) },
                    { key: 'v', header: 'Entry', render: (r: any) => r.voucherNo ?? '' },
                    { key: 'n', header: 'Explanation', render: (r: any) => <span className="muted">{r.notes}</span> },
                  ]}
                />
              </Loading>
            </Card>
          </>
        )}
      </Loading>

      {modal === 'topup' && f && <TopupModal fund={f} onClose={() => setModal(null)} onDone={refresh} />}
      {modal === 'handover' && f && <HandoverModal fund={f} onClose={() => setModal(null)} onDone={refresh} />}
      {modal === 'count' && f && <CountModal fund={f} onClose={() => setModal(null)} onDone={refresh} />}
      {modal === 'edit' && f && <FundModal fund={f} onClose={() => setModal(null)} onDone={refresh} />}
    </div>
  );
}
