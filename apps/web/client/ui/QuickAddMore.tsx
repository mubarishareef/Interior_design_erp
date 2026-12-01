import { useState } from 'react';
import { VehicleForm } from '../pages/fleet/VehicleForm';
import { api } from '../lib/api';
import { customers, useLookups, type Project } from '../lib/lookups';
import { useSession } from '../lib/session';
import { Button, Combobox, ErrorNote, Field, Input, Modal, MoneyInput, Notice, useToast } from './kit';

/**
 * "Add it right here" for projects and vehicles (customers and suppliers are in QuickAddParty.tsx). Projects and vehicles are optional on a
 * document, so the empty-list message is a hint, not a warning. The full forms stay on the Projects and Vehicles pages.
 */
export function QuickAddProject({ onClose, onCreated }: { onClose: () => void; onCreated: (p: Project) => void }) {
  const { parties, reload } = useLookups();
  const toast = useToast();
  const [f, setF] = useState({ name: '', clientId: null as string | null, contractValue: null as number | null });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const save = async () => {
    setBusy(true); setErr(null);
    const body = { name: f.name.trim(), clientId: f.clientId, contractValue: f.contractValue ?? 0, status: 'active', startDate: null, endDate: null };
    try {
      const made = await api.post<{ id: string; code: string }>('/api/projects', body);
      await reload('projects');
      toast.ok(`Project ${made.code} added and selected`);
      onCreated({ id: made.id, code: made.code, name: body.name, clientId: body.clientId, clientName: parties.find((p) => p.id === body.clientId)?.name ?? null, contractValue: body.contractValue, status: 'active' });
      onClose();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <Modal title="New project" onClose={onClose} footer={<>
      <Button variant="ghost" onClick={onClose}>Cancel</Button>
      <Button variant="primary" loading={busy} disabled={!f.name.trim()} onClick={save}>Save project and use it</Button>
    </>}>
      <div className="form-grid">
        <Field label="Project name" className="s12" hint="One project per job, so you can see what each job earned and cost."><Input autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Palm Villa full fit-out" /></Field>
        <Field label="Client" className="s6"><Combobox value={f.clientId} onChange={(v) => setF({ ...f, clientId: v })} allowClear placeholder="None" options={customers(parties).filter((p) => p.isActive).map((p) => ({ id: p.id, label: p.name }))} /></Field>
        <Field label="Contract value (AED)" className="s6"><MoneyInput value={f.contractValue} onChange={(v) => setF({ ...f, contractValue: v })} placeholder="0.00" /></Field>
      </div>
      <div className="small muted mt-16">Dates and status can be set later under Projects.</div>
      <div className="mt-16"><ErrorNote error={err} /></div>
    </Modal>
  );
}

const linkStyle = { background: 'none', border: 0, padding: 0, cursor: 'pointer', textAlign: 'left', display: 'block' } as const;

/** Under a project picker. */
export function ProjectAdder({ count, onCreated }: { count: number; onCreated: (p: Project) => void }) {
  const { can } = useSession();
  const [open, setOpen] = useState(false);
  if (!can('masters.write')) return count === 0 ? <div className="small muted mt-8">No projects yet. An accountant can add one under Projects.</div> : null;
  return (
    <>
      <button type="button" className="link small mt-8" style={linkStyle} onClick={() => setOpen(true)}>
        {count === 0 ? '+ No projects yet. Add one to see what this job earns and costs (optional)' : '+ Project not in the list? Add a new project'}
      </button>
      {open && <QuickAddProject onClose={() => setOpen(false)} onCreated={onCreated} />}
    </>
  );
}

/** Next to a lines table that can tag a vehicle on each line (fuel, Salik, fines, maintenance). */
export function VehicleAdder({ count }: { count: number }) {
  const { can } = useSession();
  const { reload } = useLookups();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  if (!can('vehicles.write')) return count === 0 ? <Notice>No vehicles are registered yet. HR, an accountant or an administrator can add one under Vehicles; then you can tag costs such as fuel and Salik to it.</Notice> : null;
  return (
    <>
      <button type="button" className="link small" style={linkStyle} onClick={() => setOpen(true)}>
        {count === 0 ? '+ No vehicles registered yet. Add the vehicle first, then choose it on the line' : '+ Vehicle not in the list? Add a new vehicle'}
      </button>
      {open && <VehicleForm vehicle={null} onClose={() => setOpen(false)} onSaved={async () => { await reload('vehicles'); setOpen(false); toast.ok('Vehicle added. Choose it in the Vehicle column of the line.'); }} />}
    </>
  );
}
