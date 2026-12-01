import { useState } from 'react';
import { api, useQuery } from '../../lib/api';
import { fmtDate } from '../../lib/fmt';
import { useSession } from '../../lib/session';
import { Badge, Button, Card, Check, ErrorNote, Field, Input, Loading, Modal, Notice, ReasonModal, Select, Table, useToast } from '../../ui/kit';

const ROLES = [
  { id: 'admin', label: 'Administrator', text: 'Everything: users, company settings, reopening locked periods, paying payroll, and all data.' },
  { id: 'accountant', label: 'Accountant', text: 'Customers, suppliers, chart of accounts, tax codes, locking periods; creates and posts invoices, bills, expenses, receipts, payments and journals; all reports, audit log, imports and vehicles. Sees payroll only if "payroll access" is ticked, and then can also run and pay it.' },
  { id: 'clerk', label: 'Clerk', text: 'Adds and edits customers, suppliers and projects; prepares invoices, proformas and bills as drafts but cannot post them; uploads documents; records vehicle costs as drafts. No reports.' },
  { id: 'hr', label: 'HR', text: 'Employees and payroll (can run payroll, cannot pay it), vehicles, and read-only master data. No sales, purchases or financial reports.' },
  { id: 'viewer', label: 'Viewer', text: 'Read-only access to master data, sales, purchases, reports and vehicles. No payroll data.' },
];
const roleLabel = (id: string) => ROLES.find((r) => r.id === id)?.label ?? id;

function pwHints(pw: string, email: string) {
  const name = email.split('@')[0].toLowerCase();
  return [
    { ok: pw.length >= 12, text: 'At least 12 characters' },
    { ok: new Set(pw).size >= 5, text: 'At least 5 different characters' },
    { ok: !(name.length >= 4 && pw.toLowerCase().includes(name)), text: 'Does not contain the email name' },
  ];
}

function AddModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({ email: '', displayName: '', role: 'clerk', canAccessPayroll: false, password: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }));
  const hints = pwHints(f.password, f.email);
  const save = async () => {
    setBusy(true); setErr(null);
    try {
      await api.post('/api/members', { email: f.email.trim(), displayName: f.displayName.trim() || null, role: f.role, canAccessPayroll: f.canAccessPayroll, password: f.password || undefined });
      toast.ok('User added'); onDone();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <Modal title="Add user" onClose={onClose} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!f.email} onClick={save}>Add user</Button></>}>
      <div className="col gap-16">
        <Field label="Email"><Input type="email" autoFocus value={f.email} onChange={(e) => set({ email: e.target.value })} /></Field>
        <Field label="Name"><Input value={f.displayName} onChange={(e) => set({ displayName: e.target.value })} /></Field>
        <Field label="Role" hint={ROLES.find((r) => r.id === f.role)?.text}>
          <Select value={f.role} onChange={(e) => set({ role: e.target.value })}>{ROLES.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}</Select>
        </Field>
        <Check checked={f.canAccessPayroll || f.role === 'hr' || f.role === 'admin'} disabled={f.role === 'hr' || f.role === 'admin'} onChange={(v) => set({ canAccessPayroll: v })} label="Payroll access (salaries, employee records, end-of-service)" />
        <Field label="Starting password" hint="Only needed for a brand-new user. If this email already has an account, they keep their own password and are simply added to this company.">
          <Input type="password" autoComplete="new-password" value={f.password} onChange={(e) => set({ password: e.target.value })} />
        </Field>
        {f.password && <div className="small col gap-4">{hints.map((h) => <div key={h.text} className={h.ok ? 'pos' : 'muted'}>{h.ok ? '+' : '–'} {h.text}</div>)}</div>}
        <ErrorNote error={err} />
      </div>
    </Modal>
  );
}

function EditModal({ m, onClose, onDone }: { m: any; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({ role: m.role, canAccessPayroll: m.canAccessPayroll, isActive: m.isActive });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const save = async () => {
    setBusy(true); setErr(null);
    try { await api.put(`/api/members/${m.id}`, f); toast.ok('User updated'); onDone(); }
    catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <Modal title={`Edit ${m.displayName ?? m.email}`} onClose={onClose} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={save}>Save</Button></>}>
      <div className="col gap-16">
        <Field label="Role" hint={ROLES.find((r) => r.id === f.role)?.text}><Select value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>{ROLES.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}</Select></Field>
        <Check checked={f.canAccessPayroll} onChange={(v) => setF({ ...f, canAccessPayroll: v })} label="Payroll access" />
        <Check checked={f.isActive} onChange={(v) => setF({ ...f, isActive: v })} label="Account is active (untick to block sign-in everywhere)" />
        <Notice>Saving changes to the role or payroll access signs this person out of this company straight away; they sign in again with the new access. A person who is locked out after too many wrong passwords is unlocked automatically after 15 minutes; if they cannot wait, the operator unlocks them with the reset-password command.</Notice>
        <ErrorNote error={err} />
      </div>
    </Modal>
  );
}

export function Members() {
  const toast = useToast();
  const q = useQuery<any[]>('/api/members');
  const [add, setAdd] = useState(false);
  const [edit, setEdit] = useState<any>(null);
  const [remove, setRemove] = useState<any>(null);
  const [reset, setReset] = useState<any>(null);
  const { me } = useSession();

  return (
    <div className="col gap-24">
      <Card flush>
        <div className="card-head"><h3>Users of this company</h3><Button variant="primary" icon="plus" onClick={() => setAdd(true)}>Add user</Button></div>
        <Loading q={q}>
          <Table rows={q.data ?? []} rowKey={(m) => m.id}
            cols={[
              { key: 'who', header: 'User', render: (m) => <div><div style={{ color: 'var(--ink)', fontWeight: 500 }}>{m.displayName ?? m.email}</div><div className="small muted">{m.email}</div></div> },
              { key: 'role', header: 'Role', render: (m) => <Badge tone="accent">{roleLabel(m.role)}</Badge> },
              { key: 'pay', header: 'Payroll access', render: (m) => (m.canAccessPayroll || m.role === 'hr' || m.role === 'admin' ? <Badge tone="blue">Yes</Badge> : <span className="faint">No</span>) },
              { key: 'st', header: 'Status', render: (m) => (!m.isActive ? <Badge>Inactive</Badge> : m.lockedUntil && new Date(m.lockedUntil) > new Date() ? <Badge tone="yellow">Locked until {fmtDate(m.lockedUntil)}</Badge> : <Badge tone="green">Active</Badge>) },
              { key: 'tf', header: 'Two-step', render: (m) => (m.twoFactor ? <Badge tone="green">On</Badge> : <span className="faint">Off</span>) },
              { key: 'act', header: '', align: 'r', render: (m) => <span className="row" style={{ justifyContent: 'flex-end', gap: 4 }}>{m.twoFactor && m.id !== me?.user.id && <Button size="sm" variant="ghost" onClick={() => setReset(m)}>Reset two-step</Button>}<Button size="sm" variant="ghost" onClick={() => setEdit(m)}>Edit</Button><Button size="sm" variant="ghost" onClick={() => setRemove(m)}>Remove</Button></span> },
            ]} />
        </Loading>
      </Card>

      <Card flush>
        <div className="card-head"><h3>What each role can do</h3></div>
        <Table dense rows={ROLES} rowKey={(r) => r.id} cols={[
          { key: 'label', header: 'Role', width: 150, render: (r) => <strong style={{ color: 'var(--ink)' }}>{r.label}</strong> },
          { key: 'text', header: 'Access', render: (r) => <span className="muted">{r.text}</span> },
        ]} />
      </Card>

      {add && <AddModal onClose={() => setAdd(false)} onDone={() => { setAdd(false); q.reload(); }} />}
      {edit && <EditModal m={edit} onClose={() => setEdit(null)} onDone={() => { setEdit(null); q.reload(); }} />}
      {reset && <ReasonModal title="Reset two-step sign-in" danger confirmLabel="Turn off their two-step"
        message={<span>Use this only when <strong>{reset.displayName ?? reset.email}</strong> has lost their phone <em>and</em> their recovery codes. Their two-step sign-in is switched off and they are signed out. They can sign in with their password and set it up again. Check it really is them before you do this.</span>}
        onConfirm={async () => { await api.post(`/api/members/${reset.id}/reset-2fa`); toast.ok('Two-step sign-in reset'); q.reload(); }} onClose={() => setReset(null)} />}
      {remove && <ReasonModal title="Remove user" danger confirmLabel="Remove from company"
        message={<span>Remove <strong>{remove.displayName ?? remove.email}</strong> from this company? They lose access immediately. Their past entries stay in the books.</span>}
        onConfirm={async () => { await api.del(`/api/members/${remove.id}`); toast.ok('User removed'); q.reload(); }} onClose={() => setRemove(null)} />}
    </div>
  );
}

