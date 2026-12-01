import { useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, useQuery } from '../../lib/api';
import { aed, fmtDate } from '../../lib/fmt';
import { useSession } from '../../lib/session';
import { Badge, Button, Card, ErrorNote, Icon, Loading, Money, Notice, PageHeader, ReasonModal, StatusBadge, Table, useToast } from '../../ui/kit';
import { KIND_LABEL } from './util';

const fmtSize = (n: number) => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export function PurchaseView() {
  const { id } = useParams();
  const nav = useNavigate();
  const toast = useToast();
  const { can } = useSession();
  const q = useQuery<any>(`/api/purchase-docs/${id}`);
  const d = q.data;
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [modal, setModal] = useState<'void' | 'delete' | { att: string } | null>(null);

  const act = async (name: string, fn: () => Promise<unknown>, ok?: string) => {
    setBusy(name); setError(null);
    try { await fn(); if (ok) toast.ok(ok); q.reload(); } catch (e: any) { setError(e.message); } finally { setBusy(null); }
  };
  const upload = async (f: File | undefined) => {
    if (!f) return;
    if (f.size > 5 * 1024 * 1024) { setError('That file is over 5 MB. Compress or scan it at a lower resolution.'); return; }
    await act('upload', () => api.upload(`/api/attachments?entityType=purchase_doc&entityId=${id}`, f), 'Attached');
  };

  if (q.loading && !d) return <div className="page"><Loading q={q}>{null}</Loading></div>;
  if (q.error || !d) return <div className="page"><PageHeader title="Document" /><ErrorNote error={q.error ?? 'Not found'} /></div>;

  const isDraft = d.status === 'draft';
  const isPosted = d.status === 'posted';
  const list = d.kind === 'EXPENSE' ? '/expenses' : '/purchases';
  const label = KIND_LABEL[d.kind];
  const paid = (d.applied ?? []).reduce((t: number, a: any) => t + a.amount, 0);
  const rc = d.lines.filter((l: any) => l.taxCode === 'RC').reduce((t: number, l: any) => t + l.vat, 0);

  return (
    <div className="page">
      <PageHeader
        crumbs={[{ to: list, label: d.kind === 'EXPENSE' ? 'Expenses' : 'Supplier bills' }, { label: d.docNo ?? 'Draft' }]}
        title={<span>{d.docNo ?? `Draft ${label.toLowerCase()}`} <span style={{ verticalAlign: 'middle', marginLeft: 8 }}><StatusBadge status={d.status} /></span></span>}
        sub={`${label}${d.supplier ? ` from ${d.supplier.name}` : d.payee ? ` — ${d.payee}` : ''} · ${fmtDate(d.docDate)}`}
        actions={<>
          {isDraft && can('purchases.create') && <Button icon="edit" onClick={() => nav(`${list}/${id}/edit`)}>Edit</Button>}
          {isDraft && can('purchases.post') && <Button variant="primary" icon="check" loading={busy === 'post'} onClick={() => act('post', () => api.post(`/api/purchase-docs/${id}/post`), 'Posted to the books')}>Post</Button>}
          {isPosted && d.kind === 'BILL' && can('settle.create') && (d.outstanding ?? 0) > 0 && <Button variant="primary" icon="bank" onClick={() => nav(`/payments/new?supplier=${d.supplierId}&bill=${id}`)}>Pay</Button>}
          {isPosted && d.kind === 'BILL' && can('purchases.create') && <Button icon="credit" onClick={() => nav(`/purchases/new?kind=DEBIT_NOTE&original=${id}`)}>Debit note</Button>}
          {isPosted && can('purchases.post') && <Button variant="danger" icon="undo" onClick={() => setModal('void')}>Void</Button>}
          {isDraft && can('purchases.create') && <Button variant="danger" icon="trash" onClick={() => setModal('delete')}>Delete</Button>}
        </>}
      />
      <ErrorNote error={error} />
      {(d.warnings ?? []).map((w: string, i: number) => <div key={i} className="mb-16"><Notice tone="warn">{w}</Notice></div>)}
      {d.status === 'void' && <div className="mb-16"><Notice tone="bad">This document was voided. A reversing entry was posted; its amounts no longer count.</Notice></div>}

      <div className="view-grid">
        <div className="col gap-24">
          <Card flush>
            <Table dense rows={d.lines} rowKey={(l: any) => String(l.lineNo)} cols={[
              { key: 'n', header: '#', width: 36, render: (l: any) => <span className="faint">{l.lineNo}</span> },
              { key: 'd', header: 'Description', render: (l: any) => l.description },
              { key: 'a', header: 'Account', render: (l: any) => <span className="small"><span className="mono">{l.accountCode}</span> {l.accountName}</span> },
              { key: 't', header: 'Tax', render: (l: any) => <Badge tone={l.taxCode === 'SR' ? 'neutral' : 'yellow'}>{l.taxCode}</Badge> },
              { key: 'q', header: 'Qty', align: 'r', render: (l: any) => Number(l.quantity) },
              { key: 'p', header: 'Unit price', align: 'r', render: (l: any) => aed(l.unitPrice) },
              { key: 'net', header: 'Net', align: 'r', render: (l: any) => aed(l.net) },
              { key: 'vat', header: 'VAT', align: 'r', render: (l: any) => aed(l.vat, { blank: true }) },
            ]} />
            <div style={{ padding: '4px 20px 20px' }}>
              <div className="totals-box">
                <div className="tb-row"><span className="muted">Subtotal</span><span>{aed(d.net)}</span></div>
                <div className="tb-row"><span className="muted">VAT</span><span>{aed(d.vat)}</span></div>
                {rc !== 0 && <div className="tb-row small"><span className="muted">Reverse-charge VAT (not payable to supplier)</span><span>({aed(rc)})</span></div>}
                <div className="tb-row grand"><span>{d.kind === 'EXPENSE' ? 'Total paid' : 'Total'}</span><span>AED {aed(d.gross)}</span></div>
                {d.outstanding !== null && d.outstanding !== undefined && (
                  <div className="tb-row" style={{ marginTop: 8 }}><span className="muted">{d.outstanding > 0 ? 'Still to pay' : 'Fully paid'}</span><strong><Money v={d.outstanding} /></strong></div>
                )}
              </div>
            </div>
          </Card>

          {(d.applied ?? []).length > 0 && (
            <Card flush>
              <div className="card-head"><h3>Payments and credits applied</h3><span className="muted">AED {aed(paid)}</span></div>
              <Table dense rows={d.applied} rowKey={(_: any, i: number) => String(i)} cols={[
                { key: 'no', header: 'Payment', render: (a: any) => <span className="mono">{a.docNo}</span> },
                { key: 'dt', header: 'Date', render: (a: any) => fmtDate(a.date) },
                { key: 'amt', header: 'Amount', align: 'r', render: (a: any) => aed(a.amount) },
              ]} />
            </Card>
          )}
          {d.notes && <Card><h3>Notes</h3><div style={{ whiteSpace: 'pre-wrap' }}>{d.notes}</div></Card>}
        </div>

        <div className="col gap-24">
          <Card>
            <h3>Details</h3>
            <dl className="kv" style={{ margin: 0 }}>
              <dt>Supplier</dt><dd>{d.supplier ? <Link className="link" to={`/suppliers/${d.supplier.id}`}>{d.supplier.name}</Link> : d.payee ?? '—'}</dd>
              {d.supplierInvoiceNo && <><dt>Their invoice</dt><dd>{d.supplierInvoiceNo}</dd></>}
              <dt>Supplier TRN</dt><dd className="mono">{d.supplierTrn ?? <span className="muted">none</span>}</dd>
              <dt>Date</dt><dd>{fmtDate(d.docDate)}</dd>
              {d.kind !== 'EXPENSE' && <><dt>Due</dt><dd>{fmtDate(d.dueDate) || '—'}</dd></>}
              {d.reference && <><dt>Reference</dt><dd>{d.reference}</dd></>}
              {d.originalDocId && <><dt>Corrects</dt><dd><Link className="link" to={`/purchases/${d.originalDocId}`}>the original bill</Link></dd></>}
              {d.entryId && <><dt>Ledger entry</dt><dd><Link className="link" to={`/journals/${d.entryId}`}>View journal <Icon name="arrow" size={12} /></Link></dd></>}
            </dl>
          </Card>

          <Card>
            <div className="row" style={{ marginBottom: 12 }}>
              <h3 style={{ margin: 0 }} className="grow">Supporting documents</h3>
              {can('attachments.write') && <>
                <input ref={file} type="file" hidden accept="application/pdf,image/png,image/jpeg" onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = ''; }} />
                <Button size="sm" icon="upload" loading={busy === 'upload'} onClick={() => file.current?.click()}>Attach</Button>
              </>}
            </div>
            {(d.attachments ?? []).length === 0 ? (
              <div className="drop-note">
                {d.vat > 0 && d.kind === 'BILL' ? <><strong style={{ color: 'var(--yellow)' }}>No tax invoice attached.</strong><br />Input VAT should always be backed by the supplier's tax invoice.</> : 'No files attached yet. PDF, PNG or JPEG, up to 5 MB.'}
              </div>
            ) : (d.attachments as any[]).map((a) => (
              <div className="attach-row" key={a.id}>
                <div className="attach-icon"><Icon name="clip" size={16} /></div>
                <div className="grow"><a className="link" href={`/api/attachments/${a.id}`}>{a.filename}</a><div className="small muted">{fmtSize(a.sizeBytes)} · {fmtDate(a.createdAt)}</div></div>
                {can('attachments.write') && !isPosted && <Button variant="ghost" size="sm" icon="trash" aria-label={`Remove ${a.filename}`} onClick={() => setModal({ att: a.id })} />}
              </div>
            ))}
          </Card>
        </div>
      </div>

      {modal === 'void' && <ReasonModal danger askReason title={`Void ${d.docNo}`} confirmLabel="Void document" message={<>This posts a reversing entry for AED {aed(d.gross)} and removes the document from VAT and reports. {d.kind === 'BILL' && 'If payments or debit notes are applied you must reverse those first.'}</>}
        onClose={() => setModal(null)} onConfirm={async (reason) => { await api.post(`/api/purchase-docs/${id}/void`, { reason }); toast.ok('Voided'); q.reload(); }} />}
      {modal === 'delete' && <ReasonModal danger title="Delete this draft?" confirmLabel="Delete draft" message="The draft is removed completely. Nothing has been posted to the books, so this is safe." onClose={() => setModal(null)}
        onConfirm={async () => { await api.del(`/api/purchase-docs/${id}`); toast.ok('Draft deleted'); nav(list, { replace: true }); }} />}
      {modal && typeof modal === 'object' && <ReasonModal danger title="Remove this file?" confirmLabel="Remove" message="The file is deleted from the system." onClose={() => setModal(null)} onConfirm={async () => { await api.del(`/api/attachments/${modal.att}`); toast.ok('Removed'); q.reload(); }} />}
    </div>
  );
}
