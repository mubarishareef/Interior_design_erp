import { useState } from 'react';
import { api } from '../lib/api';
import { useLookups, type Party } from '../lib/lookups';
import { useSession } from '../lib/session';
import { Button, ErrorNote, Field, Input, Modal, Notice, useToast } from './kit';
import { TrnInput } from './TrnInput';

/**
 * "Add it right here": a short customer / supplier form that opens on top of the document being written, so the person never has to
 * leave the invoice (and lose what they typed) just because the customer is not in the list yet. On save the new party is chosen
 * automatically. The full form (address, active flag...) stays on the Customers / Suppliers pages.
 */
export function QuickAddParty({ kind, onClose, onCreated }: { kind: 'customer' | 'supplier'; onClose: () => void; onCreated: (p: Party) => void }) {
  const { parties, reload } = useLookups();
  const toast = useToast();
  const [f, setF] = useState({ name: '', trn: '', terms: '30', phone: '', email: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (p: Partial<typeof f>) => setF((s) => ({ ...s, ...p }));
  const word = kind === 'customer' ? 'customer' : 'supplier';
  const trnClean = f.trn.replace(/[\s-]/g, '');
  const trnBad = trnClean !== '' && !/^\d{15}$/.test(trnClean);
  const termsNum = Number(f.terms);
  const termsBad = !Number.isInteger(termsNum) || termsNum < 0 || termsNum > 365;
  // the same name may already exist: say so (and offer it) instead of creating a twin
  const norm = (s: string) => s.trim().replace(/s+/g, ' ').toLowerCase();
  const dupe = f.name.trim() ? parties.find((p) => norm(p.name) === norm(f.name)) : undefined;
  const dupeUsable = !!dupe && dupe.isActive && (kind === 'customer' ? dupe.kind !== 'supplier' : dupe.kind !== 'customer');

  const save = async () => {
    setBusy(true); setErr(null);
    const body = { kind, name: f.name.trim(), trn: trnClean || null, email: f.email.trim() || null, phone: f.phone.trim() || null, address: null, paymentTermsDays: termsNum, isActive: true };
    try {
      const made = await api.post<{ id: string; code: string }>('/api/parties', body);
      await reload('parties');
      toast.ok(`${word[0]!.toUpperCase()}${word.slice(1)} added and selected`);
      onCreated({ id: made.id, code: made.code, kind, name: body.name, trn: body.trn, email: body.email, phone: body.phone, address: null, paymentTermsDays: termsNum, isActive: true });
      onClose();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  return (
    <Modal title={`New ${word}`} onClose={onClose} footer={<>
      <Button variant="ghost" onClick={onClose}>Cancel</Button>
      <Button variant="primary" loading={busy} disabled={!f.name.trim() || trnBad || termsBad || !!dupe} onClick={save}>{`Save ${word} and use it`}</Button>
    </>}>
      {dupe && (
        <div className="mb-16"><Notice tone="warn">
          {dupeUsable ? <>A {word} named <strong>{dupe.name}</strong> already exists. <div className="mt-8"><Button variant="primary" size="sm" onClick={() => { onCreated(dupe); onClose(); }}>{`Use ${dupe.name}`}</Button></div></>
            : !dupe.isActive ? <><strong>{dupe.name}</strong> already exists but is switched off (inactive). Open {kind === 'customer' ? 'Customers' : 'Suppliers'}, edit it and tick <strong>Active</strong>, then choose it here.</>
            : <><strong>{dupe.name}</strong> already exists as a {kind === 'customer' ? 'supplier' : 'customer'}. To use it as a {word} too, open it under {kind === 'customer' ? 'Suppliers' : 'Customers'} and set Type to "{kind === 'customer' ? 'Supplier and customer' : 'Customer and supplier'}".</>}
        </Notice></div>
      )}
      <div className="form-grid">
        <Field label="Name" className="s12"><Input autoFocus value={f.name} onChange={(e) => set({ name: e.target.value })} placeholder={kind === 'customer' ? 'The company or person you are invoicing' : 'The company you buy from'} /></Field>
        <Field label="Tax registration number (TRN)" className="s7" hint={kind === 'customer' ? '15 digits. Leave empty if the customer is not VAT-registered.' : '15 digits. Leave empty if the supplier is not VAT-registered (then no VAT can be claimed on their bills).'}>
          <TrnInput value={f.trn} onChange={(v) => set({ trn: v })} />
        </Field>
        <Field label="Payment terms (days)" className="s5" error={termsBad ? 'Between 0 and 365' : null}><Input value={f.terms} onChange={(e) => set({ terms: e.target.value })} inputMode="numeric" /></Field>
        <Field label="Phone" className="s6"><Input value={f.phone} onChange={(e) => set({ phone: e.target.value })} /></Field>
        <Field label="Email" className="s6"><Input type="email" value={f.email} onChange={(e) => set({ email: e.target.value })} /></Field>
      </div>
      <div className="small muted mt-16">You can add the address and other details later under {kind === 'customer' ? 'Customers' : 'Suppliers'}.</div>
      <div className="mt-16"><ErrorNote error={err} /></div>
    </Modal>
  );
}

/**
 * Sits directly under a customer / supplier picker. When the list is empty it says so and what to do first; otherwise it offers a quiet
 * "not in the list? add it" link. People without the right to create parties are told who can.
 */
export function PartyAdder({ kind, count, onCreated }: { kind: 'customer' | 'supplier'; count: number; onCreated: (p: Party) => void }) {
  const { can } = useSession();
  const [open, setOpen] = useState(false);
  const word = kind;
  const allowed = can('masters.write');
  return (
    <>
      {count === 0 ? (
        <div className="mt-8">
          <Notice tone="warn">
            You have no {word}s yet. <strong>Create the {word} first</strong>, then it is chosen here for you.
            {allowed ? <div className="mt-8"><Button variant="primary" size="sm" icon="plus" onClick={() => setOpen(true)}>{`Add ${word}`}</Button></div> : <> Ask an accountant or administrator to add it.</>}
          </Notice>
        </div>
      ) : allowed ? (
        <button type="button" className="link small mt-8" style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer', textAlign: 'left', display: 'block' }} onClick={() => setOpen(true)}>
          + {word[0]!.toUpperCase()}{word.slice(1)} not in the list? Add a new {word}
        </button>
      ) : null}
      {open && <QuickAddParty kind={kind} onClose={() => setOpen(false)} onCreated={onCreated} />}
    </>
  );
}
