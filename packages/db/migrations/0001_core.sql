-- Interior Books core schema. Money is bigint FILS. Every business table carries company_id.
-- Security model lives here: tenant isolation (composite FKs + RLS, fail-closed), immutable journals,
-- balanced entries enforced at commit, period locks, gapless numbering, append-only audit log.

-- gen_random_uuid() is built in from PostgreSQL 13; no extension needed.

-- ---------- identity / tenancy ----------
create table companies (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  trn text check (trn is null or trn ~ '^[0-9]{15}$'),
  base_currency text not null default 'AED',
  created_at timestamptz not null default now()
);

create table users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  password_hash text not null,
  is_active boolean not null default true,
  failed_logins int not null default 0,
  locked_until timestamptz,
  created_at timestamptz not null default now()
);

create table memberships (
  user_id uuid not null references users(id),
  company_id uuid not null references companies(id),
  role text not null check (role in ('admin','accountant','clerk','hr','viewer')),
  can_access_payroll boolean not null default false,
  primary key (user_id, company_id)
);

-- ---------- chart, tax codes, periods ----------
create table accounts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id),
  code text not null,
  name text not null,
  type text not null check (type in ('Asset','Liability','Equity','Revenue','Expense')),
  is_postable boolean not null default true,
  unique (company_id, code),
  unique (company_id, id)
);

create table tax_codes (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id),
  code text not null,
  name text not null,
  treatment text not null check (treatment in
    ('standard','zero','exempt','oos','unregistered','disbursement','reverse-charge','blocked')),
  rate_bp int not null default 0 check (rate_bp between 0 and 10000), -- 500 = 5%
  vat_box text,
  valid_from date not null default '2018-01-01',
  unique (company_id, code),
  unique (company_id, id)
);

create table fiscal_periods (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id),
  start_date date not null,
  end_date date not null,
  status text not null default 'open' check (status in ('open','locked','closed')),
  check (end_date >= start_date),
  unique (company_id, start_date)
);

-- ---------- numbering (gapless: increments roll back with the transaction) ----------
create table number_sequences (
  company_id uuid not null references companies(id),
  doc_type text not null,
  year int not null,
  last_no int not null default 0,
  primary key (company_id, doc_type, year)
);

create function next_doc_no(p_company uuid, p_type text, p_date date) returns text
language plpgsql as $$
declare y int := extract(year from p_date)::int; n int;
begin
  insert into number_sequences (company_id, doc_type, year, last_no) values (p_company, p_type, y, 1)
  on conflict (company_id, doc_type, year) do update set last_no = number_sequences.last_no + 1
  returning last_no into n;
  return p_type || '-' || y || '-' || lpad(n::text, 4, '0');
end $$;

-- ---------- journal (immutable) ----------
create table journal_entries (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id),
  voucher_no text not null,
  type text not null,
  entry_date date not null,
  narration text not null default '',
  reference text,
  reverses_id uuid,
  idempotency_key text,
  posted_by uuid references users(id),
  posted_at timestamptz not null default now(),
  unique (company_id, voucher_no),
  unique (company_id, id),
  unique (company_id, idempotency_key)
);

create table journal_lines (
  id uuid primary key default gen_random_uuid(),
  entry_id uuid not null,
  company_id uuid not null,
  account_id uuid not null,
  debit bigint not null default 0 check (debit >= 0),
  credit bigint not null default 0 check (credit >= 0),
  role text not null check (role in ('party','net','vat','bank','other')),
  narration text,
  party_id uuid,
  project_id uuid,
  vehicle_id uuid,
  tax_code_id uuid,
  tax_base bigint,
  check ((debit = 0) <> (credit = 0)),
  -- composite FKs: a line can only reference rows of ITS OWN company
  foreign key (company_id, entry_id) references journal_entries (company_id, id),
  foreign key (company_id, account_id) references accounts (company_id, id),
  foreign key (company_id, tax_code_id) references tax_codes (company_id, id)
);
create index on journal_lines (company_id, account_id);
create index on journal_lines (entry_id);

-- ---------- audit log (append-only) ----------
create table audit_log (
  id bigserial primary key,
  company_id uuid,
  user_id uuid,
  action text not null,
  entity text not null,
  entity_id text,
  before jsonb,
  after jsonb,
  at timestamptz not null default now()
);

-- ---------- triggers ----------
create function forbid_change() returns trigger language plpgsql as $$
begin
  raise exception '% on % is not allowed: records are append-only (reverse instead)', tg_op, tg_table_name
    using errcode = 'restrict_violation';
end $$;

create trigger journal_entries_immutable before update or delete on journal_entries
  for each row execute function forbid_change();
create trigger journal_lines_immutable before update or delete on journal_lines
  for each row execute function forbid_change();
create trigger audit_log_immutable before update or delete on audit_log
  for each row execute function forbid_change();

-- Posting needs an open fiscal period covering the date.
create function check_period_open() returns trigger language plpgsql as $$
declare s text;
begin
  select status into s from fiscal_periods
   where company_id = new.company_id and new.entry_date between start_date and end_date;
  if s is null then raise exception 'No fiscal period covers %', new.entry_date; end if;
  if s <> 'open' then raise exception 'Fiscal period for % is %', new.entry_date, s; end if;
  return new;
end $$;
create trigger journal_entries_period before insert on journal_entries
  for each row execute function check_period_open();

-- Debits must equal credits for the entry, checked at COMMIT (after all lines are inserted).
create function check_entry_balanced() returns trigger language plpgsql as $$
declare dr bigint; cr bigint; n int;
begin
  select coalesce(sum(debit),0), coalesce(sum(credit),0), count(*) into dr, cr, n
    from journal_lines where entry_id = new.entry_id;
  if n < 2 then raise exception 'Entry % needs at least two lines', new.entry_id; end if;
  if dr <> cr then raise exception 'Entry % is out of balance: debit % vs credit %', new.entry_id, dr, cr; end if;
  return null;
end $$;
create constraint trigger journal_lines_balanced after insert on journal_lines
  deferrable initially deferred for each row execute function check_entry_balanced();

-- Same check from the entry side, so an entry committed with NO lines is also rejected.
create function check_entry_has_lines() returns trigger language plpgsql as $$
declare dr bigint; cr bigint; n int;
begin
  select coalesce(sum(debit),0), coalesce(sum(credit),0), count(*) into dr, cr, n
    from journal_lines where entry_id = new.id;
  if n < 2 then raise exception 'Entry % needs at least two lines', new.id; end if;
  if dr <> cr then raise exception 'Entry % is out of balance: debit % vs credit %', new.id, dr, cr; end if;
  return null;
end $$;
create constraint trigger journal_entries_has_lines after insert on journal_entries
  deferrable initially deferred for each row execute function check_entry_has_lines();

-- ---------- row-level security: fail closed ----------
-- The API runs each request in a transaction with: set local app.company_id = '<uuid>'.
-- If it is unset, current_setting yields NULL/'' and NO rows match (unlike an "is null OR ..." filter).
create function current_company() returns uuid language sql stable as $$
  select nullif(current_setting('app.company_id', true), '')::uuid
$$;

do $$
declare t text;
begin
  foreach t in array array['accounts','tax_codes','fiscal_periods','number_sequences',
                           'journal_entries','journal_lines','audit_log']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy tenant_isolation on %I using (company_id = current_company()) with check (company_id = current_company())', t);
  end loop;
end $$;

-- ---------- least-privilege application role ----------
create role app_user nologin;
-- the connecting (owner) user must be able to `set local role app_user` on a managed Postgres too
grant app_user to current_user;
grant usage on schema public to app_user;
grant select, insert on all tables in schema public to app_user;
grant update, delete on accounts, tax_codes, fiscal_periods, number_sequences, users to app_user; -- journal/audit: no update/delete
grant select, insert, update on memberships to app_user;
grant usage, select on all sequences in schema public to app_user;
grant execute on all functions in schema public to app_user;
