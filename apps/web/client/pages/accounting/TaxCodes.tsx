import { useState } from 'react';
import { api } from '../../lib/api';
import { useLookups, type TaxCode } from '../../lib/lookups';
import { useSession } from '../../lib/session';
import { Badge, Button, Card, ErrorNote, Field, Input, Modal, Notice, PageHeader, Select, Spinner, Table, useToast, type Tone } from '../../ui/kit';

const TREATMENTS: Record<string, { label: string; tone: Tone; text: string; rated?: boolean }> = {
  standard: { label: 'Standard rated', tone: 'green', rated: true, text: 'The normal 5% VAT. On sales you charge it and pay it to the FTA; on purchases you reclaim it, but only with the supplier\'s TRN and a tax invoice.' },
  zero: { label: 'Zero-rated', tone: 'blue', text: 'Taxable at 0% — for example exports. No VAT is charged, but the sale is still reported on the VAT return.' },
  exempt: { label: 'Exempt', tone: 'blue', text: 'Outside VAT by law (some financial services, residential rent). No VAT, and related costs cannot be reclaimed.' },
  oos: { label: 'Out of scope', tone: 'neutral', text: 'Not a supply at all: salaries, traffic fines, government fees. Never appears on the VAT return.' },
  unregistered: { label: 'Supplier not registered', tone: 'yellow', text: 'The supplier is below the registration threshold, so they charge no VAT. The full amount is your cost; nothing is reclaimed. If the supplier shows a TRN, do not use this.' },
  disbursement: { label: 'Disbursement', tone: 'accent', text: 'Paid or billed on a client\'s behalf at cost (for example a DEWA connection fee). Held in a clearing account — neither revenue nor expense — until it is re-billed.' },
  'reverse-charge': { label: 'Reverse charge', tone: 'blue', rated: true, text: 'Services bought from an overseas supplier. You account for the VAT yourself: it is recorded as both output and input VAT, so it usually nets to nothing.' },
  blocked: { label: 'Non-recoverable VAT', tone: 'red', rated: true, text: 'VAT that is charged but cannot be reclaimed (for example some entertainment). It is added to the cost of the expense.' },
};

function TaxModal({ tax, onClose }: { tax: TaxCode | null; onClose: () => void }) {
  const { reload } = useLookups();
  const toast = useToast();
  const [f, setF] = useState({ code: tax?.code ?? '', name: tax?.name ?? '', treatment: tax?.treatment ?? 'standard', rate: tax ? String(tax.rateBp / 100) : '5', vatBox: tax?.vatBox ?? '', vatBoxPurchase: tax?.vatBoxPurchase ?? '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const rated = !!TREATMENTS[f.treatment]?.rated;
  const save = async () => {
    setErr(null);
    if (!/^[A-Za-z0-9-]{1,12}$/.test(f.code)) return setErr('The code must be 1–12 letters, digits or dashes.');
    if (!f.name.trim()) return setErr('Enter a name.');
    const pct = Number(f.rate);
    if (rated && (Number.isNaN(pct) || pct < 0 || pct > 100)) return setErr('The rate must be between 0 and 100.');
    setBusy(true);
    try {
      const body = { code: f.code, name: f.name.trim(), treatment: f.treatment, rateBp: rated ? Math.round(pct * 100) : 0, vatBox: f.vatBox.trim() || null, vatBoxPurchase: f.vatBoxPurchase.trim() || null };
      if (tax) await api.put(`/api/tax-codes/${tax.id}`, body); else await api.post('/api/tax-codes', body);
      await reload('taxCodes'); toast.ok('Saved'); onClose();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <Modal title={tax ? `Edit ${tax.code}` : 'New tax code'} onClose={onClose} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={save}>Save</Button></>}>
      <div className="form-grid">
        <Field label="Code" className="s4"><Input autoFocus value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} /></Field>
        <Field label="Name" className="s8"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Treatment" className="s8" hint={TREATMENTS[f.treatment]?.text}>
          <Select value={f.treatment} onChange={(e) => setF({ ...f, treatment: e.target.value, rate: TREATMENTS[e.target.value]?.rated ? f.rate || '5' : '0' })}>
            {Object.entries(TREATMENTS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
          </Select>
        </Field>
        <Field label="Rate %" className="s4" hint={rated ? undefined : 'Only standard, reverse-charge and non-recoverable codes carry a rate.'}><Input value={rated ? f.rate : '0'} disabled={!rated} inputMode="decimal" onChange={(e) => setF({ ...f, rate: e.target.value })} /></Field>
        <Field label="VAT 201 box — sales" className="s6" hint="Verify against the current FTA form."><Input value={f.vatBox} onChange={(e) => setF({ ...f, vatBox: e.target.value })} placeholder="e.g. 1b" /></Field>
        <Field label="VAT 201 box — purchases" className="s6"><Input value={f.vatBoxPurchase} onChange={(e) => setF({ ...f, vatBoxPurchase: e.target.value })} placeholder="e.g. 9" /></Field>
        <p className="small muted" style={{ margin: 0 }}>A change applies to documents entered from now on. Documents already posted keep the VAT they were posted with.</p>
        <ErrorNote error={err} />
      </div>
    </Modal>
  );
}

export function TaxCodes() {
  const { can } = useSession();
  const { taxCodes, ready } = useLookups();
  const [edit, setEdit] = useState<TaxCode | 'new' | null>(null);
  return (
    <div className="page">
      <PageHeader title="Tax codes" sub="How each line of an invoice or bill is treated for VAT. These drive the VAT return and the separate non-VAT reports."
        actions={can('tax.write') && <Button variant="primary" icon="plus" onClick={() => setEdit('new')}>New tax code</Button>} />
      <Notice tone="warn">VAT 201 box numbers must be verified against the current FTA VAT 201 form before filing a return. They are editable here so you can match the form exactly.</Notice>
      <Card flush className="mt-24">
        {!ready ? <Spinner /> : (
          <Table rows={taxCodes} rowKey={(t) => t.id} cols={[
            { key: 'c', header: 'Code', render: (t) => <strong className="mono">{t.code}</strong> },
            { key: 'n', header: 'Name', render: (t) => t.name },
            { key: 't', header: 'Treatment', render: (t) => <Badge tone={TREATMENTS[t.treatment]?.tone ?? 'neutral'}>{TREATMENTS[t.treatment]?.label ?? t.treatment}</Badge> },
            { key: 'r', header: 'Rate', align: 'r', render: (t) => (t.rateBp ? `${t.rateBp / 100}%` : '—') },
            { key: 'sb', header: 'Sales box', render: (t) => t.vatBox ?? <span className="faint">not reported</span> },
            { key: 'pb', header: 'Purchases box', render: (t) => t.vatBoxPurchase ?? <span className="faint">not reported</span> },
            { key: 'e', header: '', align: 'r', render: (t) => can('tax.write') && <Button size="sm" variant="ghost" icon="edit" aria-label={`Edit ${t.code}`} onClick={() => setEdit(t)} /> },
          ]} />
        )}
      </Card>
      <h2 className="display mt-32 mb-16" style={{ fontSize: 24, fontFamily: 'var(--serif)', fontWeight: 500 }}>What each treatment means</h2>
      <div className="treat-grid">
        {Object.entries(TREATMENTS).map(([k, v]) => (
          <div className="treat" key={k}><div className="t-name"><Badge tone={v.tone}>{v.label}</Badge></div><div className="muted">{v.text}</div></div>
        ))}
      </div>
      {edit && <TaxModal tax={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
    </div>
  );
}
