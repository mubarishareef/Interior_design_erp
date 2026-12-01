import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, qs, useQuery } from '../../lib/api';
import { aed, fmtDate, todayStr } from '../../lib/fmt';
import { useLookups } from '../../lib/lookups';
import { useSession } from '../../lib/session';
import { Button, Card, DateInput, Empty, ErrorNote, Field, Input, Loading, Money, Notice, PageHeader, ReasonModal, Select, Table, useToast } from '../../ui/kit';

export function VatPayment() {
  const { can } = useSession();
  const toast = useToast();
  const { accounts } = useLookups();
  const [date, setDate] = useState(todayStr());
  const [bankId, setBankId] = useState('');
  const [ref, setRef] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const q = useQuery<any>(`/api/vat/balance${qs({ asOf: date })}`);
  const banks = useMemo(() => accounts.filter((a) => a.isBank), [accounts]);
  useEffect(() => { if (!bankId && banks.length) setBankId(banks[0].id); }, [banks, bankId]);
  const d = q.data;
  const owe = d ? d.netPayable : 0;

  return (
    <div className="page">
      <PageHeader
        title="VAT payments"
        sub="After you file the VAT return and pay (or receive a refund from) the FTA, record it here. It clears the VAT accounts so the balance always means “owed since the last payment”."
        actions={<Link className="btn secondary" to="/reports/vat-return">Open the VAT return</Link>}
      />
      <Loading q={q}>
        {d && (
          <>
            <div className="grid c4 mb-24">
              <div className="stat"><div className="label">Output VAT (on sales)</div><div className="value"><Money v={d.output + d.reverseOutput} parens /></div><div className="hint">Collected from customers</div></div>
              <div className="stat"><div className="label">Input VAT (recoverable)</div><div className="value"><Money v={d.input + d.reverseInput} parens /></div><div className="hint">Paid to suppliers</div></div>
              <div className="stat"><div className="label">{owe >= 0 ? 'Owed to the FTA' : 'Refund due from the FTA'}</div><div className={`value ${owe < 0 ? 'pos' : ''}`}><Money v={Math.abs(owe)} /></div><div className="hint">As at {fmtDate(date)}</div></div>
              <div className="stat"><div className="label">Already settled</div><div className="value">{d.history.length}</div><div className="hint">payments recorded</div></div>
            </div>

            {can('journal.post') && (
              <Card>
                <h3>Record the payment</h3>
                {owe === 0 ? <Notice>There is no VAT balance to settle at this date.</Notice> : (
                  <div className="form-grid">
                    <Field label="Date paid" className="s3" hint="Everything up to this date is settled"><DateInput value={date} onChange={(e) => setDate(e.target.value)} /></Field>
                    <Field label={owe >= 0 ? 'Paid from' : 'Refund received into'} className="s5" ><Select value={bankId} onChange={(e) => setBankId(e.target.value)}>{banks.map((b) => <option key={b.id} value={b.id}>{b.code} · {b.name}</option>)}</Select></Field>
                    <Field label="Reference" className="s4"><Input value={ref} onChange={(e) => setRef(e.target.value)} placeholder="FTA payment reference / return period" /></Field>
                  </div>
                )}
                <div className="mt-16"><ErrorNote error={err} /></div>
                {owe !== 0 && <div className="row mt-16"><span className="grow muted">{owe > 0 ? <>Pays <strong>AED {aed(owe)}</strong> out of the bank.</> : <>Records a refund of <strong>AED {aed(-owe)}</strong> into the bank.</>} The VAT accounts are cleared as at {fmtDate(date)}.</span><Button variant="primary" icon="check" disabled={!bankId} onClick={() => setConfirm(true)}>Record VAT {owe > 0 ? 'payment' : 'refund'}</Button></div>}
              </Card>
            )}

            <div className="card flush mt-24">
              <div className="card-head"><h3>Previous settlements</h3></div>
              <Table rows={d.history} rowKey={(r: any) => r.id} empty={<Empty title="Nothing settled yet">VAT payments you record will be listed here.</Empty>} cols={[
                { key: 'n', header: 'Voucher', render: (r: any) => <Link className="link mono" to={`/journals/${r.id}`}>{r.voucherNo}</Link> },
                { key: 'd', header: 'Date', render: (r: any) => fmtDate(r.date) },
                { key: 'r', header: 'Reference', render: (r: any) => <span className="muted">{r.reference ?? ''}</span> },
                { key: 't', header: 'Paid to the FTA (refund shown in brackets)', align: 'r', render: (r: any) => <Money v={r.paid} parens /> },
              ]} />
            </div>
          </>
        )}
      </Loading>

      {confirm && (
        <ReasonModal
          title={owe > 0 ? 'Record VAT payment?' : 'Record VAT refund?'} confirmLabel="Record" onClose={() => setConfirm(false)}
          message={<>This posts a journal that clears the VAT output and input accounts up to <strong>{fmtDate(date)}</strong> and {owe > 0 ? 'pays' : 'receives'} <strong>AED {aed(Math.abs(owe))}</strong>. It can be reversed from the journal if it was entered by mistake.</>}
          onConfirm={async () => {
            setErr(null);
            try { const r = await api.post('/api/vat/settle', { date, bankAccountId: bankId, reference: ref || null }); toast.ok(`Recorded ${r.voucherNo}`); setRef(''); q.reload(); }
            catch (e: any) { setErr(e.message); throw e; }
          }}
        />
      )}
    </div>
  );
}
