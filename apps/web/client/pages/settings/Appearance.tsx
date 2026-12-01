import { useRef, useState } from 'react';
import { api, useQuery } from '../../lib/api';
import { useSession } from '../../lib/session';
import { Button, Card, ErrorNote, Field, Input, Segmented, useToast } from '../../ui/kit';

const SLOTS: { kind: 'logo' | 'stamp' | 'signature'; label: string; hint: string }[] = [
  { kind: 'logo', label: 'Logo', hint: 'Top-left of every document' },
  { kind: 'stamp', label: 'Company stamp', hint: 'Bottom of tax invoices' },
  { kind: 'signature', label: 'Signature', hint: 'Next to the stamp' },
];
const MAX_BYTES = 500 * 1024;

function Slot({ kind, label, hint, present, loaded, version, editable, onChanged }: { kind: string; label: string; hint: string; present: boolean; loaded: boolean; version: number; editable: boolean; onChanged: () => void }) {
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const pick = async (file: File | undefined) => {
    if (!file) return;
    setErr(null);
    if (!/^image\/(png|jpeg)$/.test(file.type)) return setErr('Choose a PNG or JPEG picture.');
    if (file.size > MAX_BYTES) return setErr('That picture is larger than 500 KB. Save a smaller copy and try again.');
    setBusy(true);
    try { await api.upload(`/api/company/images/${kind}`, file); toast.ok(`${label} saved`); onChanged(); }
    catch (e: any) { setErr(e.message); } finally { setBusy(false); if (input.current) input.current.value = ''; }
  };
  const remove = async () => {
    setBusy(true); setErr(null);
    try { await api.del(`/api/company/images/${kind}`); toast.ok(`${label} removed`); onChanged(); }
    catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  return (
    <div className="col gap-8">
      <div><strong>{label}</strong><div className="small muted">{hint}</div></div>
      <div style={{ border: '1px solid var(--line, #e3ded3)', borderRadius: 6, minHeight: 110, display: 'grid', placeItems: 'center', padding: 8, background: '#fff' }}>
        {present
          ? <img src={`/api/company/images/${kind}?v=${version}`} alt={label} style={{ maxWidth: '100%', maxHeight: 96, objectFit: 'contain' }} />
          : <span className="small faint">{loaded ? 'Not added' : 'Loading…'}</span>}
      </div>
      {editable && (
        <div className="row" style={{ gap: 6 }}>
          <input ref={input} type="file" accept="image/png,image/jpeg" hidden onChange={(e) => void pick(e.target.files?.[0])} />
          <Button size="sm" icon="plus" loading={busy} onClick={() => input.current?.click()}>{present ? 'Replace' : 'Upload'}</Button>
          {present && <Button size="sm" variant="ghost" disabled={busy} onClick={remove}>Remove</Button>}
        </div>
      )}
      <ErrorNote error={err} />
    </div>
  );
}

/**
 * "Invoice appearance": layout, default payment mode and the three pictures. Layout and payment mode live in the company form
 * (saved with its Save button); pictures are stored the moment they are uploaded.
 */
export function InvoiceAppearance({ f, set }: { f: any; set: (p: object) => void }) {
  const { can } = useSession();
  const editable = can('company.edit');
  const [version, setVersion] = useState(() => Date.now()); // bumps after each change so the previews are not served from cache
  const imgs = useQuery<{ kind: string }[]>('/api/company/images');
  const have = new Set((imgs.data ?? []).map((i) => i.kind));
  const style: 'detailed' | 'simple' = f.invoiceStyle === 'simple' ? 'simple' : 'detailed';

  return (
    <Card>
      <h3>Invoice appearance</h3>
      <div className="small muted mb-16">How your invoices, proformas and credit notes look when printed or saved as PDF.</div>
      <div className="form-grid">
        <Field label="Layout" className="s12">
          <div className="col gap-8">
            <Segmented value={style} onChange={(v) => set({ invoiceStyle: v })} options={[{ id: 'detailed', label: 'Detailed' }, { id: 'simple', label: 'Simple' }]} />
            <div className="small muted">
              {style === 'detailed'
                ? 'Detailed: Qty, Unit price, Net, VAT %, VAT amount and Total columns for every line.'
                : 'Simple: SL NO, Description, Amount, VAT and Total Amount in one bordered box, with a "Narration" and a "Payment mode" line, the same as the paper invoices you use today.'}
            </div>
          </div>
        </Field>
        <Field label="Default payment mode" className="s12" hint="Printed as “Payment mode” on new invoices (you can change it on each invoice).">
          <Input value={f.paymentMode ?? ''} onChange={(e) => set({ paymentMode: e.target.value })} placeholder={`Cheque to ${f.legalName || f.name || 'your company'}`} maxLength={300} />
        </Field>
      </div>
      <hr className="line" />
      <div className="grid c3">
        {SLOTS.map((s) => (
          <Slot key={s.kind} {...s} present={have.has(s.kind)} loaded={!!imgs.data} version={version} editable={editable} onChanged={() => { setVersion(Date.now()); imgs.reload(); }} />
        ))}
      </div>
      <div className="small muted mt-16">PNG or JPEG, up to 500 KB each. A stamp or signature with a transparent background (PNG) prints best. Pictures are saved immediately; the layout and payment mode are saved with “Save changes”.</div>
    </Card>
  );
}
