import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { qs, useQuery } from '../../lib/api';
import { aed, fmtDate } from '../../lib/fmt';
import { suppliers, useLookups } from '../../lib/lookups';
import { useSession } from '../../lib/session';
import { Card, Check, Combobox, DateInput, Empty, ErrorNote, LinkButton, Money, PageHeader, Select, Spinner, StatusBadge, Table, Tabs, type Col } from '../../ui/kit';
import { Input } from '../../ui/kit';
import { docPath, useDebounced } from './util';

interface Row {
  id: string; kind: string; docNo: string | null; docDate: string; dueDate: string | null; status: string; supplierId: string | null; supplierName: string | null;
  payee: string | null; supplierInvoiceNo: string | null; reference: string | null; net: number; vat: number; gross: number; outstanding: number | null;
}

export function PurchaseList({ mode }: { mode: 'bills' | 'expenses' }) {
  const nav = useNavigate();
  const { can } = useSession();
  const { parties } = useLookups();
  const [tab, setTab] = useState<'BILL' | 'DEBIT_NOTE'>('BILL');
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [supplierId, setSupplierId] = useState<string | null>(null);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [open, setOpen] = useState(false);
  const dq = useDebounced(q);
  const kind = mode === 'expenses' ? 'EXPENSE' : tab;
  const data = useQuery<Row[]>(`/api/purchase-docs${qs({ kind, status, supplierId, q: dq, from, to, open: open && kind === 'BILL' ? 1 : '' })}`);
  const rows = data.data ?? [];

  const common: Col<Row>[] = [
    { key: 'no', header: 'Number', render: (r) => (r.docNo ? <span className="mono">{r.docNo}</span> : <span className="muted">Draft</span>) },
    { key: 'date', header: 'Date', render: (r) => fmtDate(r.docDate) },
  ];
  const money: Col<Row>[] = [
    { key: 'net', header: 'Net', align: 'r', render: (r) => aed(r.net) },
    { key: 'vat', header: 'VAT', align: 'r', render: (r) => aed(r.vat, { blank: true }) },
    { key: 'gross', header: 'Total', align: 'r', render: (r) => <strong>{aed(r.gross)}</strong> },
  ];
  const cols: Col<Row>[] = mode === 'expenses'
    ? [...common, { key: 'payee', header: 'Paid to', render: (r) => r.supplierName ?? r.payee ?? '—' }, { key: 'ref', header: 'Reference', render: (r) => r.reference ?? '' }, ...money, { key: 'st', header: 'Status', render: (r) => <StatusBadge status={r.status} /> }]
    : [
        ...common,
        { key: 'sup', header: 'Supplier', render: (r) => r.supplierName ?? '—' },
        { key: 'inv', header: 'Supplier invoice', render: (r) => r.supplierInvoiceNo ?? '' },
        ...money,
        { key: 'out', header: 'Outstanding', align: 'r', render: (r) => (r.outstanding === null ? '' : r.outstanding > 0 ? <strong>{aed(r.outstanding)}</strong> : <span className="muted">Paid</span>) },
        { key: 'st', header: 'Status', render: (r) => <StatusBadge status={r.status} /> },
      ];

  const total = rows.filter((r) => r.status !== 'void').reduce((t, r) => t + r.gross, 0);
  const outstanding = rows.reduce((t, r) => t + (r.outstanding ?? 0), 0);
  const title = mode === 'expenses' ? 'Expenses' : tab === 'BILL' ? 'Supplier bills' : 'Debit notes';
  const newTo = mode === 'expenses' ? '/expenses/new' : `/purchases/new?kind=${tab}`;

  return (
    <div className="page">
      <PageHeader
        title={title}
        sub={mode === 'expenses' ? 'Costs paid straight from a bank or cash account — fuel, utilities, government fees.' : 'What you owe suppliers. A bill is posted to the books when an accountant approves it.'}
        actions={can('purchases.create') && <LinkButton to={newTo} variant="primary" icon="plus">{mode === 'expenses' ? 'New expense' : tab === 'BILL' ? 'New bill' : 'New debit note'}</LinkButton>}
      />
      {mode === 'bills' && <Tabs tabs={[{ id: 'BILL', label: 'Bills' }, { id: 'DEBIT_NOTE', label: 'Debit notes' }]} value={tab} onChange={setTab} />}
      <Card flush>
        <div className="filter-bar">
          <Input className="search" placeholder="Search number, supplier, invoice…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search" />
          {mode === 'bills' && <div style={{ minWidth: 220 }}><Combobox value={supplierId} onChange={setSupplierId} allowClear placeholder="All suppliers" options={suppliers(parties).map((p) => ({ id: p.id, label: p.name }))} /></div>}
          <Select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
            <option value="">Any status</option><option value="draft">Draft</option><option value="posted">Posted</option><option value="void">Void</option>
          </Select>
          <DateInput value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From date" />
          <span className="muted">to</span>
          <DateInput value={to} onChange={(e) => setTo(e.target.value)} aria-label="To date" />
          {mode === 'bills' && tab === 'BILL' && <Check checked={open} onChange={setOpen} label="Unpaid only" />}
        </div>
        {data.loading && !data.data ? <Spinner /> : data.error ? <div style={{ padding: 16 }}><ErrorNote error={data.error} /></div> : (
          <Table
            cols={cols} rows={rows} rowKey={(r) => r.id} onRowClick={(r) => nav(docPath(r.kind, r.id))}
            empty={<Empty title="Nothing here yet" action={can('purchases.create') && <LinkButton to={newTo} icon="plus">{mode === 'expenses' ? 'Record an expense' : 'Enter a bill'}</LinkButton>}>
              {q || status || supplierId || from || to || open ? 'No documents match these filters.' : mode === 'expenses' ? 'Expenses you record will appear here.' : 'Bills and debit notes you enter will appear here.'}
            </Empty>}
          />
        )}
        {rows.length > 0 && (
          <div className="toolbar" style={{ borderTop: '1px solid var(--line)', borderBottom: 0, justifyContent: 'flex-end', gap: 32 }}>
            <span className="muted">{rows.length} document{rows.length > 1 ? 's' : ''}</span>
            {mode === 'bills' && tab === 'BILL' && <span>Outstanding <strong>AED <Money v={outstanding} /></strong></span>}
            <span>Total <strong>AED <Money v={total} /></strong></span>
          </div>
        )}
      </Card>
    </div>
  );
}
