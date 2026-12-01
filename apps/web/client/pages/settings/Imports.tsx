import { useRef, useState } from 'react';
import { api } from '../../lib/api';
import { aed, downloadCsv, todayStr } from '../../lib/fmt';
import { useLookups } from '../../lib/lookups';
import { useSession } from '../../lib/session';
import { Button, Card, DateInput, ErrorNote, Field, Notice, Table, useToast } from '../../ui/kit';
import { WorkbookImport } from './WorkbookImport';

interface Result { dryRun: boolean; valid?: number; created?: number; errors: { row: number; message: string }[]; preview?: any[]; summary?: { debit: number; credit: number; accounts: number } }

function ImportCard({ title, text, endpoint, template, templateName, extraQuery, needs, children, onDone }: {
  title: string; text: React.ReactNode; endpoint: string; template: (string | number)[][]; templateName: string; extraQuery?: string; needs?: string | null; children?: React.ReactNode; onDone?: () => void;
}) {
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [res, setRes] = useState<Result | null>(null);
  const [busy, setBusy] = useState<'check' | 'import' | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const sep = endpoint.includes('?') ? '&' : '?';

  const run = async (commit: boolean) => {
    if (!file) return;
    if (needs) return setErr(needs);
    setBusy(commit ? 'import' : 'check'); setErr(null);
    try {
      const r = await api.upload<Result>(`${endpoint}${sep}commit=${commit ? 1 : 0}${extraQuery ?? ''}`, file);
      setRes(r);
      if (commit) { toast.ok(`Imported ${r.created ?? r.summary?.accounts ?? ''} row(s)`); setFile(null); if (input.current) input.current.value = ''; onDone?.(); }
    } catch (e: any) { setErr(e.message); } finally { setBusy(null); }
  };
  const clean = res && res.dryRun && res.errors.length === 0 && (res.valid ?? 0) > 0;

  return (
    <Card>
      <div className="row mb-8"><h3 className="grow" style={{ margin: 0 }}>{title}</h3><Button size="sm" variant="ghost" icon="download" onClick={() => downloadCsv(templateName, template)}>Download template</Button></div>
      <div className="muted mb-16">{text}</div>
      {children}
      <div className="row wrap mt-8">
        <input ref={input} type="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setRes(null); setErr(null); }} />
        <span className="grow" />
        <Button disabled={!file} loading={busy === 'check'} onClick={() => run(false)}>Check file</Button>
        <Button variant="primary" disabled={!clean} loading={busy === 'import'} onClick={() => run(true)}>Import</Button>
      </div>
      <div className="mt-16 col gap-8">
        <ErrorNote error={err} />
        {res && res.dryRun && (
          <>
            {res.errors.length === 0 ? <Notice tone="good">{res.valid} row{res.valid === 1 ? '' : 's'} ready to import. Nothing has been saved yet.</Notice> : (
              <Notice tone="bad">
                <strong>{res.errors.length} problem{res.errors.length === 1 ? '' : 's'} — fix the file and check again.</strong>
                <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>{res.errors.slice(0, 15).map((x, i) => <li key={i}>{x.row ? `Row ${x.row}: ` : ''}{x.message}</li>)}{res.errors.length > 15 && <li>…and {res.errors.length - 15} more</li>}</ul>
              </Notice>
            )}
            {res.summary && <div className="small">Debit AED {aed(res.summary.debit)} · Credit AED {aed(res.summary.credit)} · {res.summary.accounts} accounts</div>}
            {res.preview && res.preview.length > 0 && (
              <Table dense rows={res.preview} rowKey={(_, i) => String(i)} cols={Object.keys(res.preview[0]).map((k) => ({ key: k, header: k, render: (r: any) => String(r[k] ?? '') }))} />
            )}
          </>
        )}
        {res && !res.dryRun && <Notice tone="good">Imported {res.created ?? res.summary?.accounts} row(s).</Notice>}
      </div>
    </Card>
  );
}

export function Imports() {
  const { can } = useSession();
  const { reload } = useLookups();
  const [asOf, setAsOf] = useState(todayStr());
  return (
    <div className="col gap-24">
      <Notice>Files can be CSV or Excel (.xlsx), up to 5 MB and 5,000 rows. Use "Check file" first — it shows every problem without saving anything.</Notice>
      {can('import.run') && <WorkbookImport />}
      <ImportCard
        title="Customers and suppliers" endpoint="/api/import/parties" templateName="parties-template.csv" onDone={() => void reload('parties')}
        text="One row per party. Columns: name (required), type (customer, supplier or both), trn (15 digits), email, phone, address, terms (payment days)."
        template={[['name', 'type', 'trn', 'email', 'phone', 'address', 'terms'], ['Palm Villa Owner', 'customer', '100311122200003', 'owner@example.com', '+971 50 000 0000', 'Palm Jumeirah, Dubai', 30], ['Gulf Timber Trading LLC', 'supplier', '100999888700003', '', '', 'Al Quoz, Dubai', 30]]} />
      {can('accounts.write') && (
        <ImportCard
          title="Chart of accounts" endpoint="/api/import/accounts" templateName="accounts-template.csv" onDone={() => void reload('accounts')}
          text="Adds accounts to the standard chart. Columns: code, name, type (Asset, Liability, Equity, Revenue, Expense), bank (yes for bank/cash accounts). Existing codes are not overwritten."
          template={[['code', 'name', 'type', 'bank'], ['1015', 'Savings account', 'Asset', 'yes'], ['6130', 'Subscriptions', 'Expense', '']]} />
      )}
      {can('journal.post') && (
        <ImportCard
          title="Opening balances" endpoint="/api/import/opening-balances" templateName="opening-balances-template.csv" extraQuery={`&asOf=${asOf}`} needs={!asOf ? 'Choose the date the balances are as at' : null}
          text={<span>Loads your trial balance at the cutover date as one balanced entry (once only). Columns: account (code), debit, credit, in AED.</span>}
          template={[['account', 'debit', 'credit'], ['1010', '125000.00', ''], ['1320', '40000.00', ''], ['3010', '', '165000.00']]}>
          <div className="col gap-16 mb-16">
            <Notice tone="warn"><strong>Receivable, payable and VAT accounts are not accepted here.</strong> Customer and supplier balances must come in as normal invoices and bills — dated before the cutover — so aging, statements and the VAT return stay correct. Everything else (bank, equipment, capital, loans...) goes in this file.</Notice>
            <Field label="Balances are as at" className=""><DateInput value={asOf} onChange={(e) => setAsOf(e.target.value)} style={{ maxWidth: 200 }} /></Field>
          </div>
        </ImportCard>
      )}
    </div>
  );
}
