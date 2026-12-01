import { PGlite } from '@electric-sql/pglite';
import { beforeAll, describe, expect, it } from 'vitest';
import { readdirSync } from 'node:fs';
import { MIGRATIONS_DIR, migrate, openPglite, type Db, type Q } from './index';

const A = '00000000-0000-0000-0000-00000000000a';
const B = '00000000-0000-0000-0000-00000000000b';
const id = (n: number) => `20000000-0000-0000-0000-${String(n).padStart(12, '0')}`;

let db: Db;

async function as<T>(company: string | null, fn: (q: Q) => Promise<T>) {
  return db.tx(async (q) => {
    await q('set local role app_user');
    if (company) await q("select set_config('app.company_id', $1, true)", [company]);
    return fn(q);
  });
}
const admin = <T>(fn: (q: Q) => Promise<T>) => db.tx(fn);

beforeAll(async () => {
  db = await openPglite();
  const applied = await migrate(db);
  // every migration file applies, once, in numeric order (listing them by name here broke each time one was added)
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  expect(applied).toEqual(files);
  expect(files.map((f) => Number(f.slice(0, 4)))).toEqual(files.map((_, i) => i + 1));
  await admin(async (q) => {
    await q(`insert into companies (id, name) values ('${A}','A'),('${B}','B')`);
    await q(`insert into users (id, email, password_hash) values ('${id(1)}','u@x.test','x')`);
    await q(`insert into accounts (id, company_id, code, name, type) values
      ('${id(10)}','${A}','4010','Rev A','Revenue'),('${id(11)}','${B}','4010','Rev B','Revenue')`);
    await q(`insert into tax_codes (id, company_id, code, name, treatment, rate_bp) values
      ('${id(20)}','${A}','SR','Std','standard',500),('${id(21)}','${B}','SR','Std','standard',500)`);
    await q(`insert into parties (id, company_id, kind, code, name) values
      ('${id(30)}','${A}','customer','C1','Cust A'),('${id(31)}','${B}','customer','C1','Cust B'),
      ('${id(32)}','${A}','supplier','S1','Supp A')`);
    await q(`insert into projects (id, company_id, code, name) values ('${id(40)}','${A}','P1','Proj A'),('${id(41)}','${B}','P1','Proj B')`);
    await q(`insert into fiscal_periods (company_id, start_date, end_date) values ('${A}','2026-01-01','2026-12-31'),('${B}','2026-01-01','2026-12-31')`);
  });
});

const newSalesDoc = (q: Q, docId: string, kind = 'TAX_INVOICE', extra = '') =>
  q(`insert into sales_docs (id, company_id, kind, doc_date, customer_id, status ${extra ? ',' + extra.split('=')[0] : ''})
     values ($1,$2,$3,'2026-10-05',$4,'draft' ${extra ? ',' + extra.split('=')[1] : ''})`, [docId, A, kind, id(30)]);

describe('migrations', () => {
  it('are idempotent: a second run applies nothing', async () => {
    expect(await migrate(db)).toEqual([]);
  });
});

describe('documents', () => {
  it('a proforma can never carry a journal entry or be "posted" (DB check)', async () => {
    await expect(
      admin((q) => q(`insert into sales_docs (company_id, kind, doc_no, doc_date, customer_id, status) values ('${A}','PROFORMA','PF-1','2026-10-05','${id(30)}','posted')`)),
    ).rejects.toThrow(/check/i);
  });

  it('draft documents can be edited and deleted; lines cascade', async () => {
    await as(A, async (q) => {
      await newSalesDoc(q, id(100));
      await q(`insert into sales_doc_lines (company_id, doc_id, line_no, description, quantity, unit_price, account_id, tax_code_id, net, vat)
               values ($1,$2,1,'Work',1,10000,$3,$4,10000,500)`, [A, id(100), id(10), id(20)]);
      await q(`update sales_docs set notes = 'edited' where id = $1`, [id(100)]);
      await q(`delete from sales_docs where id = $1`, [id(100)]);
    });
    const r = await admin((q) => q(`select count(*)::int n from sales_doc_lines where doc_id = '${id(100)}'`));
    expect(r[0].n).toBe(0);
  });

  it('a posted document is frozen: no edits to amounts, no new lines, no delete', async () => {
    // build a posted invoice with its journal entry
    await admin(async (q) => {
      await q(`insert into journal_entries (id, company_id, voucher_no, type, entry_date) values ('${id(200)}','${A}','INV-2026-0001','INV','2026-10-05')`);
      await q(`insert into accounts (id, company_id, code, name, type) values ('${id(12)}','${A}','1100','AR','Asset')`);
      await q(`insert into journal_lines (entry_id, company_id, account_id, debit, credit, role) values
        ('${id(200)}','${A}','${id(12)}',10500,0,'party'),('${id(200)}','${A}','${id(10)}',0,10500,'net')`);
      await q(`insert into sales_docs (id, company_id, kind, doc_no, doc_date, customer_id, status, entry_id, net, vat, gross)
               values ('${id(101)}','${A}','TAX_INVOICE','INV-2026-0001','2026-10-05','${id(30)}','posted','${id(200)}',10000,500,10500)`);
    });
    await expect(as(A, (q) => q(`update sales_docs set gross = 1 where id = '${id(101)}'`))).rejects.toThrow(/frozen/);
    await expect(as(A, (q) => q(`update sales_docs set customer_id = '${id(30)}', doc_date = '2026-10-06' where id = '${id(101)}'`))).rejects.toThrow(/frozen/);
    await expect(as(A, (q) => q(`delete from sales_docs where id = '${id(101)}'`))).rejects.toThrow(/cannot be deleted/);
    await expect(
      as(A, (q) => q(`insert into sales_doc_lines (company_id, doc_id, line_no, description, quantity, unit_price, account_id, tax_code_id, net, vat)
                      values ('${A}','${id(101)}',9,'x',1,1,'${id(10)}','${id(20)}',1,0)`)),
    ).rejects.toThrow(/cannot be changed/);
    // ...but it may be voided
    await as(A, (q) => q(`update sales_docs set status = 'void' where id = '${id(101)}'`));
    await expect(as(A, (q) => q(`update sales_docs set status = 'posted' where id = '${id(101)}'`))).rejects.toThrow(/void/);
  });

  it('duplicate supplier bill (same supplier + invoice number) is rejected; a voided one frees the number', async () => {
    const bill = (docId: string) =>
      as(A, (q) => q(`insert into purchase_docs (id, company_id, kind, doc_date, supplier_id, supplier_invoice_no) values ($1,$2,'BILL','2026-10-05',$3,'SUP-9')`, [docId, A, id(32)]));
    await bill(id(110));
    await expect(bill(id(111))).rejects.toThrow(/duplicate|unique/i);
    await as(A, (q) => q(`update purchase_docs set status = 'void' where id = '${id(110)}'`).catch(() => {})); // draft->void allowed
    await bill(id(112));
  });

  it('an expense must say which account paid it; a bill must name a supplier', async () => {
    await expect(as(A, (q) => q(`insert into purchase_docs (company_id, kind, doc_date) values ($1,'EXPENSE','2026-10-05')`, [A]))).rejects.toThrow(/check/i);
    await expect(as(A, (q) => q(`insert into purchase_docs (company_id, kind, doc_date) values ($1,'BILL','2026-10-05')`, [A]))).rejects.toThrow(/check/i);
  });
});

describe('tenant integrity on the new tables', () => {
  it("a document cannot point at another company's customer, project or account", async () => {
    await expect(
      as(A, (q) => q(`insert into sales_docs (company_id, kind, doc_date, customer_id) values ($1,'TAX_INVOICE','2026-10-05',$2)`, [A, id(31)])),
    ).rejects.toThrow(/foreign key|violates/i);
    await expect(
      as(A, (q) => q(`insert into sales_docs (company_id, kind, doc_date, customer_id, project_id) values ($1,'TAX_INVOICE','2026-10-05',$2,$3)`, [A, id(30), id(41)])),
    ).rejects.toThrow(/foreign key|violates/i);
  });

  it('RLS: fail closed and per-company on masters', async () => {
    expect((await as(null, (q) => q('select * from parties'))).length).toBe(0);
    expect((await as(A, (q) => q('select code from parties order by code'))).map((r) => r.code)).toEqual(['C1', 'S1']);
    expect((await as(B, (q) => q('select code from parties'))).map((r) => r.code)).toEqual(['C1']);
    await expect(as(A, (q) => q(`insert into parties (company_id, kind, code, name) values ($1,'customer','X','x')`, [B]))).rejects.toThrow(/row-level security/);
    await expect(as(A, (q) => q(`delete from parties where company_id = '${B}'`).then((r) => r))).resolves.toBeDefined(); // deletes 0 rows
    expect((await admin((q) => q(`select count(*)::int n from parties where company_id = '${B}'`)))[0].n).toBe(1);
  });

  it('a company only sees its own company row', async () => {
    expect((await as(A, (q) => q('select name from companies'))).map((r) => r.name)).toEqual(['A']);
    expect((await as(null, (q) => q('select name from companies'))).length).toBe(0);
  });

  it('the app role cannot read users, sessions or memberships, or create companies', async () => {
    await expect(as(A, (q) => q('select * from users'))).rejects.toThrow(/permission denied/);
    await expect(as(A, (q) => q('select * from sessions'))).rejects.toThrow(/permission denied/);
    await expect(as(A, (q) => q('select * from memberships'))).rejects.toThrow(/permission denied/);
    await expect(as(A, (q) => q(`insert into companies (name) values ('evil')`))).rejects.toThrow(/permission denied/);
  });

  it('security events are append-only', async () => {
    await admin((q) => q(`insert into security_events (event) values ('login_ok')`));
    await expect(admin((q) => q(`delete from security_events`))).rejects.toThrow(/append-only/);
  });
});

describe('petty cash tables', () => {
  const fundA = id(310), fundB = id(311);
  beforeAll(async () => {
    await admin(async (q) => {
      await q(`insert into accounts (id, company_id, code, name, type, is_bank) values ('${id(300)}','${A}','1030','Petty A','Asset',true),('${id(301)}','${B}','1030','Petty B','Asset',true)`);
      await q(`insert into petty_cash_funds (id, company_id, account_id, name, float_amount) values ('${fundA}','${A}','${id(300)}','Box A',300000),('${fundB}','${B}','${id(301)}','Box B',100000)`);
    });
  });

  it('is isolated per company and fails closed', async () => {
    expect((await as(null, (q) => q('select * from petty_cash_funds'))).length).toBe(0);
    expect((await as(A, (q) => q('select name from petty_cash_funds'))).map((r) => r.name)).toEqual(['Box A']);
    expect((await as(B, (q) => q('select name from petty_cash_funds'))).map((r) => r.name)).toEqual(['Box B']);
    await expect(as(A, (q) => q(`insert into petty_cash_funds (company_id, account_id, name) values ($1,$2,'x')`, [B, id(301)]))).rejects.toThrow(/row-level security/);
  });

  it("a fund cannot use another company's account, and an account has at most one fund", async () => {
    await expect(as(A, (q) => q(`insert into petty_cash_funds (company_id, account_id, name) values ($1,$2,'x')`, [A, id(301)]))).rejects.toThrow(/foreign key|violates/i);
    await expect(as(A, (q) => q(`insert into petty_cash_funds (company_id, account_id, name) values ($1,$2,'again')`, [A, id(300)]))).rejects.toThrow(/duplicate|unique/i);
  });

  it('a fund can be changed but never deleted by the application', async () => {
    await as(A, (q) => q(`update petty_cash_funds set custodian = 'Sara' where id = $1`, [fundA]));
    await expect(as(A, (q) => q(`delete from petty_cash_funds where id = $1`, [fundA]))).rejects.toThrow(/permission denied/);
  });

  it('counts are append-only: no update, no delete, no truncate; and the difference must be counted minus books', async () => {
    await as(A, (q) => q(`insert into petty_cash_counts (company_id, fund_id, count_date, book_balance, counted, difference) values ($1,$2,'2026-10-06',100000,99500,-500)`, [A, fundA]));
    await expect(as(A, (q) => q(`insert into petty_cash_counts (company_id, fund_id, count_date, book_balance, counted, difference) values ($1,$2,'2026-10-06',100000,99500,-400)`, [A, fundA]))).rejects.toThrow(/check|violates/i);
    await expect(as(A, (q) => q(`update petty_cash_counts set counted = 100000`))).rejects.toThrow(/permission denied/);
    await expect(as(A, (q) => q(`delete from petty_cash_counts`))).rejects.toThrow(/permission denied/);
    await expect(admin((q) => q(`truncate petty_cash_counts`))).rejects.toThrow(/append-only/);
    await expect(as(A, (q) => q(`insert into petty_cash_counts (company_id, fund_id, count_date, book_balance, counted, difference) values ($1,$2,'2026-10-06',0,0,0)`, [A, fundB]))).rejects.toThrow(/foreign key|violates/i); // another company's fund
    expect((await as(B, (q) => q('select * from petty_cash_counts'))).length).toBe(0);
  });
});

describe('invoice images and number formats', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  it('images are per company, one per kind, size-limited, and invisible to other companies', async () => {
    await as(A, (q) => q(`insert into company_images (company_id, kind, content_type, data, size_bytes, sha256) values ($1,'logo','image/png',$2,12,'x')`, [A, png]));
    await expect(as(A, (q) => q(`insert into company_images (company_id, kind, content_type, data, size_bytes, sha256) values ($1,'logo','image/png',$2,12,'x')`, [A, png]))).rejects.toThrow(/duplicate|unique/i);
    await expect(as(A, (q) => q(`insert into company_images (company_id, kind, content_type, data, size_bytes, sha256) values ($1,'logo','image/gif',$2,12,'x')`, [A, png]))).rejects.toThrow(/check|violates/i);
    await expect(as(A, (q) => q(`insert into company_images (company_id, kind, content_type, data, size_bytes, sha256) values ($1,'stamp','image/png',$2,600000,'x')`, [A, Buffer.alloc(600_000, 1)]))).rejects.toThrow(/check|violates/i);
    await expect(as(A, (q) => q(`insert into company_images (company_id, kind, content_type, data, size_bytes, sha256) values ($1,'logo','image/png',$2,12,'x')`, [B, png]))).rejects.toThrow(/row-level security/);
    expect((await as(B, (q) => q('select * from company_images'))).length).toBe(0);
    expect((await as(null, (q) => q('select * from company_images'))).length).toBe(0);
  });

  it('number formats are per company and kind, and fail closed', async () => {
    await as(A, (q) => q(`insert into number_formats (company_id, doc_kind, pattern) values ($1,'TAX_INVOICE','ACME/{seq}')`, [A]));
    await expect(as(A, (q) => q(`insert into number_formats (company_id, doc_kind, pattern) values ($1,'RECEIPT','X-{seq}')`, [A]))).rejects.toThrow(/check|violates/i);
    await expect(as(A, (q) => q(`insert into number_formats (company_id, doc_kind, pattern, seq_pad) values ($1,'PROFORMA','X-{seq}',9)`, [A]))).rejects.toThrow(/check|violates/i);
    await expect(as(A, (q) => q(`insert into number_formats (company_id, doc_kind, pattern) values ($1,'CREDIT_NOTE','X-{seq}')`, [B]))).rejects.toThrow(/row-level security/);
    expect((await as(B, (q) => q('select * from number_formats'))).length).toBe(0);
    expect((await as(null, (q) => q('select * from number_formats'))).length).toBe(0);
  });

  it('next_seq counts 1, 2, 3 per series and company, and year 0 is its own never-restarting series', async () => {
    const n = (company: string, type: string, year: number) => as(company, async (q) => Number((await q('select next_seq($1,$2,$3) as n', [company, type, year]))[0].n));
    expect([await n(A, 'INV', 2026), await n(A, 'INV', 2026), await n(A, 'INV', 2026)]).toEqual([1, 2, 3]);
    expect(await n(A, 'INV', 2027)).toBe(1);
    expect([await n(A, 'INV', 0), await n(A, 'INV', 0)]).toEqual([1, 2]);
    expect(await n(B, 'INV', 2026)).toBe(1); // another company has its own counter
  });
});

describe('settlements, accounts, payroll', () => {
  it('a settlement is frozen once posted (only posted -> void)', async () => {
    await admin(async (q) => {
      await q(`insert into accounts (id, company_id, code, name, type, is_bank) values ('${id(13)}','${A}','1010','Bank','Asset',true)`);
      await q(`insert into journal_entries (id, company_id, voucher_no, type, entry_date) values ('${id(201)}','${A}','RV-2026-0001','RV','2026-10-06')`);
      await q(`insert into journal_lines (entry_id, company_id, account_id, debit, credit, role) values
        ('${id(201)}','${A}','${id(13)}',5000,0,'bank'),('${id(201)}','${A}','${id(12)}',0,5000,'party')`);
      await q(`insert into settlements (id, company_id, kind, doc_no, settle_date, party_id, bank_account_id, amount, entry_id)
               values ('${id(120)}','${A}','receipt','RV-2026-0001','2026-10-06','${id(30)}','${id(13)}',5000,'${id(201)}')`);
    });
    await expect(as(A, (q) => q(`update settlements set amount = 1 where id = '${id(120)}'`))).rejects.toThrow(/frozen/);
    // two layers: the app role has no DELETE grant, and the trigger blocks even the table owner
    await expect(as(A, (q) => q(`delete from settlements where id = '${id(120)}'`))).rejects.toThrow(/permission denied/);
    await expect(admin((q) => q(`delete from settlements where id = '${id(120)}'`))).rejects.toThrow(/cannot be deleted/);
    await as(A, (q) => q(`update settlements set status = 'void' where id = '${id(120)}'`));
  });

  it('allocation must target exactly one document and come from exactly one source', async () => {
    await expect(as(A, (q) => q(`insert into allocations (company_id, settlement_id, amount) values ($1,$2,100)`, [A, id(120)]))).rejects.toThrow(/check/i);
    await as(A, (q) => q(`insert into allocations (company_id, settlement_id, sales_doc_id, amount) values ($1,$2,$3,100)`, [A, id(120), id(101)]));
  });

  it('an account with postings cannot change type or code', async () => {
    await expect(as(A, (q) => q(`update accounts set type = 'Expense' where id = '${id(10)}'`))).rejects.toThrow(/postings/);
    await as(A, (q) => q(`update accounts set name = 'Contract revenue' where id = '${id(10)}'`)); // renaming is fine
  });

  it('payroll runs are unique per period and their lines are append-only', async () => {
    await admin(async (q) => {
      await q(`insert into employees (id, company_id, code, name) values ('${id(50)}','${A}','E1','Emp')`);
      await q(`insert into payroll_runs (id, company_id, period, run_date) values ('${id(130)}','${A}','2026-10','2026-10-31')`);
      await q(`insert into payroll_lines (company_id, run_id, employee_id, basic, allowances, net) values ('${A}','${id(130)}','${id(50)}',1000,0,1000)`);
    });
    await expect(admin((q) => q(`insert into payroll_runs (company_id, period, run_date) values ('${A}','2026-10','2026-10-31')`))).rejects.toThrow(/unique|duplicate/i); // one live run per month
    await expect(as(A, (q) => q(`update payroll_lines set net = 9 where company_id = '${A}'`))).rejects.toThrow(/permission denied/);
    await expect(admin((q) => q(`update payroll_lines set net = 9 where company_id = '${A}'`))).rejects.toThrow(/append-only/);
    await expect(as(A, (q) => q(`delete from payroll_runs where id = '${id(130)}'`))).rejects.toThrow(/permission denied/);
    await expect(admin((q) => q(`delete from payroll_runs where id = '${id(130)}'`))).rejects.toThrow(/cannot be deleted/);
  });

  it('TRN must be 15 digits', async () => {
    await expect(admin((q) => q(`insert into parties (company_id, kind, code, name, trn) values ('${A}','customer','T1','t','123')`))).rejects.toThrow(/check/i);
  });
});

