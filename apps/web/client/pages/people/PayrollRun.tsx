import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { api, useQuery } from '../../lib/api';
import { aedNum, downloadCsv, fmtDate, fmtMonth, todayStr } from '../../lib/fmt';
import { useLookups } from '../../lib/lookups';
import { useSession } from '../../lib/session';
import { Button, Card, DateInput, Empty, ErrorNote, Field, Loading, Modal, Money, Notice, PageHeader, ReasonModal, Select, Stat, StatusBadge, Table, useToast } from '../../ui/kit';

function PayModal({ run, net, onClose, onDone }: { run: any; net: number; onClose: () => void; onDone: () => void }) {
  const { accounts } = useLookups();
  const toast = useToast();
  const banks = accounts.filter((a) => a.isBank);
  const [bank, setBank] = useState(banks[0]?.id ?? '');
  const [date, setDate] = useState(todayStr());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const go = async () => {
    setBusy(true); setErr(null);
    try { await api.post(`/api/payroll/runs/${run.id}/pay`, { bankAccountId: bank, date }); toast.ok('Salaries marked as paid'); onDone(); }
    catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <Modal title={`Pay ${fmtMonth(run.period)} salaries`} onClose={onClose} footer={<>
      <Button variant="ghost" onClick={onClose}>Cancel</Button>
      <Button variant="primary" loading={busy} disabled={!bank} onClick={go}>Record payment of AED {(net / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}</Button>
    </>}>
      <div className="col gap-16">
        <Notice>This records that the net salaries left your bank. It does not send money or produce a bank file.</Notice>
        <Field label="Paid from"><Select value={bank} onChange={(e) => setBank(e.target.value)}>{banks.map((b) => <option key={b.id} value={b.id}>{b.code} · {b.name}</option>)}</Select></Field>
        <Field label="Payment date"><DateInput value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <ErrorNote error={err} />
        {err && /dual control/i.test(err) && <div className="small muted">Dual control is switched on for this company, so the person who ran the payroll cannot also approve the payment. Ask another authorised user to do this step.</div>}
      </div>
    </Modal>
  );
}

export function PayrollRun() {
  const { id = '' } = useParams();
  const { can } = useSession();
  const toast = useToast();
  const q = useQuery<any>(`/api/payroll/runs/${id}`);
  const [pay, setPay] = useState(false);
  const [voiding, setVoiding] = useState(false);
  const [unpaying, setUnpaying] = useState(false);
  const r = q.data;
  const lines: any[] = r?.lines ?? [];
  const sum = (k: (l: any) => number) => lines.reduce((t, l) => t + k(l), 0);
  const gross = sum((l) => l.basic + l.allowances), ded = sum((l) => l.deductions), net = sum((l) => l.net), grat = sum((l) => l.gratuityProvision);

  const exportCsv = () =>
    downloadCsv(`payroll-${r.period}.csv`, [
      ['Code', 'Employee', 'Designation', 'Project', 'Basic', 'Allowances', 'Gross', 'Deductions', 'Net pay', 'Gratuity provision'],
      ...lines.map((l) => [l.code, l.name, l.designation, l.projectCode, aedNum(l.basic), aedNum(l.allowances), aedNum(l.basic + l.allowances), aedNum(l.deductions), aedNum(l.net), aedNum(l.gratuityProvision)]),
      ['', 'Total', '', '', '', '', aedNum(gross), aedNum(ded), aedNum(net), aedNum(grat)],
    ]);

  return (
    <div className="page">
      <PageHeader
        crumbs={[{ to: '/payroll', label: 'Payroll' }, { label: r ? fmtMonth(r.period) : '' }]}
        title={r ? `${fmtMonth(r.period)} payroll` : 'Payroll'}
        sub={r && <span>Posted {fmtDate(r.runDate)} · <StatusBadge status={r.status} /></span>}
        actions={r && <>
          <Button icon="download" onClick={exportCsv}>Export CSV</Button>
          {r.status === 'posted' && can('payroll.pay') && <Button variant="danger" icon="undo" onClick={() => setVoiding(true)}>Void</Button>}
          {r.status === 'posted' && can('payroll.pay') && <Button variant="primary" icon="bank" onClick={() => setPay(true)}>Pay salaries</Button>}
          {r.status === 'paid' && can('payroll.pay') && <Button variant="danger" icon="undo" onClick={() => setUnpaying(true)}>Reverse payment</Button>}
        </>}
      />
      <Loading q={q}>
        {r && (
          <>
            <div className="grid c4 mb-24">
              <Stat label="Employees" value={lines.length} />
              <Stat label="Gross pay" value={<Money v={gross} />} />
              <Stat label="Net pay" value={<Money v={net} />} hint={ded ? <span>after deductions of <Money v={ded} /></span> : undefined} />
              <Stat label="End-of-service provision" value={<Money v={grat} />} hint="Estimate" />
            </div>
            {r.status === 'void' && <div className="mb-16"><Notice tone="bad">This payroll was voided. The month can be run again.</Notice></div>}
            <Card flush>
              <Table rows={lines} rowKey={(l) => l.employeeId}
                empty={<Empty title="No lines" />}
                cols={[
                  { key: 'code', header: 'Code', render: (l) => <span className="mono">{l.code}</span> },
                  { key: 'name', header: 'Employee', render: (l) => <div><div style={{ color: 'var(--ink)', fontWeight: 500 }}>{l.name}</div><div className="small muted">{l.designation ?? ''}</div></div> },
                  { key: 'project', header: 'Project', render: (l) => l.projectCode ?? <span className="faint">Overhead</span> },
                  { key: 'basic', header: 'Basic', align: 'r', render: (l) => <Money v={l.basic} /> },
                  { key: 'allow', header: 'Allowances', align: 'r', render: (l) => <Money v={l.allowances} /> },
                  { key: 'ded', header: 'Deductions', align: 'r', render: (l) => <Money v={l.deductions} blank /> },
                  { key: 'net', header: 'Net pay', align: 'r', render: (l) => <Money v={l.net} /> },
                  { key: 'gr', header: 'Gratuity', align: 'r', render: (l) => <Money v={l.gratuityProvision} /> },
                ]}
                footer={<tr className="total"><td colSpan={3}>Total</td><td className="r"><Money v={sum((l) => l.basic)} /></td><td className="r"><Money v={sum((l) => l.allowances)} /></td><td className="r"><Money v={ded} blank /></td><td className="r"><Money v={net} /></td><td className="r"><Money v={grat} /></td></tr>} />
            </Card>
            <div className="small muted mt-16">WPS (SIF) file export is planned for a later version. For now, pay through your bank's normal salary upload and record the payment here.</div>
          </>
        )}
      </Loading>
      {pay && r && <PayModal run={r} net={net} onClose={() => setPay(false)} onDone={() => { setPay(false); q.reload(); }} />}
      {unpaying && r && <ReasonModal title={`Reverse the ${fmtMonth(r.period)} payment`} askReason danger confirmLabel="Reverse payment"
        message="Use this if the salaries were paid from the wrong account or recorded in error. The bank entry is reversed and the payroll goes back to unpaid so it can be paid again."
        onConfirm={async (reason) => { await api.post(`/api/payroll/runs/${id}/unpay`, { reason }); toast.ok('Payment reversed'); q.reload(); }}
        onClose={() => setUnpaying(false)} />}
      {voiding && r && <ReasonModal title={`Void ${fmtMonth(r.period)} payroll`} askReason danger confirmLabel="Void payroll"
        message="This reverses the salary accrual and the end-of-service provision. A payroll that has already been paid cannot be voided."
        onConfirm={async (reason) => { await api.post(`/api/payroll/runs/${id}/void`, { reason }); toast.ok('Payroll voided'); q.reload(); }}
        onClose={() => setVoiding(false)} />}
    </div>
  );
}
