import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { beforeAll, describe, expect, it } from 'vitest';

const A = '00000000-0000-0000-0000-00000000000a';
const B = '00000000-0000-0000-0000-00000000000b';
const acc = (c: string, n: string) => `00000000-0000-0000-0000-000000000${c}${n}`; // c: 1=A 2=B ; n: 01 cash, 02 revenue

let db: PGlite;

/** Run work the way the API will: as the least-privilege role, with the company set for this transaction only. */
async function asCompany<T>(company: string | null, fn: (q: (sql: string, p?: unknown[]) => Promise<any[]>) => Promise<T>) {
  return db.transaction(async (tx) => {
    await tx.exec('set local role app_user');
    if (company) await tx.query("select set_config('app.company_id', $1, true)", [company]);
    return fn(async (sql, p) => (await tx.query(sql, p)).rows as any[]);
  });
}

const entry = (q: any, company: string, no: string, date: string, id: string) =>
  q(
    `insert into journal_entries (id, company_id, voucher_no, type, entry_date) values ($1,$2,$3,'JV',$4)`,
    [id, company, no, date],
  );
const line = (q: any, company: string, entryId: string, account: string, dr: number, cr: number) =>
  q(
    `insert into journal_lines (entry_id, company_id, account_id, debit, credit, role) values ($1,$2,$3,$4,$5,'net')`,
    [entryId, company, account, dr, cr],
  );

beforeAll(async () => {
  db = new PGlite();
  // Run every migration, in order, exactly as the app does.
  for (const f of readdirSync(new URL('../migrations/', import.meta.url)).filter((x) => x.endsWith('.sql')).sort()) {
    await db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  }
  // Seed as the superuser (bypasses RLS) — this stands in for the migration/admin path.
  await db.exec(`
    insert into companies (id, name, trn) values ('${A}','Company A','100000000000001'),('${B}','Company B','100000000000002');
    insert into accounts (id, company_id, code, name, type) values
      ('${acc('1', '01')}','${A}','1010','Bank A','Asset'),('${acc('1', '02')}','${A}','4010','Revenue A','Revenue'),
      ('${acc('2', '01')}','${B}','1010','Bank B','Asset'),('${acc('2', '02')}','${B}','4010','Revenue B','Revenue');
    insert into fiscal_periods (company_id, start_date, end_date, status) values
      ('${A}','2026-09-01','2026-09-30','locked'),('${A}','2026-10-01','2026-10-31','open'),
      ('${B}','2026-10-01','2026-10-31','open');
  `);
});

describe('journal integrity', () => {
  it('accepts a balanced entry', async () => {
    await asCompany(A, async (q) => {
      await entry(q, A, 'JV-1', '2026-10-05', '10000000-0000-0000-0000-000000000001');
      await line(q, A, '10000000-0000-0000-0000-000000000001', acc('1', '01'), 10500, 0);
      await line(q, A, '10000000-0000-0000-0000-000000000001', acc('1', '02'), 0, 10500);
    });
    const r = await asCompany(A, (q) => q('select count(*)::int n from journal_lines'));
    expect(r[0].n).toBe(2);
  });

  it('rejects an unbalanced entry at commit', async () => {
    await expect(
      asCompany(A, async (q) => {
        await entry(q, A, 'JV-2', '2026-10-05', '10000000-0000-0000-0000-000000000002');
        await line(q, A, '10000000-0000-0000-0000-000000000002', acc('1', '01'), 100, 0);
        await line(q, A, '10000000-0000-0000-0000-000000000002', acc('1', '02'), 0, 99);
      }),
    ).rejects.toThrow(/out of balance/);
  });

  it('rejects an entry with no lines at all', async () => {
    await expect(
      asCompany(A, (q) => entry(q, A, 'JV-0', '2026-10-05', '10000000-0000-0000-0000-000000000000')),
    ).rejects.toThrow(/at least two lines/);
  });

  it('rejects a single-line entry and a two-sided line', async () => {
    await expect(
      asCompany(A, async (q) => {
        await entry(q, A, 'JV-3', '2026-10-05', '10000000-0000-0000-0000-000000000003');
        await line(q, A, '10000000-0000-0000-0000-000000000003', acc('1', '01'), 100, 0);
      }),
    ).rejects.toThrow(/at least two lines/);
    await expect(
      asCompany(A, async (q) => {
        await entry(q, A, 'JV-4', '2026-10-05', '10000000-0000-0000-0000-000000000004');
        await line(q, A, '10000000-0000-0000-0000-000000000004', acc('1', '01'), 100, 100);
      }),
    ).rejects.toThrow();
  });

  it('forbids UPDATE and DELETE on posted journals, even for the table owner', async () => {
    await expect(db.exec(`update journal_lines set debit = 1`)).rejects.toThrow(/append-only/);
    await expect(db.exec(`delete from journal_entries`)).rejects.toThrow(/append-only/);
    await expect(asCompany(A, (q) => q(`update journal_entries set narration = 'x'`))).rejects.toThrow();
  });

  it('rejects posting into a locked period or a date with no period', async () => {
    await expect(asCompany(A, (q) => entry(q, A, 'JV-5', '2026-09-15', '10000000-0000-0000-0000-000000000005'))).rejects.toThrow(/locked/);
    await expect(asCompany(A, (q) => entry(q, A, 'JV-6', '2027-03-01', '10000000-0000-0000-0000-000000000006'))).rejects.toThrow(/No fiscal period/);
  });

  it('refuses duplicate idempotency keys (no double posting)', async () => {
    const mk = (id: string, no: string) =>
      asCompany(A, (q) =>
        q(`insert into journal_entries (id, company_id, voucher_no, type, entry_date, idempotency_key) values ($1,$2,$3,'JV','2026-10-06','k-1')`, [id, A, no]),
      );
    // first insert alone would be unbalanced (no lines) so check the unique constraint directly
    await db.exec(`set session_replication_role = replica`); // skip the deferred balance trigger for this unit check
    await db.exec(
      `insert into journal_entries (id, company_id, voucher_no, type, entry_date, idempotency_key) values ('10000000-0000-0000-0000-0000000000a1','${A}','JV-K1','JV','2026-10-06','k-1')`,
    );
    await db.exec(`set session_replication_role = origin`);
    await expect(mk('10000000-0000-0000-0000-0000000000a2', 'JV-K2')).rejects.toThrow(/unique/i);
  });
});

describe('tenant isolation', () => {
  it('fails closed: no company set means no rows', async () => {
    const r = await asCompany(null, (q) => q('select count(*)::int n from accounts'));
    expect(r[0].n).toBe(0);
  });

  it('company A sees only its own rows; company B only its own', async () => {
    const a = await asCompany(A, (q) => q('select name from accounts order by code, name'));
    expect(a.map((x) => x.name)).toEqual(['Bank A', 'Revenue A']);
    const b = await asCompany(B, (q) => q('select name from accounts order by code, name'));
    expect(b.map((x) => x.name)).toEqual(['Bank B', 'Revenue B']);
  });

  it('cannot write a row for another company (RLS WITH CHECK)', async () => {
    await expect(
      asCompany(A, (q) => q(`insert into accounts (company_id, code, name, type) values ($1,'9999','Sneaky','Asset')`, [B])),
    ).rejects.toThrow(/row-level security/);
  });

  it("cannot point a company-A journal line at company B's account (composite FK)", async () => {
    await expect(
      asCompany(A, async (q) => {
        await entry(q, A, 'JV-7', '2026-10-07', '10000000-0000-0000-0000-000000000007');
        await line(q, A, '10000000-0000-0000-0000-000000000007', acc('2', '01'), 5, 0);
        await line(q, A, '10000000-0000-0000-0000-000000000007', acc('1', '02'), 0, 5);
      }),
    ).rejects.toThrow(/foreign key|violates/i);
  });

  it('the app role cannot change or delete the audit log or journals', async () => {
    await asCompany(A, (q) => q(`insert into audit_log (company_id, action, entity) values ($1,'test','x')`, [A]));
    await expect(asCompany(A, (q) => q('delete from audit_log'))).rejects.toThrow();
    await expect(asCompany(A, (q) => q('delete from journal_lines'))).rejects.toThrow();
  });
});

describe('numbering', () => {
  it('is sequential per company and doc type', async () => {
    const nos = await asCompany(A, async (q) => [
      (await q(`select next_doc_no($1,'INV','2026-10-05') n`, [A]))[0].n,
      (await q(`select next_doc_no($1,'INV','2026-10-06') n`, [A]))[0].n,
      (await q(`select next_doc_no($1,'PF','2026-10-06') n`, [A]))[0].n,
    ]);
    expect(nos).toEqual(['INV-2026-0001', 'INV-2026-0002', 'PF-2026-0001']);
  });

  it('is gapless: a rolled-back transaction gives its number back', async () => {
    await expect(
      asCompany(A, async (q) => {
        await q(`select next_doc_no($1,'INV','2026-10-05')`, [A]); // would be 0003
        throw new Error('abort');
      }),
    ).rejects.toThrow('abort');
    const n = await asCompany(A, async (q) => (await q(`select next_doc_no($1,'INV','2026-10-05') n`, [A]))[0].n);
    expect(n).toBe('INV-2026-0003');
  });

  it("each company has its own series", async () => {
    const n = await asCompany(B, async (q) => (await q(`select next_doc_no($1,'INV','2026-10-05') n`, [B]))[0].n);
    expect(n).toBe('INV-2026-0001');
  });
});
