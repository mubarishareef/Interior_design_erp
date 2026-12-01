import {
  validateDraft,
  type AccountMap,
  type PostingContext,
  type PostedVoucher,
  type VoucherDraft,
} from '@interior-books/engine';
import { unprocessable, type Ctx } from './context';

const REQUIRED_ROLES: (keyof AccountMap)[] = [
  'receivable', 'payable', 'vatOutput', 'vatInput', 'vatReverseOutput', 'vatReverseInput', 'customerAdvances',
  'disbursementClearing', 'salariesExpense', 'salariesPayable', 'eosbExpense', 'eosbProvision', 'employeeAdvances',
  'vehicleDepExpense', 'vehicleAccDep',
];

/** Load this company's chart, tax codes, account roles and periods for the posting engine. */
export async function loadPostingContext(c: Ctx): Promise<PostingContext> {
  const [accounts, taxCodes, maps, periods] = await Promise.all([
    c.q('select id, code, name, type, is_postable from accounts'),
    c.q('select id, code, name, treatment, rate_bp, vat_box from tax_codes'),
    c.q('select role, account_id from account_mappings'),
    c.q('select start_date, end_date, status from fiscal_periods'),
  ]);
  const byRole = new Map<string, string>(maps.map((m: any) => [m.role, m.accountId]));
  for (const r of REQUIRED_ROLES) {
    if (!byRole.has(r)) throw unprocessable(`Account mapping "${r}" is not set up for this company (Settings → Account roles)`);
  }
  return {
    accounts: accounts.map((a: any) => ({ id: a.id, code: a.code, name: a.name, type: a.type, isPostable: a.isPostable })),
    taxCodes: taxCodes.map((t: any) => ({ id: t.id, code: t.code, name: t.name, treatment: t.treatment, rate: t.rateBp / 10000, vatBox: t.vatBox ?? undefined })),
    map: Object.fromEntries(REQUIRED_ROLES.map((r) => [r, byRole.get(r)!])) as unknown as AccountMap,
    periods: periods.map((p: any) => ({ start: p.startDate, end: p.endDate, status: p.status })),
  };
}

export async function nextNo(c: Ctx, docType: string, date: string): Promise<string> {
  return (await c.q('select next_doc_no($1,$2,$3) as no', [c.companyId, docType, date]))[0].no;
}

export interface PostOpts {
  voucherNo: string;
  sourceType?: string;
  sourceId?: string;
  idempotencyKey?: string;
  reversesId?: string;
}

/** The single write path into the journal: engine validation first, then entry + lines in the caller's transaction. */
export async function postVoucher(c: Ctx, pc: PostingContext, draft: VoucherDraft, o: PostOpts): Promise<string> {
  validateDraft(draft, pc);
  const e = (
    await c.q(
      `insert into journal_entries (company_id, voucher_no, type, entry_date, narration, reference, reverses_id, idempotency_key, posted_by, source_type, source_id)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
      [c.companyId, o.voucherNo, draft.type, draft.date, draft.narration, draft.reference ?? null, o.reversesId ?? null, o.idempotencyKey ?? null, c.userId, o.sourceType ?? null, o.sourceId ?? null],
    )
  )[0];
  for (const l of draft.lines) {
    await c.q(
      `insert into journal_lines (entry_id, company_id, account_id, debit, credit, role, narration, party_id, project_id, vehicle_id, tax_code_id, tax_base)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [e.id, c.companyId, l.accountId, l.debit, l.credit, l.role, l.narration ?? null, l.partyId ?? null, l.projectId ?? null, l.vehicleId ?? null, l.taxCodeId ?? null, l.taxBase ?? null],
    );
  }
  return e.id;
}

/** Load a posted entry back as an engine voucher (for reversal). */
export async function loadVoucher(c: Ctx, entryId: string): Promise<PostedVoucher | null> {
  const e = (await c.q('select id, voucher_no, type, entry_date, narration, reference from journal_entries where id = $1', [entryId]))[0];
  if (!e) return null;
  const lines = await c.q(
    `select account_id, debit, credit, role, narration, party_id, project_id, vehicle_id, tax_code_id, tax_base
       from journal_lines where entry_id = $1 order by id`,
    [entryId],
  );
  return {
    voucherNo: e.voucherNo,
    type: e.type,
    date: e.entryDate,
    narration: e.narration,
    reference: e.reference ?? undefined,
    lines: lines.map((l: any) => ({
      accountId: l.accountId, debit: l.debit, credit: l.credit, role: l.role, narration: l.narration ?? undefined,
      partyId: l.partyId ?? undefined, projectId: l.projectId ?? undefined, vehicleId: l.vehicleId ?? undefined,
      taxCodeId: l.taxCodeId ?? undefined, taxBase: l.taxBase ?? undefined,
    })),
  };
}

/** Append an audit record. Call for every state change. */
export async function audit(c: Ctx, action: string, entity: string, entityId?: string | null, before?: unknown, after?: unknown) {
  await c.q(
    `insert into audit_log (company_id, user_id, user_email, action, entity, entity_id, before, after) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [c.companyId, c.userId, c.email, action, entity, entityId ?? null, before == null ? null : JSON.stringify(before), after == null ? null : JSON.stringify(after)],
  );
}

/** Today's date in Dubai (UTC+4). 	oISOString() would say yesterday between midnight and 4 am local time. */
export const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dubai' }).format(new Date());
