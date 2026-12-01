import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../lib/api';
import { aed, fmtDate } from '../../lib/fmt';
import { suppliers, useLookups } from '../../lib/lookups';
import { Badge, Button, Card, Check, ErrorNote, Field, Modal, Money, Notice, Select, Table } from '../../ui/kit';

type Kind = 'vat_bills' | 'fuel' | 'non_vat' | 'employees';
const KIND_LABEL: Record<Kind, string> = { vat_bills: 'Bills with VAT', fuel: 'Fuel bills', non_vat: 'Bills without VAT', employees: 'Employee list' };
const FIELD_LABEL: Record<string, string> = {
  date: 'Date', description: 'Description', vatNo: 'VAT number', amount: 'Amount', vat: 'VAT', total: 'Total', invoiceNo: 'Invoice number', vehicleNo: 'Vehicle number',
  remarks: 'Remarks', slNo: 'Serial no.', supplier: 'Supplier', project: 'Project', accountCode: 'Account', name: 'Name', designation: 'Designation', contact: 'UAE phone',
  emiratesId: 'Emirates ID', labourCardExpiry: 'Labour card expiry', visaExpiry: 'EID / visa expiry', passportExpiry: 'Passport expiry', company: 'Company',
  phoneHome: 'Home phone', passportNo: 'Passport number', nationality: 'Nationality',
};

interface PRow { row: number; status: 'ok' | 'warning' | 'error' | 'skipped'; messages: string[]; duplicate: boolean; summary: { date: string | null; text: string; amount: number; vat: number; total: number } }
interface PSheet {
  index: number; name: string; kind: Kind | null; kindLabel: string | null; headerRow: number | null; hint: string | null;
  columns: Record<string, string>; unmapped: string[]; include: boolean; rows: PRow[]; rowCount: number; rowsShown: number;
  counts: { ok: number; warning: number; error: number; skipped: number; duplicate: number };
  totals: { amount: number; vat: number; total: number };
}
interface Failed { sheet: string; row: number; message: string }
interface Commit {
  committed: boolean; reason?: string; created: Record<string, number>; skippedDuplicates: number; notImported: number; failed: Failed[]; posted?: boolean;
}

/** Rows that would be saved: the good ones (OK or warning). Duplicates, skipped and error rows are never counted. */
const importable = (s: PSheet) => s.counts.ok + s.counts.warning;
const dmy = (d: string | null) => (d ? fmtDate(d) : '');

function SheetCard({ s, onKind, onInclude }: { s: PSheet; onKind: (k: Kind | null) => void; onInclude: (v: boolean) => void }) {
  const [onlyProblems, setOnlyProblems] = useState(s.counts.error > 0);
  const isEmp = s.kind === 'employees';
  const rows = useMemo(() => (onlyProblems ? s.rows.filter((r) => r.status === 'error' || r.status === 'warning' || r.duplicate) : s.rows), [s.rows, onlyProblems]);
  const mapped = Object.entries(s.columns);

  return (
    <Card>
      <div className="row wrap mb-8" style={{ alignItems: 'center', gap: 12 }}>
        <h3 className="grow" style={{ margin: 0 }}>{s.name}</h3>
        <Select style={{ width: 200 }} aria-label={`Type of sheet ${s.name}`} value={s.kind ?? ''} onChange={(e) => onKind((e.target.value || null) as Kind | null)}>
          <option value="">Not recognised</option>
          {(Object.keys(KIND_LABEL) as Kind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
        </Select>
        <Check checked={s.include && !!s.kind} disabled={!s.kind} onChange={onInclude} label="Include" />
      </div>

      {!s.kind ? (
        <Notice tone="warn">{s.hint ?? 'This sheet was not recognised.'} Choose the type above if it is one of the four kinds, or leave it out.</Notice>
      ) : (
        <>
          <div className="small muted mb-8">Headings found on row {s.headerRow}. {s.rowCount} data row{s.rowCount === 1 ? '' : 's'} read.</div>
          <div className="row wrap mb-8" style={{ gap: 6 }}>
            {mapped.map(([f, h]) => <Badge key={f} tone="accent">{FIELD_LABEL[f] ?? f} ← {h || '(blank heading)'}</Badge>)}
          </div>
          {s.unmapped.length > 0 && <div className="small muted mb-8">Headings not used: {s.unmapped.join(', ')}</div>}
          <div className="row wrap mb-8" style={{ gap: 6 }}>
            <Badge tone="green">{s.counts.ok} OK</Badge>
            {s.counts.warning > 0 && <Badge tone="yellow">{s.counts.warning} warning{s.counts.warning === 1 ? '' : 's'}</Badge>}
            {s.counts.error > 0 && <Badge tone="red">{s.counts.error} error{s.counts.error === 1 ? '' : 's'}</Badge>}
            {s.counts.skipped > 0 && <Badge>{s.counts.skipped} not imported</Badge>}
            {s.counts.duplicate > 0 && <Badge tone="blue">{s.counts.duplicate} already imported</Badge>}
          </div>
          {!isEmp && (
            <div className="small mb-8">Importable rows: Amount <Money v={s.totals.amount} /> · VAT <Money v={s.totals.vat} /> · Total <Money v={s.totals.total} /></div>
          )}
          <div className="mb-8"><Check checked={onlyProblems} onChange={setOnlyProblems} label="Show only rows with problems" /></div>
          <Table
            dense rows={rows} rowKey={(r) => String(r.row)}
            empty={<div className="small muted">{onlyProblems ? 'No rows with problems.' : 'No rows.'}</div>}
            cols={[
              { key: 'row', header: 'Row', width: 54, render: (r) => <span className="mono">{r.row}</span> },
              { key: 'date', header: 'Date', render: (r) => dmy(r.summary.date) },
              { key: 'text', header: isEmp ? 'Employee' : s.kind === 'fuel' ? 'Vehicle' : 'Description', render: (r) => r.summary.text },
              ...(isEmp ? [] : [
                { key: 'amt', header: 'Amount', align: 'r' as const, render: (r: PRow) => <Money v={r.summary.amount} blank /> },
                { key: 'vat', header: 'VAT', align: 'r' as const, render: (r: PRow) => <Money v={r.summary.vat} blank /> },
                { key: 'tot', header: 'Total', align: 'r' as const, render: (r: PRow) => <Money v={r.summary.total} blank /> },
              ]),
              {
                key: 'st', header: 'Status',
                render: (r) => r.duplicate ? <Badge tone="blue">Already imported</Badge>
                  : r.status === 'ok' ? <Badge tone="green">OK</Badge> : r.status === 'warning' ? <Badge tone="yellow">Warning</Badge> : r.status === 'error' ? <Badge tone="red">Error</Badge> : <Badge>Not imported</Badge>,
              },
              { key: 'msg', header: 'Notes', render: (r) => <span className="small">{r.messages.join(' · ')}</span> },
            ]}
          />
          {s.rowCount > s.rowsShown && <div className="small muted mt-8">Showing the first {s.rowsShown} of {s.rowCount} rows. All rows are checked and imported.</div>}
        </>
      )}
    </Card>
  );
}

export function WorkbookImport() {
  const { accounts, parties } = useLookups();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [sheets, setSheets] = useState<PSheet[] | null>(null);
  const [override, setOverride] = useState<Record<number, { kind: Kind | null; include: boolean }>>({});
  const [paidFrom, setPaidFrom] = useState('');
  const [expenseAcc, setExpenseAcc] = useState('');
  const [billMode, setBillMode] = useState<'expense' | 'bill'>('expense');
  const [nonVat, setNonVat] = useState<'unregistered' | 'oos' | 'disbursement'>('unregistered');
  const [fuelSupplier, setFuelSupplier] = useState('');
  const [addVehicles, setAddVehicles] = useState(false);
  const [postNow, setPostNow] = useState(true);
  const [onlyGood, setOnlyGood] = useState(false);
  const [busy, setBusy] = useState<'preview' | 'commit' | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [result, setResult] = useState<Commit | null>(null);
  const seq = useRef(0);

  const banks = useMemo(() => accounts.filter((a) => a.isBank), [accounts]);
  const expenseAccounts = useMemo(() => accounts.filter((a) => a.type === 'Expense' && a.isPostable), [accounts]);
  const supplierList = useMemo(() => suppliers(parties).filter((p) => p.isActive), [parties]);

  const options = useCallback(() => ({
    sheets: Object.entries(override).map(([i, v]) => ({ index: Number(i), kind: v.kind, include: v.include })),
    paidFromAccountId: paidFrom || null, expenseAccountId: expenseAcc || null, billMode, nonVatTreatment: nonVat,
    fuelSupplierId: fuelSupplier || null, createMissingVehicles: addVehicles, postNow, skipBadRows: onlyGood,
  }), [override, paidFrom, expenseAcc, billMode, nonVat, fuelSupplier, addVehicles, postNow, onlyGood]);

  // Preview again when something the row checks depend on changes. The newest answer wins.
  const runPreview = useCallback(async (f: File) => {
    const mine = ++seq.current;
    setBusy('preview'); setErr(null);
    try {
      const r = await api.postWorkbook<{ sheets: PSheet[] }>('/api/import/workbook/preview', f, options());
      if (mine === seq.current) setSheets(r.sheets);
    } catch (e: any) { if (mine === seq.current) setErr(e.message); }
    finally { if (mine === seq.current) setBusy(null); }
  }, [options]);

  const depKey = JSON.stringify([override, fuelSupplier, addVehicles]);
  const first = useRef(true);
  useEffect(() => {
    if (!file) return;
    if (first.current) { first.current = false; return; }
    const t = setTimeout(() => void runPreview(file), 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [depKey]);

  const pick = (f: File | null) => {
    setFile(f); setSheets(null); setResult(null); setErr(null); setOverride({});
    first.current = true;
    if (!f) return;
    if (f.size > 5 * 1024 * 1024) return setErr('That file is larger than 5 MB.');
    void runPreview(f);
  };

  const included = (sheets ?? []).filter((s) => s.kind && s.include);
  const has = (k: Kind) => included.some((s) => s.kind === k);
  const needPaid = included.some((s) => s.kind === 'fuel' || s.kind === 'non_vat' || (s.kind === 'vat_bills' && billMode === 'expense'));
  const needExpense = has('vat_bills') || has('non_vat');
  const rowsToImport = included.reduce((t, s) => t + importable(s), 0);
  const problemRows = included.reduce((t, s) => t + s.counts.error, 0);
  const missing = [
    needPaid && !paidFrom ? 'the account the bills were paid from' : null,
    needExpense && !expenseAcc ? 'the default expense account' : null,
  ].filter(Boolean) as string[];
  const ready = included.length > 0 && rowsToImport > 0 && missing.length === 0 && busy === null && (problemRows === 0 || onlyGood);

  const setSheet = (i: number, p: Partial<{ kind: Kind | null; include: boolean }>) =>
    setOverride((o) => {
      const cur = sheets?.find((s) => s.index === i);
      const base = o[i] ?? { kind: cur?.kind ?? null, include: cur?.include ?? false };
      const next = { ...base, ...p };
      if (p.kind !== undefined && p.include === undefined) next.include = p.kind !== null; // choosing a type switches the sheet on
      return { ...o, [i]: next };
    });

  const doCommit = async () => {
    if (!file) return;
    setBusy('commit'); setErr(null);
    try {
      const r = await api.postWorkbook<Commit>('/api/import/workbook/commit', file, options());
      setResult(r); setConfirm(false);
      if (r.committed) { setSheets(null); setFile(null); if (input.current) input.current.value = ''; }
    } catch (e: any) { setErr(e.message); setConfirm(false); } finally { setBusy(null); }
  };

  const sum = (k: Kind) => included.filter((s) => s.kind === k).reduce((a, s) => ({ n: a.n + importable(s), amount: a.amount + s.totals.amount, vat: a.vat + s.totals.vat, total: a.total + s.totals.total }), { n: 0, amount: 0, vat: 0, total: 0 });

  return (
    <Card>
      <h3 style={{ marginTop: 0 }}>Monthly Excel workbook</h3>
      <div className="muted mb-16">
        Choose the workbook you keep your bills in (for example "ACME AUGUST 2026"). Every sheet is read, recognised by its headings (bills with VAT, fuel bills, bills without VAT, employee list) and checked row by row.
        <strong> Nothing is saved until you press Import.</strong> Importing the same workbook again will not create duplicates: rows already imported are recognised and left alone.
      </div>

      <div className="row wrap">
        <input ref={input} type="file" accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => pick(e.target.files?.[0] ?? null)} />
        <span className="grow" />
        {busy === 'preview' && <span className="small muted">Reading the workbook…</span>}
      </div>
      <div className="mt-16 col gap-16">
        <ErrorNote error={err} />

        {result && !result.committed && (
          <Notice tone="bad">
            <strong>Nothing was saved.</strong> {result.reason}
            <div className="mt-8"><Table dense rows={result.failed} rowKey={(_, i) => String(i)} cols={[
              { key: 's', header: 'Sheet', render: (r: Failed) => r.sheet },
              { key: 'r', header: 'Row', width: 60, render: (r: Failed) => <span className="mono">{r.row}</span> },
              { key: 'm', header: 'Problem', render: (r: Failed) => r.message },
            ]} /></div>
            <div className="small mt-8">The file is still loaded. Fix the sheet and choose it again, or tick "Import only the good rows" below and import again.</div>
          </Notice>
        )}

        {result && result.committed && (
          <Notice tone="good">
            <strong>Imported.</strong>{' '}
            {[
              result.created.vat_bills ? `${result.created.vat_bills} bill${result.created.vat_bills === 1 ? '' : 's'} with VAT` : null,
              result.created.fuel ? `${result.created.fuel} fuel bill${result.created.fuel === 1 ? '' : 's'}` : null,
              result.created.non_vat ? `${result.created.non_vat} bill${result.created.non_vat === 1 ? '' : 's'} without VAT` : null,
              result.created.employees ? `${result.created.employees} employee${result.created.employees === 1 ? '' : 's'}` : null,
              result.created.vehicles ? `${result.created.vehicles} new vehicle${result.created.vehicles === 1 ? '' : 's'}` : null,
              result.created.suppliers ? `${result.created.suppliers} new supplier${result.created.suppliers === 1 ? '' : 's'}` : null,
            ].filter(Boolean).join(', ') || 'Nothing new'}.
            {' '}{result.posted === false ? 'Saved as drafts: open each one to review and post it.' : 'They are posted.'}
            {result.skippedDuplicates > 0 && <> {result.skippedDuplicates} row{result.skippedDuplicates === 1 ? ' was' : 's were'} already imported and left alone.</>}
            {result.notImported > 0 && <> {result.notImported} row{result.notImported === 1 ? '' : 's'} not imported (totals rows, or staff of another company).</>}
            <div className="row wrap mt-8" style={{ gap: 14 }}>
              <Link className="link" to="/expenses">Expenses</Link>
              <Link className="link" to="/vehicles">Vehicles</Link>
              <Link className="link" to="/employees">Employees</Link>
              <Link className="link" to="/reports/vat-register?side=purchases">VAT register (purchases)</Link>
            </div>
            {result.failed.length > 0 && (
              <div className="mt-8"><strong>{result.failed.length} row{result.failed.length === 1 ? ' was' : 's were'} left out:</strong>
                <Table dense rows={result.failed} rowKey={(_, i) => String(i)} cols={[
                  { key: 's', header: 'Sheet', render: (r: Failed) => r.sheet },
                  { key: 'r', header: 'Row', width: 60, render: (r: Failed) => <span className="mono">{r.row}</span> },
                  { key: 'm', header: 'Problem', render: (r: Failed) => r.message },
                ]} /></div>
            )}
          </Notice>
        )}

        {sheets && sheets.map((s) => (
          <SheetCard key={s.index} s={s}
            onKind={(k) => setSheet(s.index, { kind: k })}
            onInclude={(v) => setSheet(s.index, { include: v })} />
        ))}

        {sheets && included.length > 0 && (
          <div className="col gap-16">
            <div className="label">What should happen</div>
            <div className="form-grid">
              {needPaid && (
                <Field label="Paid from" className="s6" hint="The bank or cash account the money left.">
                  <Select value={paidFrom} onChange={(e) => setPaidFrom(e.target.value)}>
                    <option value="">Choose…</option>
                    {banks.map((b) => <option key={b.id} value={b.id}>{b.code} · {b.name}</option>)}
                  </Select>
                </Field>
              )}
              {needExpense && (
                <Field label="Default expense account" className="s6" hint="Used for every bill (a row with its own Account column keeps that account).">
                  <Select value={expenseAcc} onChange={(e) => setExpenseAcc(e.target.value)}>
                    <option value="">Choose…</option>
                    {expenseAccounts.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
                  </Select>
                </Field>
              )}
              {has('vat_bills') && (
                <Field label="Bills with VAT are" className="s12">
                  <div className="col gap-8">
                    <label className="check"><input type="radio" name="billMode" checked={billMode === 'expense'} onChange={() => setBillMode('expense')} /> Already paid: record as expenses paid from the account above</label>
                    <label className="check"><input type="radio" name="billMode" checked={billMode === 'bill'} onChange={() => setBillMode('bill')} /> Unpaid supplier bills: suppliers are created from the VAT number</label>
                  </div>
                </Field>
              )}
              {has('non_vat') && (
                <Field label="Bills without VAT are recorded as" className="s6">
                  <Select value={nonVat} onChange={(e) => setNonVat(e.target.value as typeof nonVat)}>
                    <option value="unregistered">Supplier not VAT-registered</option>
                    <option value="oos">Out of scope</option>
                    <option value="disbursement">Disbursement</option>
                  </Select>
                </Field>
              )}
              {has('fuel') && (
                <Field label="Fuel supplier" className="s6" hint="Its VAT number is needed to claim the VAT on fuel. Not needed if the fuel bills have no VAT.">
                  <Select value={fuelSupplier} onChange={(e) => setFuelSupplier(e.target.value)}>
                    <option value="">None</option>
                    {supplierList.map((p) => <option key={p.id} value={p.id}>{p.name}{p.trn ? '' : ' (no VAT number)'}</option>)}
                  </Select>
                </Field>
              )}
            </div>
            <div className="col gap-8">
              {has('fuel') && <Check checked={addVehicles} onChange={setAddVehicles} label="Add vehicles that are not registered yet" />}
              <Check checked={postNow} onChange={setPostNow} label="Post them now (untick to save as drafts to review first)" />
              <Check checked={onlyGood} onChange={setOnlyGood} label="Import only the good rows (leave out rows with problems)" />
            </div>
            {problemRows > 0 && !onlyGood && <Notice tone="warn">{problemRows} row{problemRows === 1 ? ' has' : 's have'} a problem. Fix the sheet and choose it again, or tick "Import only the good rows".</Notice>}
            {missing.length > 0 && <div className="small muted">Still to choose: {missing.join(' and ')}.</div>}
            <div className="row">
              <span className="grow" />
              <Button variant="primary" disabled={!ready} onClick={() => setConfirm(true)}>Import {rowsToImport} row{rowsToImport === 1 ? '' : 's'}</Button>
            </div>
          </div>
        )}
      </div>

      {confirm && (
        <Modal title="Import this workbook?" onClose={() => setConfirm(false)} footer={<>
          <Button variant="ghost" onClick={() => setConfirm(false)}>Cancel</Button>
          <Button variant="primary" loading={busy === 'commit'} onClick={doCommit}>Import</Button>
        </>}>
          <div className="col gap-8">
            {has('vat_bills') && <div>{sum('vat_bills').n} bill{sum('vat_bills').n === 1 ? '' : 's'} with VAT, total AED {aed(sum('vat_bills').total)} (VAT AED {aed(sum('vat_bills').vat)}), {billMode === 'bill' ? 'as unpaid supplier bills' : 'as expenses paid from the chosen account'}.</div>}
            {has('fuel') && <div>{sum('fuel').n} fuel bill{sum('fuel').n === 1 ? '' : 's'}, total AED {aed(sum('fuel').total)}, tagged to their vehicles{addVehicles ? ' (missing vehicles are added)' : ''}.</div>}
            {has('non_vat') && <div>{sum('non_vat').n} bill{sum('non_vat').n === 1 ? '' : 's'} without VAT, total AED {aed(sum('non_vat').total)}.</div>}
            {has('employees') && <div>{sum('employees').n} employee{sum('employees').n === 1 ? '' : 's'} created with no salary yet: set each person's pay before running payroll.</div>}
            <div>{postNow ? 'They will be posted to the books now.' : 'They will be saved as drafts. Nothing reaches the books until you post each one.'}</div>
            <div>{onlyGood ? 'Rows with problems are left out and listed afterwards.' : 'If any row cannot be saved, nothing is saved.'}</div>
            <div className="small muted">Rows already imported earlier are skipped. Posted entries are corrected by voiding, not deleting.</div>
          </div>
        </Modal>
      )}
    </Card>
  );
}
