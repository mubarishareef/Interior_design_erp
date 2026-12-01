import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, useQuery } from '../../lib/api';
import { aed, fmtMonth, todayStr } from '../../lib/fmt';
import { useSession } from '../../lib/session';
import { Button, Card, Empty, ErrorNote, Field, Input, Loading, Modal, Money, MoneyInput, Notice, PageHeader, Spinner, Stat, StatusBadge, Table, useToast } from '../../ui/kit';

const lastMonth = () => {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

function RunModal({ onClose }: { onClose: () => void }) {
  const nav = useNavigate();
  const toast = useToast();
  const [period, setPeriod] = useState(lastMonth());
  const [pv, setPv] = useState<any>(null);
  const [ded, setDed] = useState<Record<string, number | null>>({});
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!/^\d{4}-\d{2}$/.test(period)) return;
    let live = true;
    setLoading(true); setErr(null); setPv(null);
    api.post<any>('/api/payroll/preview', { period })
      .then((d) => live && (setPv(d), setDed({})))
      .catch((e) => live && setErr(e.message))
      .finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [period]);

  const calc = useMemo(() => {
    const lines = (pv?.lines ?? []).map((l: any) => {
      const gross = l.basic + l.allowances;
      const d = ded[l.employeeId] ?? 0;
      return { ...l, gross, d, over: d > gross, net: gross - d };
    });
    return {
      lines,
      gross: lines.reduce((t: number, l: any) => t + l.gross, 0),
      ded: lines.reduce((t: number, l: any) => t + l.d, 0),
      net: lines.reduce((t: number, l: any) => t + l.net, 0),
      anyOver: lines.some((l: any) => l.over),
    };
  }, [pv, ded]);

  const run = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await api.post<{ id: string }>('/api/payroll/runs', {
        period,
        deductions: Object.entries(ded).filter(([, v]) => v && v > 0).map(([employeeId, amount]) => ({ employeeId, amount })),
      });
      toast.ok(`Payroll for ${fmtMonth(period)} posted`);
      onClose();
      nav(`/payroll/${r.id}`);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  return (
    <Modal wide title="Run payroll" onClose={onClose} footer={<>
      <Button variant="ghost" onClick={onClose}>Cancel</Button>
      <Button variant="primary" loading={busy} disabled={!pv || !pv.lines.length || calc.anyOver} onClick={run}>Post payroll for {fmtMonth(period)}</Button>
    </>}>
      <div className="col gap-16">
        <Notice>Salaries come from each employee's record, not from this screen — you can only enter deductions (for example an advance being recovered). To change pay, edit the employee first.</Notice>
        <Field label="Month" className="" hint="Posts to the books on the last day of the month.">
          <Input type="month" value={period} onChange={(e) => setPeriod(e.target.value)} style={{ maxWidth: 200 }} />
        </Field>
        {loading && <Spinner />}
        {pv && pv.lines.length === 0 && <Notice tone="warn">No active employees to pay for that month.</Notice>}
        {pv && pv.lines.length > 0 && (
          <>
            <Table dense rows={calc.lines} rowKey={(l: any) => l.employeeId}
              cols={[
                { key: 'name', header: 'Employee' },
                { key: 'basic', header: 'Basic', align: 'r', render: (l: any) => <Money v={l.basic} /> },
                { key: 'allow', header: 'Allowances', align: 'r', render: (l: any) => <Money v={l.allowances} /> },
                { key: 'gross', header: 'Gross', align: 'r', render: (l: any) => <Money v={l.gross} /> },
                { key: 'ded', header: 'Deduction', align: 'r', width: 150, render: (l: any) => <MoneyInput value={ded[l.employeeId] ?? null} placeholder="0.00" aria-label={`Deduction for ${l.name}`} onChange={(v) => setDed((x) => ({ ...x, [l.employeeId]: v }))} style={l.over ? { borderColor: 'var(--red)' } : undefined} /> },
                { key: 'net', header: 'Net pay', align: 'r', render: (l: any) => <Money v={l.net} /> },
              ]}
              footer={<tr className="total"><td>Total · {calc.lines.length} employees</td><td /><td /><td className="r">{aed(calc.gross)}</td><td className="r">{aed(calc.ded)}</td><td className="r">{aed(calc.net)}</td></tr>} />
            {calc.anyOver && <Notice tone="bad">A deduction is larger than that employee's gross pay.</Notice>}
            <div className="small muted">End-of-service provision booked with this run: <strong style={{ color: 'var(--ink)' }}>AED {aed(pv.gratuityProvision)}</strong> (an estimate — confirm the rules with a UAE labour consultant).</div>
          </>
        )}
        <ErrorNote error={err} />
      </div>
    </Modal>
  );
}

export function Payroll() {
  const { can } = useSession();
  const nav = useNavigate();
  const runs = useQuery<any[]>('/api/payroll/runs');
  const [run, setRun] = useState(false);
  const live = (runs.data ?? []).filter((r) => r.status !== 'void');
  const unpaid = live.filter((r) => r.status === 'posted');
  const ytd = live.filter((r) => r.period.startsWith(todayStr().slice(0, 4))).reduce((t, r) => t + r.net, 0);

  return (
    <div className="page">
      <PageHeader title="Payroll" sub="One run per month. Posting a run books the salary cost by project, any deductions, and the end-of-service provision."
        actions={can('payroll.run') && <Button variant="primary" icon="plus" onClick={() => setRun(true)}>Run payroll</Button>} />
      <div className="grid c3 mb-24">
        <Stat label="Runs this year" value={live.filter((r) => r.period.startsWith(todayStr().slice(0, 4))).length} />
        <Stat label="Net salaries this year" value={<span>AED <Money v={ytd} /></span>} />
        <Stat label="Waiting to be paid" value={unpaid.length} tone={unpaid.length ? 'neg' : undefined} hint={unpaid.length ? unpaid.map((r) => fmtMonth(r.period)).join(', ') : 'All paid'} />
      </div>
      <Card flush>
        <Loading q={runs}>
          <Table rows={runs.data ?? []} rowKey={(r) => r.id} onRowClick={(r) => nav(`/payroll/${r.id}`)}
            empty={<Empty title="No payroll yet" action={can('payroll.run') && <Button variant="primary" onClick={() => setRun(true)}>Run the first payroll</Button>}>Add employees first, then run payroll for a month.</Empty>}
            cols={[
              { key: 'period', header: 'Month', render: (r) => <strong style={{ color: 'var(--ink)' }}>{fmtMonth(r.period)}</strong> },
              { key: 'employees', header: 'Employees', align: 'r' },
              { key: 'gross', header: 'Gross', align: 'r', render: (r) => <Money v={r.gross} /> },
              { key: 'ded', header: 'Deductions', align: 'r', render: (r) => <Money v={r.deductions} blank /> },
              { key: 'net', header: 'Net pay', align: 'r', render: (r) => <Money v={r.net} /> },
              { key: 'gr', header: 'Gratuity provision', align: 'r', render: (r) => <Money v={r.gratuity} /> },
              { key: 'st', header: 'Status', render: (r) => <StatusBadge status={r.status} /> },
            ]} />
        </Loading>
      </Card>
      {run && <RunModal onClose={() => { setRun(false); runs.reload(); }} />}
    </div>
  );
}
