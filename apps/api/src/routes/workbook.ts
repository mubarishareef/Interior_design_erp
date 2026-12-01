import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Db } from '@interior-books/db';
import type { Config } from '../config';
import { PostingError } from '@interior-books/engine';
import { bad, HttpError, inCompany, unprocessable, type Ctx } from '../context';
import type { Routes } from '../http';
import { audit } from '../ledger';
import { encryptField } from '../security';
import { uuid } from '../schemas';
import { MAX_UPLOAD } from './attachments';
import { readWorkbook } from './imports';
import { nextCode } from './parties';
import { assertNotPettyFund } from './petty';
import { analyzeSheet, KIND_LABEL, normPlate, type RowResult, type SheetKind } from './workbook-parse';

/**
 * Import the client's monthly Excel workbook: bills with VAT, fuel bills, bills without VAT and the employee list.
 * Two steps. PREVIEW reads everything and saves nothing: it shows what each sheet was recognised as and what is wrong with each row.
 * COMMIT saves it all in ONE transaction: either every good row is saved, or (if anything fails) nothing is.
 * Re-importing the same workbook never double-counts: each bill carries a fingerprint of its content.
 */

type Purchases = { createPurchase: (c: any, b: any) => Promise<any>; PurchaseBody: z.ZodTypeAny };
const KINDS = ['vat_bills', 'fuel', 'non_vat', 'employees'] as const;

const Options = z.object({
  sheets: z.array(z.object({ index: z.number().int().min(0).max(11), kind: z.enum(KINDS).nullable().optional(), include: z.boolean().default(true) })).max(12).default([]),
  paidFromAccountId: uuid.nullish(),
  expenseAccountId: uuid.nullish(),
  billMode: z.enum(['expense', 'bill']).default('expense'),
  nonVatTreatment: z.enum(['unregistered', 'oos', 'disbursement']).default('unregistered'),
  fuelSupplierId: uuid.nullish(),
  createMissingVehicles: z.boolean().default(false),
  postNow: z.boolean().default(true),
  skipBadRows: z.boolean().default(false),
});
type Opts = z.infer<typeof Options>;

export interface PreparedRow extends RowResult {
  duplicate: boolean;
  key?: string;
  summary: { date: string | null; text: string; amount: number; vat: number; total: number };
}
interface Prepared {
  index: number; name: string; kind: SheetKind | null; kindLabel: string | null; headerRow: number | null; hint: string | null;
  columns: Record<string, string>; unmapped: string[]; include: boolean; rows: PreparedRow[];
  counts: { ok: number; warning: number; error: number; skipped: number; duplicate: number };
  totals: { amount: number; vat: number; total: number };
}

const normName = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const fingerprint = (parts: unknown[]) => createHash('sha1').update(JSON.stringify(parts)).digest('hex').slice(0, 32);

/** Read every sheet, check every row against this company's data, and say what would happen. Saves nothing. */
async function prepare(c: Ctx, sheets: { name: string; rows: string[][] }[], o: Opts): Promise<Prepared[]> {
  const forced = new Map(o.sheets.map((s) => [s.index, s]));
  const out: Prepared[] = [];

  const vehicles = new Map<string, { id: string; projectId: string | null }>(
    (await c.q('select id, plate, project_id from vehicles')).map((v: any) => [normPlate(v.plate), { id: v.id, projectId: v.projectId }]));
  const projects = new Map<string, string>((await c.q('select id, code from projects')).map((p: any) => [String(p.code).toLowerCase(), p.id]));
  const accounts = new Map<string, { id: string; type: string; postable: boolean }>(
    (await c.q('select id, code, type, is_postable from accounts')).map((a: any) => [String(a.code).toLowerCase(), { id: a.id, type: a.type, postable: a.isPostable }]));
  const company = (await c.q('select name, legal_name from companies'))[0];
  const myNames = [company?.name, company?.legalName].filter(Boolean).map((n: string) => normName(n));
  const empNames = new Set<string>((await c.q('select name from employees')).map((e: any) => normName(e.name)));
  const canEmployees = c.perms.has('employees.write') && c.perms.has('payroll.access');
  const fuelSupplier = o.fuelSupplierId ? (await c.q('select id, trn, kind from parties where id = $1', [o.fuelSupplierId]))[0] ?? null : null;

  for (let index = 0; index < sheets.length; index++) {
    const s = sheets[index];
    const f = forced.get(index);
    const a = analyzeSheet(s.name, s.rows, f?.kind ?? undefined);
    const rows: PreparedRow[] = a.rows.map((r) => ({
      ...r, duplicate: false,
      summary: { date: r.data.date ?? null, text: r.data.description || r.data.name || r.data.vehicle || '', amount: r.data.amount ?? 0, vat: r.data.vat ?? 0, total: r.data.total ?? ((r.data.amount ?? 0) + (r.data.vat ?? 0)) },
    }));
    const err = (r: PreparedRow, m: string) => { r.messages.unshift(m); r.status = 'error'; };

    if (a.kind && a.kind !== 'employees') {
      // fingerprints: the same bill imported twice is recognised; two genuinely identical rows in one sheet get different numbers
      const seen = new Map<string, number>();
      for (const r of rows) {
        if (r.status === 'skipped') continue;
        const base = [a.kind, r.data.date, r.data.amount, r.data.vat, normName(r.data.description ?? ''), r.data.trn ?? '', normName(r.data.invoiceNo ?? ''), r.data.plate ?? ''];
        const k = fingerprint(base);
        const n = (seen.get(k) ?? 0) + 1;
        seen.set(k, n);
        r.key = `xl:${a.kind}:${k}${n > 1 ? `:${n}` : ''}`;
      }
      const keys = rows.filter((r) => r.key).map((r) => r.key!);
      if (keys.length) {
        const have = new Set<string>((await c.q('select idempotency_key from purchase_docs where idempotency_key = any($1::text[])', [keys])).map((x: any) => x.idempotencyKey));
        for (const r of rows) if (r.key && have.has(r.key)) { r.duplicate = true; r.messages.unshift('Already imported earlier: it will not be added again'); }
      }
      for (const r of rows) {
        if (r.status === 'skipped') continue;
        if (r.data.project) {
          const pid = projects.get(String(r.data.project).toLowerCase());
          if (pid) r.data.projectId = pid;
          else { r.messages.push(`Project "${r.data.project}" was not found: the bill is saved without a project`); if (r.status === 'ok') r.status = 'warning'; }
        }
        if (r.data.accountCode) {
          const ac = accounts.get(String(r.data.accountCode).toLowerCase());
          if (ac && ac.type === 'Expense' && ac.postable) r.data.accountId = ac.id;
          else err(r, `Account "${r.data.accountCode}" is not an expense account in this company`);
        }
        if (a.kind === 'fuel' && r.data.plate) {
          const v = vehicles.get(r.data.plate);
          if (v) { r.data.vehicleId = v.id; r.data.vehicleProjectId = v.projectId; }
          else if (!o.createMissingVehicles) err(r, `No vehicle with the number "${r.data.vehicle}": add it under Vehicles, or choose "Add missing vehicles"`);
          else r.data.newVehicle = true;
        }
        if (a.kind === 'fuel' && r.data.vat > 0 && r.status !== 'error') {
          if (!fuelSupplier || fuelSupplier.kind === 'customer') err(r, 'This fuel bill has VAT: choose the fuel supplier (with a VAT number) so the VAT can be claimed');
          else if (!fuelSupplier.trn) err(r, 'The fuel supplier has no VAT number saved: add it under Suppliers so the VAT can be claimed');
        }
      }
    }

    if (a.kind === 'employees') {
      const inFile = new Set<string>();
      for (const r of rows) {
        if (r.status === 'skipped') continue;
        if (!canEmployees) { err(r, 'You do not have permission to import employees (an administrator or HR user with payroll access can)'); continue; }
        const co = normName(r.data.company ?? '');
        if (co && !myNames.some((n: string) => n.includes(co) || co.includes(n))) { r.status = 'skipped'; r.messages.unshift(`Belongs to "${r.data.company}": import it while working in that company`); continue; }
        const nm = normName(r.data.name ?? '');
        if (nm && (empNames.has(nm) || inFile.has(nm))) { r.duplicate = true; r.messages.unshift('An employee with this name already exists: not added again'); }
        if (nm) inFile.add(nm);
      }
    }

    const counted = rows.filter((r) => !r.duplicate);
    const counts = {
      ok: counted.filter((r) => r.status === 'ok').length, warning: counted.filter((r) => r.status === 'warning').length,
      error: counted.filter((r) => r.status === 'error').length, skipped: counted.filter((r) => r.status === 'skipped').length,
      duplicate: rows.filter((r) => r.duplicate).length,
    };
    const live = rows.filter((r) => !r.duplicate && (r.status === 'ok' || r.status === 'warning'));
    out.push({
      index, name: s.name, kind: a.kind, kindLabel: a.kind ? KIND_LABEL[a.kind] : null, headerRow: a.headerRow, hint: a.hint, columns: a.columns, unmapped: a.unmapped,
      include: f ? f.include : a.kind !== null, rows, counts,
      totals: { amount: live.reduce((t, r) => t + (r.summary.amount || 0), 0), vat: live.reduce((t, r) => t + (r.summary.vat || 0), 0), total: live.reduce((t, r) => t + (r.summary.total || 0), 0) },
    });
  }
  return out;
}

class ImportAbort extends Error { constructor(public report: object) { super('import aborted'); } }

export function workbookRoutes(r: Routes, db: Db, cfg: Config, purchases: Purchases) {
  /** The upload is a multipart form: the workbook in "file" and the choices as JSON in "options". */
  const receive = async (req: any): Promise<{ buf: Buffer; options: Opts }> => {
    let buf: Buffer | null = null;
    let raw = '{}';
    for await (const part of req.parts()) {
      if (part.type === 'file') {
        const b: Buffer = await part.toBuffer();
        if (part.file.truncated || b.length > MAX_UPLOAD) throw Object.assign(new Error('File too large (max 5 MB)'), { statusCode: 413 });
        buf = b;
      } else if (part.fieldname === 'options') raw = String(part.value ?? '{}');
    }
    if (!buf || buf.length === 0) throw bad('Choose an Excel workbook');
    let json: unknown;
    try { json = JSON.parse(raw); } catch { throw bad('The options are not valid'); }
    const p = Options.safeParse(json);
    if (!p.success) throw bad('The import options are not valid');
    return { buf, options: p.data };
  };

  // What the browser gets back: a summary line and the messages for each row, never the raw cells (ID numbers, phone numbers).
  const payload = (sheets: Prepared[]) => sheets.map((s) => ({
    ...s, rowCount: s.rows.length, rowsShown: Math.min(600, s.rows.length),
    rows: s.rows.slice(0, 600).map(({ data: _data, key: _key, ...r }) => r),
  }));

  r.rawPost('/api/import/workbook/preview', 'import.run', async (a, req) => {
    const { buf, options } = await receive(req);
    const sheets = await readWorkbook(buf);
    return inCompany(db, a, async (c) => ({ sheets: payload(await prepare(c, sheets, options)) }));
  });

  r.rawPost('/api/import/workbook/commit', 'import.run', async (a, req) => {
    const { buf, options: o } = await receive(req);
    const sheets = await readWorkbook(buf);
    try {
      return await inCompany(db, a, async (c) => {
        const prepared = (await prepare(c, sheets, o)).filter((s) => s.kind && s.include);
        if (!prepared.length) throw unprocessable('Nothing to import: no sheet was recognised, or all were switched off');

        // ---- choices that must be valid before any row is touched ----
        const needBills = prepared.some((s) => s.kind === 'vat_bills' || s.kind === 'non_vat');
        const needFuel = prepared.some((s) => s.kind === 'fuel');
        let paidFrom: string | null = null;
        const needPaidFrom = prepared.some((s) => s.kind === 'fuel' || s.kind === 'non_vat' || (s.kind === 'vat_bills' && o.billMode === 'expense'));
        if (needPaidFrom) {
          if (!o.paidFromAccountId) throw unprocessable('Choose the bank or cash account these bills were paid from');
          const acc = (await c.q('select is_bank from accounts where id = $1', [o.paidFromAccountId]))[0];
          if (!acc?.isBank) throw unprocessable('The paid-from account must be a bank or cash account');
          await assertNotPettyFund(c, o.paidFromAccountId, 'A bulk import');
          paidFrom = o.paidFromAccountId;
        }
        let defaultAccount: string | null = null;
        if (needBills) {
          if (!o.expenseAccountId) throw unprocessable('Choose the expense account for the bills (rows with their own account code use that one)');
          const acc = (await c.q('select type, is_postable from accounts where id = $1', [o.expenseAccountId]))[0];
          if (!acc || acc.type !== 'Expense' || !acc.isPostable) throw unprocessable('The default account must be an expense account');
          defaultAccount = o.expenseAccountId;
        }
        const taxCode = async (sql: string, args: unknown[], what: string) => {
          const t = (await c.q(sql, args))[0];
          if (!t) throw unprocessable(`This company has no tax code for ${what}: add one under Settings → Tax codes`);
          return t.id as string;
        };
        const stdTax = needBills || needFuel ? await taxCode(`select id from tax_codes where treatment = 'standard' and rate_bp = 500 order by code limit 1`, [], 'standard 5% VAT') : null;
        const noVatTax = prepared.some((s) => s.kind === 'non_vat' || s.kind === 'fuel')
          ? await taxCode(`select id from tax_codes where treatment = $1 order by code limit 1`, [o.nonVatTreatment], `"${o.nonVatTreatment}"`) : null;
        let fuelAccount: string | null = null;
        let fuelSupplier: { id: string; trn: string | null } | null = null;
        if (needFuel) {
          fuelAccount = (await c.q(`select account_id from account_mappings where role = 'veh_fuel'`))[0]?.accountId ?? null;
          if (!fuelAccount) throw unprocessable('No account is set up for vehicle fuel (Settings → Account roles)');
          if (o.fuelSupplierId) {
            const p = (await c.q('select id, trn, kind from parties where id = $1', [o.fuelSupplierId]))[0];
            if (!p || p.kind === 'customer') throw unprocessable('Choose the fuel supplier from your suppliers');
            fuelSupplier = { id: p.id, trn: p.trn };
          }
        }

        // ---- rows ----
        const failed: { sheet: string; row: number; message: string }[] = [];
        const created: Record<string, number> = { vat_bills: 0, fuel: 0, non_vat: 0, employees: 0, vehicles: 0, suppliers: 0 };
        let skippedDuplicates = 0, notImported = 0;
        const supplierByTrn = new Map<string, string>();
        const vehicleByPlate = new Map<string, string>(); // vehicles created during THIS import (per request, never shared)
        let n = 0;
        // Each row runs inside a savepoint: if it fails, only that row is undone and the import carries on with the next.
        // Messages we wrote ourselves are shown as they are; anything else (a database error) gets a generic line.
        const attempt = async (sheet: string, row: number, fn: () => Promise<void>) => {
          const sp = `imp${++n}`;
          await c.q(`savepoint ${sp}`);
          try { await fn(); await c.q(`release savepoint ${sp}`); }
          catch (e: any) {
            await c.q(`rollback to savepoint ${sp}`);
            failed.push({ sheet, row, message: e instanceof HttpError || e instanceof PostingError ? e.message : 'The row could not be saved' });
          }
        };

        for (const s of prepared) {
          for (const row of s.rows) {
            if (row.duplicate) { skippedDuplicates++; continue; }
            if (row.status === 'skipped') { notImported++; continue; }
            if (row.status === 'error') { failed.push({ sheet: s.name, row: row.row, message: row.messages[0] ?? 'This row has an error' }); continue; }
            const d = row.data;
            const ref = `Excel import: ${s.name} row ${row.row}`;

            if (s.kind === 'employees') {
              await attempt(s.name, row.row, async () => {
                const id = randomUUID();
                const key = cfg.fieldKey;
                const code = await nextCode(c, 'employee', 'E');
                // The sheet has one "EID / visa expiry" column; it is stored as BOTH the visa and the Emirates ID expiry (they normally renew together).
                await c.q(
                  `insert into employees (id, company_id, code, name, designation, nationality, status, basic, housing, transport, other_allowance, eid_no_enc, passport_no_enc,
                                          visa_expiry, eid_expiry, labour_card_expiry, passport_expiry, gratuity_eligible, phone_uae, phone_home)
                   values ($1,$2,$3,$4,$5,$6,'active',0,0,0,0,$7,$8,$9,$9,$10,$11,true,$12,$13)`,
                  [id, c.companyId, code, d.name, d.designation || null, d.nationality || null, encryptField(key, d.emiratesId || null, `${id}:eid`), encryptField(key, d.passportNo || null, `${id}:passport`),
                   d.visaExpiry, d.labourCardExpiry, d.passportExpiry, d.contact || null, d.phoneHome || null],
                );
                await audit(c, 'import', 'employee', id, null, { code, name: d.name, source: ref });
                created.employees++;
              });
              continue;
            }

            await attempt(s.name, row.row, async () => {
              let body: any;
              if (s.kind === 'fuel') {
                // a vehicle added earlier in THIS import (an earlier row for the same plate) is reused, never created twice
                let vehicleId = (d.vehicleId ?? vehicleByPlate.get(d.plate)) as string | undefined;
                let projectId = (d.projectId ?? d.vehicleProjectId ?? null) as string | null;
                if (!vehicleId && d.newVehicle) {
                  vehicleId = (await c.q(
                    `insert into vehicles (company_id, code, plate, status) values ($1,$2,$3,'active') returning id`,
                    [c.companyId, await nextCode(c, 'vehicle', 'V'), d.vehicle],
                  ))[0].id;
                  created.vehicles++;
                  vehicleByPlate.set(d.plate, vehicleId!);
                }
                const withVat = d.vat > 0;
                if (withVat && !fuelSupplier?.trn) throw unprocessable('Choose a fuel supplier with a VAT number: VAT on fuel can only be claimed with the station\'s TRN');
                body = {
                  kind: 'EXPENSE', docDate: d.date, paidFromAccountId: paidFrom, supplierId: withVat ? fuelSupplier!.id : null, payee: `${d.vehicle} fuel`,
                  supplierInvoiceNo: null, projectId, reference: ref, notes: d.remarks || null, idempotencyKey: row.key, postNow: o.postNow,
                  lines: [{ description: `${d.vehicle} fuel`, quantity: 1, unitPrice: d.amount, accountId: fuelAccount, taxCodeId: withVat ? stdTax : noVatTax, vehicleId, projectId }],
                };
              } else {
                const accountId = d.accountId ?? defaultAccount;
                const withVat = s.kind === 'vat_bills';
                let supplierId: string | null = null;
                if (withVat && o.billMode === 'bill') {
                  supplierId = supplierByTrn.get(d.trn) ?? (await c.q(`select id from parties where trn = $1 and kind in ('supplier','both') order by code limit 1`, [d.trn]))[0]?.id ?? null;
                  if (!supplierId) {
                    supplierId = (await c.q(
                      `insert into parties (company_id, kind, code, name, trn) values ($1,'supplier',$2,$3,$4) returning id`,
                      [c.companyId, await nextCode(c, 'party-supplier', 'S'), d.supplier || `Supplier VAT ${d.trn}`, d.trn],
                    ))[0].id;
                    created.suppliers++;
                  }
                  supplierByTrn.set(d.trn, supplierId!);
                  if (!d.invoiceNo) throw unprocessable('An unpaid supplier bill needs the supplier invoice number');
                }
                const asBill = withVat && o.billMode === 'bill';
                body = {
                  kind: asBill ? 'BILL' : 'EXPENSE', docDate: d.date, supplierId, supplierInvoiceNo: d.invoiceNo || null, supplierTrn: withVat ? d.trn : null,
                  payee: d.supplier || (withVat ? `VAT ${d.trn}` : String(d.description).slice(0, 200)), paidFromAccountId: asBill ? null : paidFrom,
                  projectId: d.projectId ?? null, reference: ref, notes: d.remarks || null, idempotencyKey: row.key, postNow: o.postNow,
                  lines: [{ description: d.description, quantity: 1, unitPrice: d.amount, accountId, taxCodeId: withVat ? stdTax : noVatTax, projectId: d.projectId ?? null }],
                };
              }
              const res = await purchases.createPurchase(c, purchases.PurchaseBody.parse(body));
              if (res?.duplicate) { skippedDuplicates++; return; }
              created[s.kind!]++;
            });
          }
        }

        const report = { created, skippedDuplicates, notImported, failed };
        if (failed.length && !o.skipBadRows) throw new ImportAbort({ committed: false, reason: 'Some rows could not be saved, so nothing was saved. Fix them in the sheet (or choose "Import only the good rows") and try again.', ...report });
        await audit(c, 'import', 'workbook', null, null, { created, skippedDuplicates, failed: failed.length, sheets: prepared.map((s) => s.name) });
        return { committed: true, ...report, posted: o.postNow };
      });
    } catch (e) {
      if (e instanceof ImportAbort) return e.report;
      throw e;
    }
  });
}

