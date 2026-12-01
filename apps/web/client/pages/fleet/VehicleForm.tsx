import { useState } from 'react';
import { useQuery } from '../../lib/api';
import { api } from '../../lib/api';
import { useLookups } from '../../lib/lookups';
import { Button, Combobox, DateInput, ErrorNote, Field, Input, Modal, MoneyInput, Select, TextArea, useToast } from '../../ui/kit';

const s = (v: unknown) => (v == null ? '' : String(v));

/** Add or edit a vehicle. `vehicle` is a row from GET /api/vehicles (or the detail). */
export function VehicleForm({ vehicle, onClose, onSaved }: { vehicle: any | null; onClose: () => void; onSaved: (id?: string) => void }) {
  const toast = useToast();
  const { projects } = useLookups();
  const emps = useQuery<{ id: string; code: string; name: string }[]>('/api/lookups/employees');
  const v = vehicle;
  const [f, setF] = useState({
    plate: s(v?.plate), emirate: s(v?.emirate), make: s(v?.make), model: s(v?.model), year: s(v?.year), chassisNo: s(v?.chassisNo), color: s(v?.color),
    status: v?.status ?? 'active', mulkiyaExpiry: s(v?.mulkiyaExpiry), insuranceCompany: s(v?.insuranceCompany), insurancePolicy: s(v?.insurancePolicy),
    insuranceExpiry: s(v?.insuranceExpiry), purchaseDate: s(v?.purchaseDate), purchaseCost: (v?.purchaseCost ?? null) as number | null,
    salvageValue: (v?.salvageValue ?? null) as number | null, openingAccumulated: (v?.openingAccumulated ?? null) as number | null, lifeMonths: s(v?.lifeMonths ?? 60), driverId: (v?.driverId ?? null) as string | null,
    projectId: (v?.projectId ?? null) as string | null, notes: s(v?.notes),
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }));

  const save = async () => {
    setErr(null);
    if (!f.plate.trim()) return setErr('Enter the plate number');
    const year = f.year.trim() ? Number(f.year) : null;
    const life = Number(f.lifeMonths);
    if (year !== null && (!Number.isInteger(year) || year < 1980 || year > 2100)) return setErr('Check the model year');
    if (!Number.isInteger(life) || life < 1) return setErr('Useful life must be a whole number of months');
    const nul = (x: string) => (x.trim() ? x.trim() : null);
    const body = {
      plate: f.plate.trim(), emirate: nul(f.emirate), make: nul(f.make), model: nul(f.model), year, chassisNo: nul(f.chassisNo), color: nul(f.color), status: f.status,
      mulkiyaExpiry: nul(f.mulkiyaExpiry), insuranceCompany: nul(f.insuranceCompany), insurancePolicy: nul(f.insurancePolicy), insuranceExpiry: nul(f.insuranceExpiry),
      purchaseDate: nul(f.purchaseDate), purchaseCost: f.purchaseCost ?? 0, salvageValue: f.salvageValue ?? 0, openingAccumulated: f.openingAccumulated ?? 0, lifeMonths: life, driverId: f.driverId, projectId: f.projectId, notes: nul(f.notes),
    };
    setBusy(true);
    try {
      if (v) { await api.put(`/api/vehicles/${v.id}`, body); toast.ok('Vehicle saved'); onSaved(v.id); }
      else { const r = await api.post<{ id: string }>('/api/vehicles', body); toast.ok('Vehicle added'); onSaved(r.id); }
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  return (
    <Modal wide title={v ? `Edit ${v.plate}` : 'Add vehicle'} onClose={onClose} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={save}>Save vehicle</Button></>}>
      <div className="col gap-16">
        <div className="form-grid">
          <Field label="Plate number" className="s4"><Input autoFocus value={f.plate} onChange={(e) => set({ plate: e.target.value })} placeholder="DXB A 12345" /></Field>
          <Field label="Emirate" className="s4"><Input value={f.emirate} onChange={(e) => set({ emirate: e.target.value })} placeholder="Dubai" /></Field>
          <Field label="Status" className="s4"><Select value={f.status} onChange={(e) => set({ status: e.target.value })}><option value="active">Active</option><option value="maintenance">In maintenance</option><option value="sold">Sold</option></Select></Field>
          <Field label="Make" className="s4"><Input value={f.make} onChange={(e) => set({ make: e.target.value })} /></Field>
          <Field label="Model" className="s4"><Input value={f.model} onChange={(e) => set({ model: e.target.value })} /></Field>
          <Field label="Year" className="s2"><Input inputMode="numeric" value={f.year} onChange={(e) => set({ year: e.target.value })} /></Field>
          <Field label="Colour" className="s2"><Input value={f.color} onChange={(e) => set({ color: e.target.value })} /></Field>
          <Field label="Chassis number" className="s6"><Input className="mono" value={f.chassisNo} onChange={(e) => set({ chassisNo: e.target.value })} /></Field>
          <Field label="Driver" className="s3">
            <Combobox value={f.driverId} allowClear onChange={(x) => set({ driverId: x })} placeholder="Nobody assigned" options={(emps.data ?? []).map((e) => ({ id: e.id, label: e.name, sub: e.code }))} />
          </Field>
          <Field label="Project" className="s3">
            <Combobox value={f.projectId} allowClear onChange={(x) => set({ projectId: x })} placeholder="None" options={projects.filter((p) => p.status === 'active').map((p) => ({ id: p.id, label: p.code, sub: p.name }))} />
          </Field>
        </div>

        <div>
          <div className="label mb-8">Registration and insurance</div>
          <div className="form-grid">
            <Field label="Mulkiya expires" className="s4"><DateInput value={f.mulkiyaExpiry} onChange={(e) => set({ mulkiyaExpiry: e.target.value })} /></Field>
            <Field label="Insurance company" className="s4"><Input value={f.insuranceCompany} onChange={(e) => set({ insuranceCompany: e.target.value })} /></Field>
            <Field label="Policy number" className="s4"><Input value={f.insurancePolicy} onChange={(e) => set({ insurancePolicy: e.target.value })} /></Field>
            <Field label="Insurance expires" className="s4"><DateInput value={f.insuranceExpiry} onChange={(e) => set({ insuranceExpiry: e.target.value })} /></Field>
          </div>
        </div>

        <div>
          <div className="label mb-8">Purchase and depreciation (AED)</div>
          <div className="form-grid">
            <Field label="Purchase date" className="s3"><DateInput value={f.purchaseDate} onChange={(e) => set({ purchaseDate: e.target.value })} /></Field>
            <Field label="Purchase cost" className="s3"><MoneyInput value={f.purchaseCost} onChange={(x) => set({ purchaseCost: x })} placeholder="0.00" /></Field>
            <Field label="Salvage value" className="s3"><MoneyInput value={f.salvageValue} onChange={(x) => set({ salvageValue: x })} placeholder="0.00" /></Field>
            <Field label="Depreciation already booked" className="s3" hint="For a vehicle bought before you started using this system"><MoneyInput value={f.openingAccumulated} onChange={(x) => set({ openingAccumulated: x })} placeholder="0.00" /></Field>
            <Field label="Useful life (months)" className="s3"><Input inputMode="numeric" value={f.lifeMonths} onChange={(e) => set({ lifeMonths: e.target.value })} /></Field>
          </div>
          <div className="small muted mt-8">Straight-line: (cost − salvage) ÷ months, posted monthly from the Vehicles page. Leave the cost empty for a vehicle that is not on your books.</div>
        </div>

        <Field label="Notes"><TextArea value={f.notes} onChange={(e) => set({ notes: e.target.value })} /></Field>
        <ErrorNote error={err} />
      </div>
    </Modal>
  );
}
