import { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { qs, useQuery } from '../../lib/api';
import { fmtDate, todayStr } from '../../lib/fmt';
import { customers, useLookups } from '../../lib/lookups';
import { useSession } from '../../lib/session';
import { Check, Combobox, DateInput, Empty, Field, Input, Loading, LinkButton, Money, PageHeader, Select, Stat, StatusBadge, Table, type Col } from '../../ui/kit';

export type SalesKind = 'TAX_INVOICE' | 'PROFORMA' | 'CREDIT_NOTE';
const META: Record<SalesKind, { title: string; one: string; sub: string; empty: string }> = {
  TAX_INVOICE: { title: 'Invoices', one: 'tax invoice', sub: 'Tax invoices are numbered when posted. Drafts have no number yet.', empty: 'No invoices match.' },
  PROFORMA: { title: 'Proformas', one: 'proforma', sub: 'A proforma asks for payment but is not a tax invoice — it never touches your accounts or VAT. Convert it when you are ready to bill.', empty: 'No proformas match.' },
  CREDIT_NOTE: { title: 'Credit notes', one: 'credit note', sub: 'Credit notes reduce an invoice and the VAT on it. They always refer to the original invoice.', empty: 'No credit notes match.' },
};

export function SalesList({ kind }: { kind: SalesKind }) {
  const { can } = useSession();
  const { parties } = useLookups();
  const nav = useNavigate();
  const [sp, setSp] = useSearchParams();
  const [q, setQ] = useState(sp.get('q') ?? '');
  const status = sp.get('status') ?? '';
  const customerId = sp.get('customer') ?? '';
  const from = sp.get('from') ?? '';
  const to = sp.get('to') ?? '';
  const openOnly = sp.get('open') === '1';
  const set = (k: string, v: string) => { const n = new URLSearchParams(sp); if (v) n.set(k, v); else n.delete(k); setSp(n, { replace: true }); };

  const res = useQuery<any[]>(`/api/sales-docs${qs({ kind, status, customerId, q: sp.get('q'), from, to, open: openOnly ? 1 : undefined })}`);
  const rows = res.data ?? [];
  const m = META[kind];
  const today = todayStr();
  const totals = useMemo(() => {
    const posted = rows.filter((r) => r.status === 'posted');
    return {
      billed: posted.reduce((t, r) => t + r.gross, 0),
      outstanding: posted.reduce((t, r) => t + (r.outstanding ?? 0), 0),
      overdue: posted.filter((r) => r.kind === 'TAX_INVOICE' && r.outstanding > 0 && r.dueDate && r.dueDate < today).reduce((t, r) => t + r.outstanding, 0),
    };
  }, [rows, today]);

  const cols: Col<any>[] = [
    { key: 'no', header: 'Number', render: (r) => (r.docNo ? <span className="mono">{r.docNo}</span> : <span className="faint">Draft</span>) },
    { key: 'date', header: 'Date', render: (r) => fmtDate(r.docDate) },
    { key: 'cust', header: 'Customer', render: (r) => r.customerName },
    { key: 'ref', header: 'Reference', render: (r) => <span className="muted">{r.reference ?? ''}</span> },
    { key: 'net', header: 'Net', align: 'r', render: (r) => <Money v={r.net} /> },
    { key: 'vat', header: 'VAT', align: 'r', render: (r) => <Money v={r.vat} blank /> },
    { key: 'gross', header: 'Total', align: 'r', render: (r) => <strong><Money v={r.gross} /></strong> },
    ...(kind === 'CREDIT_NOTE' ? [{ key: 'unused', header: 'Unused credit', align: 'r' as const, render: (r: any) => (r.outstanding === null ? '' : r.outstanding === 0 ? <span className="faint">Used</span> : <Money v={r.outstanding} />) }] : []),
    ...(kind === 'TAX_INVOICE' ? [{
      key: 'due', header: 'Outstanding', align: 'r' as const,
      render: (r: any) => (r.outstanding === null ? '' : r.outstanding === 0 ? <span className="faint">Paid</span> : <span className={r.dueDate && r.dueDate < today ? 'neg' : ''}><Money v={r.outstanding} /></span>),
    }] : []),
    { key: 'status', header: 'Status', render: (r) => <StatusBadge status={r.status} /> },
  ];

  return (
    <div className="page">
      <PageHeader
        title={m.title} sub={m.sub}
        actions={can('sales.create') && kind !== 'CREDIT_NOTE' ? <LinkButton to={`/sales/new?kind=${kind}`} variant="primary" icon="plus">New {m.one}</LinkButton> : undefined}
      />
      {kind === 'TAX_INVOICE' && (
        <div className="grid c3 mb-24">
          <Stat label="Billed (posted, in this view)" value={<Money v={totals.billed} />} />
          <Stat label="Still to collect" value={<Money v={totals.outstanding} />} to="/sales?open=1" />
          <Stat label="Overdue" value={<Money v={totals.overdue} />} tone={totals.overdue > 0 ? 'neg' : undefined} hint={totals.overdue > 0 ? 'Past the due date' : 'Nothing overdue'} />
        </div>
      )}
      <div className="card flush">
        <div className="toolbar">
          <Field className="grow"><Input placeholder="Search number, customer, reference" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && set('q', q)} onBlur={() => set('q', q)} /></Field>
          <div style={{ width: 220 }}><Combobox value={customerId || null} allowClear placeholder="All customers" options={customers(parties).map((p) => ({ id: p.id, label: p.name }))} onChange={(id) => set('customer', id ?? '')} /></div>
          <Select style={{ width: 150 }} value={status} onChange={(e) => set('status', e.target.value)} aria-label="Status">
            <option value="">Any status</option>
            <option value="draft">Draft</option>
            {kind === 'PROFORMA' ? <><option value="sent">Sent</option><option value="converted">Converted</option></> : <option value="posted">Posted</option>}
            {kind !== 'PROFORMA' && <option value="void">Void</option>}
          </Select>
          <DateInput style={{ width: 150 }} value={from} onChange={(e) => set('from', e.target.value)} aria-label="From date" />
          <DateInput style={{ width: 150 }} value={to} onChange={(e) => set('to', e.target.value)} aria-label="To date" />
          {kind === 'TAX_INVOICE' && <Check checked={openOnly} onChange={(v) => set('open', v ? '1' : '')} label="Unpaid only" />}
        </div>
        <Loading q={res}>
          <Table
            cols={cols} rows={rows} rowKey={(r) => r.id} onRowClick={(r) => nav(`/sales/${r.id}`)}
            rowClass={(r) => (r.status === 'void' ? 'sub' : undefined)}
            empty={<Empty title={m.empty} action={can('sales.create') && kind !== 'CREDIT_NOTE' ? <LinkButton to={`/sales/new?kind=${kind}`} variant="primary" icon="plus">Create the first one</LinkButton> : undefined}>Try clearing the filters.</Empty>}
          />
        </Loading>
      </div>
    </div>
  );
}
