import { lineAmounts, type TaxCode as EngineTax } from '@interior-books/engine';
import { useMemo } from 'react';
import { aed } from '../lib/fmt';
import { salesTaxCodes, useLookups, type TaxCode } from '../lib/lookups';
import { Button, Combobox, Input, MoneyInput, Select } from './kit';

export interface LineVal {
  description: string;
  quantity: number;
  unitPrice: number | null;
  accountId: string | null;
  taxCodeId: string | null;
  projectId: string | null;
  vehicleId?: string | null;
}
export const blankLine = (from?: Partial<LineVal>): LineVal => ({
  description: '', quantity: 1, unitPrice: null, accountId: from?.accountId ?? null, taxCodeId: from?.taxCodeId ?? null, projectId: from?.projectId ?? null, vehicleId: null,
});

const toEngine = (t: TaxCode): EngineTax => ({ id: t.id, code: t.code, name: t.name, treatment: t.treatment as EngineTax['treatment'], rate: t.rateBp / 10000 });

/** Same arithmetic as the server (per-line VAT rounding in whole fils). The server still recomputes everything. */
export function computeTotals(lines: LineVal[], taxCodes: TaxCode[]) {
  let net = 0, vat = 0, rc = 0;
  const byCode = new Map<string, { code: string; name: string; net: number; vat: number }>();
  const amounts = lines.map((l) => {
    const t = taxCodes.find((x) => x.id === l.taxCodeId);
    if (!t || l.unitPrice === null) return { net: 0, vat: 0 };
    const a = lineAmounts({ description: l.description, quantity: l.quantity, unitPrice: l.unitPrice, accountId: l.accountId ?? '', taxCodeId: t.id }, toEngine(t));
    net += a.net; vat += a.vat;
    if (t.treatment === 'reverse-charge') rc += a.vat;
    const g = byCode.get(t.id) ?? { code: t.code, name: t.name, net: 0, vat: 0 };
    g.net += a.net; g.vat += a.vat; byCode.set(t.id, g);
    return a;
  });
  return { net, vat, rc, gross: net + vat - rc, byCode: [...byCode.values()], amounts };
}

/** The line-item grid used by sales documents (revenue accounts, sales tax codes) and purchases/expenses (expense accounts, all tax codes). */
export function LinesEditor({ lines, onChange, mode, readOnly, vehicles }: {
  lines: LineVal[]; onChange: (l: LineVal[]) => void; mode: 'sales' | 'purchase'; readOnly?: boolean; vehicles?: boolean;
}) {
  const { accounts, taxCodes, projects, vehicles: vlist } = useLookups();
  const accOpts = useMemo(
    () => accounts.filter((a) => a.isPostable && (mode === 'sales' ? a.type === 'Revenue' : a.type === 'Expense' || a.type === 'Asset')).map((a) => ({ id: a.id, label: `${a.code} · ${a.name}` })),
    [accounts, mode],
  );
  const taxList = mode === 'sales' ? salesTaxCodes(taxCodes) : taxCodes;
  const projOpts = useMemo(() => projects.filter((p) => p.status === 'active').map((p) => ({ id: p.id, label: p.code, sub: p.name })), [projects]);
  const vehOpts = useMemo(() => vlist.filter((v) => v.status !== 'sold').map((v) => ({ id: v.id, label: v.plate, sub: v.code })), [vlist]);
  const t = computeTotals(lines, taxCodes);

  const set = (i: number, patch: Partial<LineVal>) => onChange(lines.map((l, k) => (k === i ? { ...l, ...patch } : l)));
  const add = () => onChange([...lines, blankLine(lines[lines.length - 1])]);
  const del = (i: number) => onChange(lines.length > 1 ? lines.filter((_, k) => k !== i) : lines);

  return (
    <div>
      <div className="table-wrap">
        <table className="t lines">
          <thead>
            <tr>
              <th style={{ width: 30 }}>#</th><th>Description</th><th className="r" style={{ width: 70 }}>Qty</th><th className="r" style={{ width: 130 }}>Unit price</th>
              <th style={{ width: 150 }}>Tax</th><th style={{ width: 210 }}>{mode === 'sales' ? 'Revenue account' : 'Expense account'}</th><th style={{ width: 110 }}>Project</th>
              {vehicles && <th style={{ width: 120 }}>Vehicle</th>}
              <th className="r" style={{ width: 120 }}>Amount</th>{!readOnly && <th style={{ width: 36 }} />}
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i}>
                <td className="faint">{i + 1}</td>
                <td><Input value={l.description} disabled={readOnly} placeholder="What was supplied" onChange={(e) => set(i, { description: e.target.value })} /></td>
                <td><Input className="num" disabled={readOnly} inputMode="decimal" value={String(l.quantity)} onChange={(e) => { const n = Number(e.target.value); if (!Number.isNaN(n)) set(i, { quantity: n }); }} /></td>
                <td><MoneyInput value={l.unitPrice} disabled={readOnly} onChange={(v) => set(i, { unitPrice: v })} placeholder="0.00" /></td>
                <td>
                  <Select value={l.taxCodeId ?? ''} disabled={readOnly} onChange={(e) => set(i, { taxCodeId: e.target.value || null })}>
                    <option value="">Choose</option>
                    {taxList.map((x) => <option key={x.id} value={x.id}>{x.code}{x.rateBp ? ` ${x.rateBp / 100}%` : ''}</option>)}
                  </Select>
                </td>
                <td><Combobox value={l.accountId} disabled={readOnly} options={accOpts} onChange={(v) => set(i, { accountId: v })} placeholder="Account" /></td>
                <td><Combobox value={l.projectId} disabled={readOnly} options={projOpts} allowClear onChange={(v) => set(i, { projectId: v })} placeholder="None" /></td>
                {vehicles && <td><Combobox value={l.vehicleId} disabled={readOnly} options={vehOpts} allowClear onChange={(v) => set(i, { vehicleId: v })} placeholder="None" /></td>}
                <td className="r">{aed(t.amounts[i].net)}</td>
                {!readOnly && <td><Button variant="ghost" size="sm" icon="x" onClick={() => del(i)} aria-label="Remove line" disabled={lines.length === 1} /></td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!readOnly && <div className="mt-8"><Button variant="ghost" size="sm" icon="plus" onClick={add}>Add line</Button></div>}
      <div className="totals-box">
        <div className="tb-row"><span className="muted">Subtotal</span><span>{aed(t.net)}</span></div>
        {t.byCode.filter((g) => g.vat !== 0).map((g) => <div key={g.code} className="tb-row small"><span className="muted">VAT ({g.code}) on {aed(g.net)}</span><span>{aed(g.vat)}</span></div>)}
        {t.rc !== 0 && <div className="tb-row small"><span className="muted">Reverse-charge VAT (not payable to supplier)</span><span>({aed(t.rc)})</span></div>}
        <div className="tb-row grand"><span>Total</span><span>AED {aed(t.gross)}</span></div>
        {t.byCode.filter((g) => g.vat === 0).length > 0 && (
          <div className="small muted mt-8">Without VAT: {t.byCode.filter((g) => g.vat === 0).map((g) => `${g.code} ${aed(g.net)}`).join(' · ')}</div>
        )}
      </div>
    </div>
  );
}
