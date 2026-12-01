import { useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, qs, useQuery } from '../../lib/api';
import { aed, fmtDate, monthStart, todayStr } from '../../lib/fmt';
import { useLookups } from '../../lib/lookups';
import { useSession } from '../../lib/session';
import { Badge, Button, Card, Combobox, DateInput, Empty, ErrorNote, Field, Icon, Input, LinkButton, Loading, MoneyInput, Notice, PageHeader, ReasonModal, Select, Spinner, Table, useToast } from '../../ui/kit';
import { newKey, useDebounced } from '../purchases/util';

const TYPE_LABEL: Record<string, string> = {
  JV: 'Journal', OB: 'Opening', INV: 'Sales invoice', CN: 'Credit note', PINV: 'Supplier bill', DN: 'Debit note', RV: 'Receipt', PV: 'Payment', EXP: 'Expense', PAY: 'Payroll', EOSB: 'End of service', DEP: 'Depreciation', PCT: 'Petty cash top-up', PCC: 'Petty cash count',
};
const TYPE_TONE: Record<string, 'neutral' | 'blue' | 'green' | 'yellow' | 'accent'> = { JV: 'accent', OB: 'neutral', INV: 'green', CN: 'yellow', PINV: 'blue', DN: 'yellow', RV: 'green', PV: 'blue', EXP: 'blue', PAY: 'neutral', EOSB: 'neutral', DEP: 'neutral', PCT: 'blue', PCC: 'yellow' };

export function JournalList() {
  const nav = useNavigate();
  const { can } = useSession();
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState('');
  const [type, setType] = useState('');
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const data = useQuery<any[]>(`/api/journals${qs({ from, to, type, q: dq })}`);
  const rows = data.data ?? [];
  return (
    <div className="page">
      <PageHeader title="Journals" sub="Every posting in the books, newest first. Entries are never edited — a mistake is corrected by a reversing entry."
        actions={can('journal.post') && <LinkButton to="/journals/new" variant="primary" icon="plus">New journal</LinkButton>} />
      <Card flush>
        <div className="filter-bar">
          <Input className="search" placeholder="Search voucher, narration, reference…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search" />
          <Select value={type} onChange={(e) => setType(e.target.value)} aria-label="Type">
            <option value="">All types</option>{Object.entries(TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
          <DateInput value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From" /><span className="muted">to</span><DateInput value={to} onChange={(e) => setTo(e.target.value)} aria-label="To" />
          <Button variant="ghost" size="sm" onClick={() => { setFrom(''); setTo(''); setType(''); setQ(''); }}>Show all</Button>
        </div>
        {data.loading && !data.data ? <Spinner /> : data.error ? <div style={{ padding: 16 }}><ErrorNote error={data.error} /></div> : (
          <Table rows={rows} rowKey={(r) => r.id} onRowClick={(r) => nav(`/journals/${r.id}`)}
            empty={<Empty title="No entries">Nothing was posted in this period.</Empty>}
            cols={[
              { key: 'v', header: 'Voucher', render: (r) => <span className="mono">{r.voucherNo}</span> },
              { key: 'd', header: 'Date', render: (r) => fmtDate(r.entryDate) },
              { key: 't', header: 'Type', render: (r) => <Badge tone={TYPE_TONE[r.type] ?? 'neutral'}>{TYPE_LABEL[r.type] ?? r.type}</Badge> },
              { key: 'n', header: 'Narration', render: (r) => <span>{r.narration}{r.reference && <span className="muted"> · {r.reference}</span>}</span> },
              { key: 's', header: 'Source', render: (r) => (r.sourceType ? <span className="muted">Document</span> : <span>Manual</span>) },
              { key: 'a', header: 'Amount', align: 'r', render: (r) => aed(r.total) },
              { key: 'x', header: '', render: (r) => (r.reversed ? <Badge tone="red">Reversed</Badge> : r.reversesId ? <Badge tone="yellow">Reversal</Badge> : null) },
            ]} />
        )}
      </Card>
    </div>
  );
}

interface JLine { accountId: string | null; debit: number | null; credit: number | null; projectId: string | null; narration: string }
const blank = (): JLine => ({ accountId: null, debit: null, credit: null, projectId: null, narration: '' });

export function JournalNew() {
  const nav = useNavigate();
  const toast = useToast();
  const { accounts, projects } = useLookups();
  const roles = useQuery<{ role: string; accountId: string }[]>('/api/account-roles');
  const key = useRef(newKey());
  const [date, setDate] = useState(todayStr());
  const [narration, setNarration] = useState('');
  const [reference, setReference] = useState('');
  const [lines, setLines] = useState<JLine[]>([blank(), blank()]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Receivable, payable and VAT accounts are fed by invoices, bills and receipts — they cannot be posted by hand.
  const controlIds = useMemo(() => new Set((roles.data ?? []).filter((r) => ['receivable', 'payable', 'vatOutput', 'vatInput', 'vatReverseOutput', 'vatReverseInput'].includes(r.role)).map((r) => r.accountId)), [roles.data]);
  const opts = useMemo(() => accounts.filter((a) => a.isPostable && !controlIds.has(a.id)).map((a) => ({ id: a.id, label: `${a.code} · ${a.name}`, sub: a.type })), [accounts, controlIds]);
  const dr = lines.reduce((t, l) => t + (l.debit ?? 0), 0);
  const cr = lines.reduce((t, l) => t + (l.credit ?? 0), 0);
  const diff = dr - cr;
  const used = lines.filter((l) => l.accountId && ((l.debit ?? 0) > 0 || (l.credit ?? 0) > 0));
  const bothSides = lines.some((l) => (l.debit ?? 0) > 0 && (l.credit ?? 0) > 0);
  const ready = used.length >= 2 && diff === 0 && dr > 0 && narration.trim().length >= 3 && !bothSides && used.length === lines.filter((l) => (l.debit ?? 0) > 0 || (l.credit ?? 0) > 0).length;

  const set = (i: number, p: Partial<JLine>) => setLines((ls) => ls.map((l, k) => {
    if (k !== i) return l;
    const n = { ...l, ...p };
    // typing in one side clears the other: a line is either a debit or a credit
    if ('debit' in p && (p.debit ?? 0) > 0) n.credit = null;
    if ('credit' in p && (p.credit ?? 0) > 0) n.debit = null;
    return n;
  }));
  // quick helper: put the remaining difference on a line
  const balanceTo = (i: number) => { if (diff === 0) return; if (diff > 0) set(i, { credit: (lines[i].credit ?? 0) + diff, debit: null }); else set(i, { debit: (lines[i].debit ?? 0) - diff, credit: null }); };

  const post = async () => {
    setBusy(true); setError(null);
    try {
      const r = await api.post('/api/journals', {
        date, narration: narration.trim(), reference: reference.trim() || null, idempotencyKey: key.current,
        lines: used.map((l) => ({ accountId: l.accountId, debit: l.debit ?? 0, credit: l.credit ?? 0, projectId: l.projectId, narration: l.narration.trim() || null })),
      });
      toast.ok(`Posted ${r.voucherNo}`);
      nav(`/journals/${r.id}`, { replace: true });
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };

  return (
    <div className="page">
      <PageHeader crumbs={[{ to: '/journals', label: 'Journals' }, { label: 'New' }]} title="New journal" sub="For adjustments that no invoice, bill or receipt covers — owner capital, accruals, corrections." />
      <Card>
        <div className="form-grid">
          <Field label="Date" className="s3"><DateInput value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label="Narration" className="s6" hint="Say why — this is what an auditor reads."><Input value={narration} onChange={(e) => setNarration(e.target.value)} placeholder="Capital introduced by shareholders" /></Field>
          <Field label="Reference" className="s3"><Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Optional" /></Field>
        </div>
      </Card>
      <Card flush className="mt-24">
        <div className="table-wrap">
          <table className="t jl">
            <thead><tr><th style={{ width: 30 }}>#</th><th>Account</th><th className="r" style={{ width: 150 }}>Debit</th><th className="r" style={{ width: 150 }}>Credit</th><th style={{ width: 130 }}>Project</th><th>Line note</th><th style={{ width: 70 }} /></tr></thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={i}>
                  <td className="faint">{i + 1}</td>
                  <td><Combobox value={l.accountId} onChange={(v) => set(i, { accountId: v })} options={opts} placeholder="Choose account" /></td>
                  <td><MoneyInput value={l.debit} onChange={(v) => set(i, { debit: v })} placeholder="0.00" aria-label={`Debit line ${i + 1}`} /></td>
                  <td><MoneyInput value={l.credit} onChange={(v) => set(i, { credit: v })} placeholder="0.00" aria-label={`Credit line ${i + 1}`} /></td>
                  <td><Combobox value={l.projectId} onChange={(v) => set(i, { projectId: v })} allowClear placeholder="None" options={projects.filter((p) => p.status === 'active').map((p) => ({ id: p.id, label: p.code, sub: p.name }))} /></td>
                  <td><Input value={l.narration} onChange={(e) => set(i, { narration: e.target.value })} aria-label={`Note line ${i + 1}`} /></td>
                  <td className="r">
                    {diff !== 0 && l.accountId && <Button size="sm" variant="ghost" onClick={() => balanceTo(i)} title="Put the difference on this line">Balance</Button>}
                    <Button size="sm" variant="ghost" icon="x" aria-label={`Remove line ${i + 1}`} disabled={lines.length <= 2} onClick={() => setLines((ls) => ls.filter((_, k) => k !== i))} />
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="total"><td /><td><strong>Totals</strong></td><td className="r"><strong>{aed(dr)}</strong></td><td className="r"><strong>{aed(cr)}</strong></td><td colSpan={3} /></tr>
            </tfoot>
          </table>
        </div>
        <div className="toolbar" style={{ borderTop: '1px solid var(--line)', borderBottom: 0 }}>
          <Button variant="ghost" size="sm" icon="plus" onClick={() => setLines((ls) => [...ls, blank()])}>Add line</Button>
          <span className="grow" />
          <span className={`balance-chip ${diff === 0 && dr > 0 ? 'ok' : 'off'}`}>
            <Icon name={diff === 0 && dr > 0 ? 'check' : 'alert'} size={16} />{diff === 0 ? (dr > 0 ? 'Balanced' : 'Enter amounts') : `Out of balance by ${aed(Math.abs(diff))}`}
          </span>
        </div>
      </Card>
      <div className="grid c2 mt-24">
        <Notice>Receivable, payable and VAT accounts are not listed: they are posted by invoices, bills, receipts and payments, so the customer and supplier ledgers always agree with the totals.</Notice>
        <div className="col"><ErrorNote error={error} />{bothSides && <Notice tone="warn">A line can be a debit or a credit, not both.</Notice>}</div>
      </div>
      <div className="sticky-actions"><Button variant="ghost" onClick={() => nav('/journals')}>Cancel</Button><Button variant="primary" loading={busy} disabled={!ready} onClick={post}>Post journal</Button></div>
    </div>
  );
}

const SOURCE: Record<string, (id: string) => string> = {
  sales_doc: (id) => `/sales/${id}`, sales_doc_void: (id) => `/sales/${id}`, purchase_doc: (id) => `/purchases/${id}`, purchase_doc_void: (id) => `/purchases/${id}`,
  payroll_run: (id) => `/payroll/${id}`, payroll_pay: (id) => `/payroll/${id}`, payroll_void: (id) => `/payroll/${id}`,
};
const SOURCE_LABEL: Record<string, string> = {
  sales_doc: 'Sales document', sales_doc_void: 'Void of a sales document', purchase_doc: 'Purchase document', purchase_doc_void: 'Void of a purchase document',
  settlement: 'Receipt or payment', settlement_void: 'Void of a receipt or payment', payroll_run: 'Payroll run', payroll_pay: 'Payroll payment', payroll_void: 'Void of a payroll run',
};

export function JournalView() {
  const { id } = useParams();
  const toast = useToast();
  const { can } = useSession();
  const q = useQuery<any>(`/api/journals/${id}`);
  const [rev, setRev] = useState(false);
  const e = q.data;
  if (q.loading && !e) return <div className="page"><Loading q={q}>{null}</Loading></div>;
  if (q.error || !e) return <div className="page"><PageHeader title="Journal entry" /><ErrorNote error={q.error ?? 'Not found'} /></div>;
  const dr = e.lines.reduce((t: number, l: any) => t + l.debit, 0);
  const cr = e.lines.reduce((t: number, l: any) => t + l.credit, 0);
  const link = e.sourceType && e.sourceId && SOURCE[e.sourceType] ? SOURCE[e.sourceType](e.sourceId) : null;
  const canReverse = can('journal.post') && !e.sourceType && !e.reversesId && !e.reversedBy;
  return (
    <div className="page">
      <PageHeader crumbs={[{ to: '/journals', label: 'Journals' }, { label: e.voucherNo }]}
        title={<span className="mono" style={{ fontFamily: 'var(--serif)' }}>{e.voucherNo}</span>}
        sub={<>{TYPE_LABEL[e.type] ?? e.type} · {fmtDate(e.entryDate)} · {e.narration}</>}
        actions={canReverse && <Button variant="danger" icon="undo" onClick={() => setRev(true)}>Reverse</Button>} />
      {e.reversedBy && <div className="mb-16"><Notice tone="warn">This entry was reversed by <Link className="link" to={`/journals/${e.reversedBy.id}`}>{e.reversedBy.voucherNo}</Link>. Both entries stay in the books and cancel each other out.</Notice></div>}
      {e.reversesId && <div className="mb-16"><Notice>This is a reversal of <Link className="link" to={`/journals/${e.reversesId}`}>another entry</Link>.</Notice></div>}
      <Card flush>
        <Table dense rows={e.lines} rowKey={(l: any) => l.id} cols={[
          { key: 'a', header: 'Account', render: (l: any) => <span><span className="mono">{l.accountCode}</span> {l.accountName}</span> },
          { key: 'p', header: 'Party', render: (l: any) => l.partyName ?? '' },
          { key: 'pr', header: 'Project', render: (l: any) => l.projectCode ?? '' },
          { key: 'v', header: 'Vehicle', render: (l: any) => l.vehiclePlate ?? '' },
          { key: 't', header: 'Tax', render: (l: any) => (l.taxCode ? <Badge>{l.taxCode}</Badge> : '') },
          { key: 'n', header: 'Note', render: (l: any) => <span className="small muted">{l.narration ?? ''}</span> },
          { key: 'd', header: 'Debit', align: 'r', render: (l: any) => aed(l.debit, { blank: true }) },
          { key: 'c', header: 'Credit', align: 'r', render: (l: any) => aed(l.credit, { blank: true }) },
        ]} footer={<tr className="total"><td colSpan={6}>Total</td><td className="r">{aed(dr)}</td><td className="r">{aed(cr)}</td></tr>} />
      </Card>
      <div className="grid c2 mt-24">
        <Card>
          <h3>Where it came from</h3>
          <dl className="kv" style={{ margin: 0 }}>
            <dt>Source</dt><dd>{e.sourceType ? (SOURCE_LABEL[e.sourceType] ?? e.sourceType) : 'Manual journal'}</dd>
            {link && <><dt>Document</dt><dd><Link className="link" to={link}>Open the document <Icon name="arrow" size={12} /></Link></dd></>}
            {e.reference && <><dt>Reference</dt><dd>{e.reference}</dd></>}
            <dt>Posted</dt><dd>{fmtDate(e.postedAt)}</dd>
          </dl>
        </Card>
        <Card>
          <h3>Check</h3>
          <div className="row"><Icon name={dr === cr ? 'check' : 'alert'} /> <span>{dr === cr ? 'Debits equal credits.' : 'Out of balance — contact support.'}</span></div>
          {!e.sourceType && !canReverse && <p className="muted small mb-8">{e.reversedBy ? 'Already reversed.' : e.reversesId ? 'Reversals cannot themselves be reversed — post a new entry instead.' : ''}</p>}
          {e.sourceType && <p className="muted small" style={{ marginBottom: 0 }}>Entries from a document cannot be reversed here — void the document instead and the books are corrected for you.</p>}
        </Card>
      </div>
      {rev && <ReasonModal danger askReason title={`Reverse ${e.voucherNo}`} confirmLabel="Post reversal" message={<>A new entry with the debits and credits swapped will be posted today, cancelling this one. The original stays visible for the audit trail.</>} onClose={() => setRev(false)}
        onConfirm={async (reason) => { const r = await api.post(`/api/journals/${id}/reverse`, { reason }); toast.ok(`Posted ${r.voucherNo}`); q.reload(); }} />}
    </div>
  );
}
