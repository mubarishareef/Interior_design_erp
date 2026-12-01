import { z } from 'zod';
import { formatDocNumber, sequenceYear, usesProject, validateNumberFormat, type NumberFormat } from '@interior-books/engine';
import { conflict, parse, unprocessable, type Ctx } from '../context';
import type { Routes } from '../http';
import { audit, nextNo, today } from '../ledger';
import { isoDate, optText } from '../schemas';

export type SalesKind = 'TAX_INVOICE' | 'PROFORMA' | 'CREDIT_NOTE';
/** The built-in series keys. A custom format keeps counting in the same series, so switching style never restarts at 1 by accident. */
const KEY: Record<SalesKind, string> = { TAX_INVOICE: 'INV', PROFORMA: 'PF', CREDIT_NOTE: 'CN' };
const LABEL: Record<SalesKind, string> = { TAX_INVOICE: 'Tax invoice', PROFORMA: 'Proforma', CREDIT_NOTE: 'Credit note' };
const KINDS = ['TAX_INVOICE', 'PROFORMA', 'CREDIT_NOTE'] as const;

async function customFormat(c: Ctx, kind: SalesKind): Promise<NumberFormat | null> {
  const r = (await c.q('select pattern, seq_pad, reset_yearly from number_formats where doc_kind = $1', [kind]))[0];
  return r ? { pattern: r.pattern, seqPad: r.seqPad, resetYearly: r.resetYearly } : null;
}

/**
 * The number for a new sales document. Uses the company's custom format if it has one, otherwise the built-in INV-2026-0001 style.
 * The counter is the same row-locked, gapless counter either way. A number already used anywhere in the books is never issued again.
 */
export async function nextSalesNo(c: Ctx, kind: SalesKind, date: string, projectId?: string | null): Promise<string> {
  const f = await customFormat(c, kind);
  if (!f) return nextNo(c, KEY[kind], date);
  let projectCode: string | null = null;
  if (usesProject(f)) {
    projectCode = projectId ? (await c.q('select code from projects where id = $1', [projectId]))[0]?.code ?? null : null;
    if (!projectCode) throw unprocessable('This company numbers invoices with the project code: choose a project on the document first');
  }
  const seq = Number((await c.q('select next_seq($1,$2,$3) as n', [c.companyId, KEY[kind], sequenceYear(f, date)]))[0].n);
  const no = formatDocNumber(f, { seq, date, projectCode });
  const used = (await c.q(
    `select 1 as x from journal_entries where voucher_no = $1 union all select 1 from sales_docs where doc_no = $1 limit 1`, [no]))[0];
  if (used) throw conflict(`The number ${no} is already used in this company. Change the number format or set a higher next number in Settings → Numbering`);
  return no;
}

export function numberingRoutes(r: Routes) {
  const Fmt = z.object({ pattern: z.string().trim().min(3).max(60), seqPad: z.number().int().min(0).max(8), resetYearly: z.boolean() });

  r.get('/api/company/numbering', 'masters.read', async (c) => {
    const t = today();
    const out = [];
    for (const kind of KINDS) {
      const f = await customFormat(c, kind);
      const year = f ? sequenceYear(f, t) : Number(t.slice(0, 4));
      const last = Number((await c.q('select coalesce(max(last_no),0) as n from number_sequences where doc_type = $1 and year = $2', [KEY[kind], year]))[0].n);
      let example: string;
      try { example = f ? formatDocNumber(f, { seq: last + 1, date: t, projectCode: usesProject(f) ? 'PRJ-01' : null }) : `${KEY[kind]}-${t.slice(0, 4)}-${String(last + 1).padStart(4, '0')}`; }
      catch (e: any) { example = e.message; }
      out.push({ kind, label: LABEL[kind], custom: !!f, pattern: f?.pattern ?? `${KEY[kind]}-{yyyy}-{seq}`, seqPad: f?.seqPad ?? 4, resetYearly: f?.resetYearly ?? true, issued: last, nextNumber: last + 1, example });
    }
    return out;
  });

  const PutIn = Fmt.extend({ pattern: z.string().trim().max(60).nullable(), nextNumber: z.number().int().min(1).max(99_999_999).optional() }).partial({ seqPad: true, resetYearly: true });
  r.put('/api/company/numbering/:kind', 'company.edit', async (c, req) => {
    const kind = parse(z.enum(KINDS), (req.params as any).kind);
    const b = parse(PutIn, req.body);
    const before = await customFormat(c, kind);
    if (b.pattern === null || b.pattern === '') {
      await c.q('delete from number_formats where doc_kind = $1', [kind]);
      await audit(c, 'update', 'number_format', kind, before, null);
      return { ok: true, custom: false };
    }
    const f: NumberFormat = { pattern: b.pattern, seqPad: b.seqPad ?? 4, resetYearly: b.resetYearly ?? true };
    validateNumberFormat(f);
    if (b.nextNumber !== undefined) {
      const year = sequenceYear(f, today());
      const last = Number((await c.q('select coalesce(max(last_no),0) as n from number_sequences where doc_type = $1 and year = $2', [KEY[kind], year]))[0].n);
      if (b.nextNumber - 1 < last) {
        throw unprocessable(`Numbers up to ${last} have already been issued in this series, so the next number cannot be ${b.nextNumber}. Use ${last + 1} or higher`);
      }
      await c.q(
        `insert into number_sequences (company_id, doc_type, year, last_no) values ($1,$2,$3,$4)
         on conflict (company_id, doc_type, year) do update set last_no = excluded.last_no`,
        [c.companyId, KEY[kind], year, b.nextNumber - 1],
      );
    }
    await c.q(
      `insert into number_formats (company_id, doc_kind, pattern, seq_pad, reset_yearly, updated_by) values ($1,$2,$3,$4,$5,$6)
       on conflict (company_id, doc_kind) do update set pattern = excluded.pattern, seq_pad = excluded.seq_pad, reset_yearly = excluded.reset_yearly, updated_by = excluded.updated_by, updated_at = now()`,
      [c.companyId, kind, f.pattern, f.seqPad, f.resetYearly, c.userId],
    );
    await audit(c, 'update', 'number_format', kind, before, { ...f, nextNumber: b.nextNumber ?? null });
    return { ok: true, custom: true };
  });

  /** What a format would produce, without saving anything. */
  r.post('/api/company/numbering/preview', 'masters.read', async (c, req) => {
    const b = parse(Fmt.extend({ date: isoDate.optional(), seq: z.number().int().min(1).max(99_999_999).optional(), projectCode: optText(40) }), req.body);
    const f: NumberFormat = { pattern: b.pattern, seqPad: b.seqPad, resetYearly: b.resetYearly };
    validateNumberFormat(f);
    return { example: formatDocNumber(f, { seq: b.seq ?? 1, date: b.date ?? today(), projectCode: b.projectCode ?? (usesProject(f) ? 'PRJ-01' : null) }) };
  });
}
