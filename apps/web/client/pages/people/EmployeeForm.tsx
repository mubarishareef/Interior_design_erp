import { useEffect, useState } from 'react';
import { api, useQuery } from '../../lib/api';
import { useLookups } from '../../lib/lookups';
import { Button, Check, Combobox, DateInput, ErrorNote, Field, Input, Modal, MoneyInput, Notice, Select, Spinner, useToast } from '../../ui/kit';

interface Props { employeeId: string | null; onClose: () => void; onSaved: (id?: string) => void }

const blank = {
  name: '', designation: '', nationality: '', joinDate: '', endDate: '', status: 'active',
  basic: null as number | null, housing: null as number | null, transport: null as number | null, otherAllowance: null as number | null,
  projectId: null as string | null, bankName: '', iban: '', emiratesId: '', passportNo: '', wpsAgentId: '',
  visaExpiry: '', eidExpiry: '', labourCardExpiry: '', passportExpiry: '', gratuityEligible: true,
  phoneUae: '', phoneHome: '',
};

/** Add or edit an employee. Sensitive numbers are shown masked; leaving one blank keeps the stored value. */
export function EmployeeForm({ employeeId, onClose, onSaved }: Props) {
  const toast = useToast();
  const { projects } = useLookups();
  const detail = useQuery<any>(employeeId ? `/api/employees/${employeeId}` : null);
  const [f, setF] = useState(blank);
  const [masked, setMasked] = useState({ iban: '', eid: '', passport: '' });
  const [loaded, setLoaded] = useState(!employeeId);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [revealing, setRevealing] = useState(false);
  const set = (p: Partial<typeof blank>) => setF((x) => ({ ...x, ...p }));

  useEffect(() => {
    const e = detail.data;
    if (!e) return;
    setF({
      ...blank, name: e.name ?? '', designation: e.designation ?? '', nationality: e.nationality ?? '', joinDate: e.joinDate ?? '', endDate: e.endDate ?? '',
      status: e.status, basic: e.basic, housing: e.housing, transport: e.transport, otherAllowance: e.otherAllowance, projectId: e.projectId ?? null,
      bankName: e.bankName ?? '', wpsAgentId: e.wpsAgentId ?? '', visaExpiry: e.visaExpiry ?? '', eidExpiry: e.eidExpiry ?? '',
      labourCardExpiry: e.labourCardExpiry ?? '', passportExpiry: e.passportExpiry ?? '', gratuityEligible: e.gratuityEligible,
      phoneUae: e.phoneUae ?? '', phoneHome: e.phoneHome ?? '',
    });
    setMasked({ iban: e.ibanMasked ?? '', eid: e.emiratesIdMasked ?? '', passport: e.passportMasked ?? '' });
    setLoaded(true);
  }, [detail.data]);

  const reveal = async () => {
    setRevealing(true); setErr(null);
    try {
      const s = await api.get<any>(`/api/employees/${employeeId}/sensitive`);
      set({ iban: s.iban ?? '', emiratesId: s.emiratesId ?? '', passportNo: s.passportNo ?? '' });
      toast.ok('Revealed. This view has been recorded in the audit log.');
    } catch (x: any) { setErr(x.message); } finally { setRevealing(false); }
  };

  const save = async () => {
    setErr(null);
    if (!f.name.trim()) return setErr('Enter the employee name');
    if (f.basic === null) return setErr('Enter the basic salary');
    setBusy(true);
    const nul = (s: string) => (s.trim() === '' ? null : s.trim());
    const body: Record<string, unknown> = {
      name: f.name.trim(), designation: nul(f.designation), nationality: nul(f.nationality), joinDate: nul(f.joinDate), endDate: nul(f.endDate), status: f.status,
      basic: f.basic, housing: f.housing ?? 0, transport: f.transport ?? 0, otherAllowance: f.otherAllowance ?? 0, projectId: f.projectId,
      bankName: nul(f.bankName), wpsAgentId: nul(f.wpsAgentId), visaExpiry: nul(f.visaExpiry), eidExpiry: nul(f.eidExpiry),
      labourCardExpiry: nul(f.labourCardExpiry), passportExpiry: nul(f.passportExpiry), gratuityEligible: f.gratuityEligible,
      phoneUae: nul(f.phoneUae), phoneHome: nul(f.phoneHome),
    };
    // blank sensitive fields are simply left out: the server then keeps the stored (encrypted) value
    if (f.iban.trim()) body.iban = f.iban.trim();
    if (f.emiratesId.trim()) body.emiratesId = f.emiratesId.trim();
    if (f.passportNo.trim()) body.passportNo = f.passportNo.trim();
    try {
      if (employeeId) { await api.put(`/api/employees/${employeeId}`, body); toast.ok('Employee saved'); onSaved(employeeId); }
      else { const r = await api.post<{ id: string }>('/api/employees', body); toast.ok('Employee added'); onSaved(r.id); }
    } catch (x: any) { setErr(x.message); } finally { setBusy(false); }
  };

  const gross = (f.basic ?? 0) + (f.housing ?? 0) + (f.transport ?? 0) + (f.otherAllowance ?? 0);

  return (
    <Modal wide title={employeeId ? 'Edit employee' : 'Add employee'} onClose={onClose} footer={<>
      <Button variant="ghost" onClick={onClose}>Cancel</Button>
      <Button variant="primary" loading={busy} onClick={save} disabled={!loaded}>Save employee</Button>
    </>}>
      {!loaded ? <Spinner /> : (
        <div className="col gap-16">
          <div className="form-grid">
            <Field label="Full name" className="s6"><Input autoFocus value={f.name} onChange={(e) => set({ name: e.target.value })} /></Field>
            <Field label="Designation" className="s6"><Input value={f.designation} onChange={(e) => set({ designation: e.target.value })} /></Field>
            <Field label="Nationality" className="s4"><Input value={f.nationality} onChange={(e) => set({ nationality: e.target.value })} /></Field>
            <Field label="Joined" className="s4"><DateInput value={f.joinDate} onChange={(e) => set({ joinDate: e.target.value })} /></Field>
            <Field label="Status" className="s4">
              <Select value={f.status} onChange={(e) => set({ status: e.target.value })}><option value="active">Active</option><option value="inactive">Inactive</option></Select>
            </Field>
            {f.status === 'inactive' && <Field label="Last working day" className="s4"><DateInput value={f.endDate} onChange={(e) => set({ endDate: e.target.value })} /></Field>}
            <Field label="UAE phone" className="s6"><Input value={f.phoneUae} maxLength={40} placeholder="05x xxx xxxx" onChange={(e) => set({ phoneUae: e.target.value })} /></Field>
            <Field label="Home-country phone" className="s6"><Input value={f.phoneHome} maxLength={40} placeholder="+91 …" onChange={(e) => set({ phoneHome: e.target.value })} /></Field>
          </div>

          <div>
            <div className="label mb-8">Monthly pay (AED)</div>
            <div className="form-grid">
              <Field label="Basic salary" className="s3"><MoneyInput value={f.basic} onChange={(v) => set({ basic: v })} placeholder="0.00" /></Field>
              <Field label="Housing" className="s3"><MoneyInput value={f.housing} onChange={(v) => set({ housing: v })} placeholder="0.00" /></Field>
              <Field label="Transport" className="s3"><MoneyInput value={f.transport} onChange={(v) => set({ transport: v })} placeholder="0.00" /></Field>
              <Field label="Other allowance" className="s3"><MoneyInput value={f.otherAllowance} onChange={(v) => set({ otherAllowance: v })} placeholder="0.00" /></Field>
            </div>
            <div className="small muted mt-8">Gross per month: <strong style={{ color: 'var(--ink)' }}>AED {(gross / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}</strong>. Payroll is always calculated from these figures.</div>
          </div>

          <div className="form-grid">
            <Field label="Default project (salary cost goes here)" className="s6">
              <Combobox value={f.projectId} allowClear onChange={(v) => set({ projectId: v })} placeholder="Overhead (no project)" options={projects.filter((p) => p.status === 'active').map((p) => ({ id: p.id, label: `${p.code} · ${p.name}` }))} />
            </Field>
            <Field label="WPS agent ID" className="s6"><Input value={f.wpsAgentId} onChange={(e) => set({ wpsAgentId: e.target.value })} /></Field>
          </div>

          <div>
            <div className="row mb-8"><div className="label grow">Bank and identity numbers</div>
              {employeeId && <Button size="sm" variant="secondary" icon="eye" loading={revealing} onClick={reveal}>Reveal stored values</Button>}
            </div>
            {employeeId && <div className="small muted mb-8">Stored encrypted. Leave a box empty to keep the current value. Revealing is recorded in the audit log with your name.</div>}
            <div className="form-grid">
              <Field label="Bank name" className="s4"><Input value={f.bankName} onChange={(e) => set({ bankName: e.target.value })} /></Field>
              <Field label="IBAN" className="s8"><Input className="mono" value={f.iban} placeholder={masked.iban || 'AE00 0000 0000 0000 0000 000'} onChange={(e) => set({ iban: e.target.value })} autoComplete="off" /></Field>
              <Field label="Emirates ID number" className="s6"><Input className="mono" value={f.emiratesId} placeholder={masked.eid || '784-0000-0000000-0'} onChange={(e) => set({ emiratesId: e.target.value })} autoComplete="off" /></Field>
              <Field label="Passport number" className="s6"><Input className="mono" value={f.passportNo} placeholder={masked.passport} onChange={(e) => set({ passportNo: e.target.value })} autoComplete="off" /></Field>
            </div>
          </div>

          <div>
            <div className="label mb-8">Document expiry dates</div>
            <div className="form-grid">
              <Field label="Residence visa" className="s3"><DateInput value={f.visaExpiry} onChange={(e) => set({ visaExpiry: e.target.value })} /></Field>
              <Field label="Emirates ID" className="s3"><DateInput value={f.eidExpiry} onChange={(e) => set({ eidExpiry: e.target.value })} /></Field>
              <Field label="Labour card" className="s3"><DateInput value={f.labourCardExpiry} onChange={(e) => set({ labourCardExpiry: e.target.value })} /></Field>
              <Field label="Passport" className="s3"><DateInput value={f.passportExpiry} onChange={(e) => set({ passportExpiry: e.target.value })} /></Field>
            </div>
          </div>

          <Check checked={f.gratuityEligible} onChange={(v) => set({ gratuityEligible: v })} label="Eligible for end-of-service gratuity (a monthly provision is booked with payroll)" />
          {!employeeId && <Notice>New employees appear in the next payroll run if they joined on or before the end of that month.</Notice>}
          <ErrorNote error={err} />
        </div>
      )}
    </Modal>
  );
}
