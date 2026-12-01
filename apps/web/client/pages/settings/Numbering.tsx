import { Fragment, useEffect, useRef, useState } from 'react';
import { api, useQuery } from '../../lib/api';
import { useSession } from '../../lib/session';
import { Badge, Button, Card, Check, ErrorNote, Field, Input, Loading, Modal, Notice, Select, useToast } from '../../ui/kit';

interface Row { kind: string; label: string; custom: boolean; pattern: string; seqPad: number; resetYearly: boolean; issued: number; nextNumber: number; example: string }

const TOKENS: { token: string; what: string }[] = [
  { token: '{seq}', what: 'the running number: 1, 2, 3 … It goes up by one for every document, with no gaps.' },
  { token: '{yyyy}', what: 'the year of the document date, e.g. 2026.' },
  { token: '{yy}', what: 'the last two digits of the year, e.g. 26.' },
  { token: '{mm}', what: 'the month of the document date, e.g. 08.' },
  { token: '{project}', what: 'the code of the project chosen on the document, e.g. 203. The document then cannot be numbered without a project.' },
];

/* ---------------------------------------------------------------- edit one format */
function EditModal({ row, onClose, onSaved }: { row: Row; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [pattern, setPattern] = useState(row.pattern); // the standard style is shown as a pattern too (e.g. INV-{yyyy}-{seq}), ready to adapt
  const [seqPad, setSeqPad] = useState(row.seqPad);
  const [resetYearly, setResetYearly] = useState(row.resetYearly);
  const [next, setNext] = useState('');
  const [preview, setPreview] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const ref = useRef<HTMLInputElement>(null);

  const nextNum = next.trim() === '' ? row.nextNumber : Number(next);

  // live preview from the server, so what you see is exactly what will be issued
  useEffect(() => {
    let live = true;
    const t = setTimeout(async () => {
      try {
        const r = await api.post('/api/company/numbering/preview', { pattern: pattern.trim(), seqPad, resetYearly, seq: Number.isInteger(nextNum) && nextNum > 0 ? nextNum : 1 });
        if (live) setPreview({ ok: true, text: r.example });
      } catch (e: any) { if (live) setPreview({ ok: false, text: e.message }); }
    }, 350);
    return () => { live = false; clearTimeout(t); };
  }, [pattern, seqPad, resetYearly, nextNum]);

  const insert = (token: string) => {
    const el = ref.current;
    const a = el?.selectionStart ?? pattern.length, b = el?.selectionEnd ?? pattern.length;
    setPattern(pattern.slice(0, a) + token + pattern.slice(b));
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(a + token.length, a + token.length); });
  };

  const save = async () => {
    setBusy(true); setErr(null);
    try {
      if (next.trim() !== '' && (!Number.isInteger(nextNum) || nextNum < 1)) throw new Error('The next number must be a whole number, 1 or more');
      await api.put(`/api/company/numbering/${row.kind}`, { pattern: pattern.trim(), seqPad, resetYearly, ...(next.trim() !== '' ? { nextNumber: nextNum } : {}) });
      toast.ok(`${row.label} numbering saved`);
      onSaved(); onClose();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const standard = async () => {
    setBusy(true); setErr(null);
    try { await api.put(`/api/company/numbering/${row.kind}`, { pattern: null }); toast.ok('Back to the standard style'); onSaved(); onClose(); }
    catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  return (
    <Modal wide title={`${row.label} numbering`} onClose={onClose} footer={<>
      {row.custom && <Button variant="ghost" onClick={standard} disabled={busy}>Use the standard style</Button>}
      <span className="grow" />
      <Button variant="ghost" onClick={onClose}>Cancel</Button>
      <Button variant="primary" loading={busy} disabled={preview ? !preview.ok : true} onClick={save}>Save format</Button>
    </>}>
      <div className="col gap-16">
        <Field label="Number format" hint="Fixed text (letters, digits and / - _ .) mixed with the tokens below.">
          <Input {...({ ref } as object)} className="mono" value={pattern} onChange={(e) => setPattern(e.target.value)} spellCheck={false} />
        </Field>
        <div className="row wrap" style={{ gap: 6 }}>
          {TOKENS.map((t) => <Button key={t.token} size="sm" onClick={() => insert(t.token)}><span className="mono">{t.token}</span></Button>)}
        </div>
        <div className="form-grid">
          <Field label="Zero padding" className="s4" hint="With 4, number 7 prints as 0007. Use 0 for no padding.">
            <Select value={seqPad} onChange={(e) => setSeqPad(Number(e.target.value))}>
              {[0, 1, 2, 3, 4, 5, 6, 7, 8].map((n) => <option key={n} value={n}>{n === 0 ? 'None' : `${n} digits`}</option>)}
            </Select>
          </Field>
          <Field label="Next number (optional)" className="s4" hint={`Cannot be lower than numbers already issued (${row.issued}). Leave empty to continue from ${row.nextNumber}.`}>
            <Input inputMode="numeric" value={next} onChange={(e) => setNext(e.target.value.replace(/\D/g, ''))} placeholder={String(row.nextNumber)} />
          </Field>
          <div className="s4" style={{ alignSelf: 'end' }}>
            <Check checked={resetYearly} onChange={setResetYearly} label="Restart the count every year" />
          </div>
        </div>
        {!resetYearly && <div className="small muted">One continuous count that never goes back to 1. The year does not have to appear in the number.</div>}
        {resetYearly && <div className="small muted">The count starts again at 1 each January, so the number must show the year ({'{yyyy}'} or {'{yy}'}), or next year would repeat old numbers.</div>}
        <div>
          <div className="small muted" style={{ marginBottom: 4 }}>The next {row.label.toLowerCase()} will be numbered</div>
          {preview?.ok ? <div className="display mono" style={{ fontSize: 22 }}>{preview.text}</div> : <Notice tone="bad">{preview ? preview.text : 'Checking…'}</Notice>}
        </div>
        <ErrorNote error={err} />
        <Card>
          <h3 style={{ marginTop: 0 }}>What the tokens mean</h3>
          <dl className="kv">{TOKENS.map((t) => <Fragment key={t.token}><dt className="mono">{t.token}</dt><dd>{t.what}</dd></Fragment>)}</dl>
        </Card>
        <Notice>Example: <span className="mono">ACME/{'{project}'}/{'{seq}'}/{'{mm}'}/{'{yy}'}</span> becomes <span className="mono">ACME/203/279/08/26</span> for project 203, running number 279, in August 2026.</Notice>
      </div>
    </Modal>
  );
}

/* ---------------------------------------------------------------- page */
export function Numbering() {
  const { can } = useSession();
  const q = useQuery<Row[]>('/api/company/numbering');
  const [edit, setEdit] = useState<Row | null>(null);
  const editable = can('company.edit');

  return (
    <div className="col gap-16">
      <Notice>
        Each company chooses how its invoice numbers look. A number is given when a tax invoice or credit note is <strong>posted</strong> (a proforma when it is created) and never changes or repeats afterwards.
        Numbers already issued keep their old style. The running number has no gaps: if a document is refused, its number is not used up.
      </Notice>
      <Loading q={q}>
        <div className="grid c3">
          {(q.data ?? []).map((r) => (
            <Card key={r.kind}>
              <div className="row" style={{ alignItems: 'baseline' }}>
                <h3 className="grow" style={{ margin: 0 }}>{r.label}</h3>
                <Badge tone={r.custom ? 'accent' : 'neutral'}>{r.custom ? 'Custom format' : 'Standard'}</Badge>
              </div>
              <dl className="kv mt-16">
                <dt>Format</dt><dd className="mono" style={{ overflowWrap: 'anywhere' }}>{r.pattern}</dd>
                <dt>Count</dt><dd>{r.resetYearly ? 'Restarts every year' : 'Never restarts'}</dd>
                <dt>Issued so far</dt><dd>{r.issued}</dd>
                <dt>Next number</dt><dd><strong className="mono" style={{ overflowWrap: 'anywhere' }}>{r.example}</strong></dd>
              </dl>
              {editable && <div className="mt-16"><Button onClick={() => setEdit(r)}>Change format</Button></div>}
            </Card>
          ))}
        </div>
      </Loading>
      {edit && <EditModal row={edit} onClose={() => setEdit(null)} onSaved={q.reload} />}
    </div>
  );
}
