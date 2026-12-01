-- Modules: sessions, masters, sales/purchase documents, settlements, payroll, vehicles, attachments.
-- Same rules as 0001: bigint fils, company_id everywhere, composite FKs keep references inside one company,
-- RLS fail-closed, posted records are guarded against edits.

-- ---------- company / user extras ----------
alter table companies
  add column legal_name text,
  add column address text,
  add column phone text,
  add column email text,
  add column bank_details text,
  add column invoice_footer text,
  add column dual_control boolean not null default false; -- creator != approver for payroll/period reopen

alter table users add column display_name text;
alter table audit_log add column user_email text; -- the app role cannot read users, so the actor is recorded on the row
-- tax_codes.vat_box is the SALES box; purchases map to a different box on the VAT 201 (verify against the FTA form)
alter table tax_codes add column vat_box_purchase text;
alter table accounts add column is_bank boolean not null default false;

-- ---------- sessions & security events (no RLS: only the auth path touches these) ----------
create table sessions (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  user_id uuid not null references users(id),
  company_id uuid references companies(id),
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked boolean not null default false
);
create index on sessions (user_id);

create table security_events (
  id bigserial primary key,
  user_id uuid,
  email text,
  event text not null,
  ip text,
  detail text,
  at timestamptz not null default now()
);
create trigger security_events_immutable before update or delete on security_events
  for each row execute function forbid_change();

-- ---------- account role mapping (per company) ----------
create table account_mappings (
  company_id uuid not null references companies(id),
  role text not null,
  account_id uuid not null,
  primary key (company_id, role),
  foreign key (company_id, account_id) references accounts (company_id, id)
);

-- ---------- masters ----------
create table parties (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id),
  kind text not null check (kind in ('customer','supplier','both')),
  code text not null,
  name text not null,
  trn text check (trn is null or trn ~ '^[0-9]{15}$'),
  address text,
  email text,
  phone text,
  payment_terms_days int not null default 30 check (payment_terms_days between 0 and 365),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (company_id, code),
  unique (company_id, id)
);

create table projects (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id),
  code text not null,
  name text not null,
  client_id uuid,
  contract_value bigint not null default 0 check (contract_value >= 0),
  status text not null default 'active' check (status in ('active','completed','on_hold','cancelled')),
  start_date date,
  end_date date,
  created_at timestamptz not null default now(),
  unique (company_id, code),
  unique (company_id, id),
  foreign key (company_id, client_id) references parties (company_id, id)
);

create table employees (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id),
  code text not null,
  name text not null,
  designation text,
  nationality text,
  join_date date,
  end_date date,
  status text not null default 'active' check (status in ('active','inactive')),
  basic bigint not null default 0 check (basic >= 0),
  housing bigint not null default 0 check (housing >= 0),
  transport bigint not null default 0 check (transport >= 0),
  other_allowance bigint not null default 0 check (other_allowance >= 0),
  project_id uuid,
  bank_name text,
  iban_enc text,          -- AES-256-GCM, application-level
  eid_no_enc text,
  passport_no_enc text,
  wps_agent_id text,
  visa_expiry date,
  eid_expiry date,
  labour_card_expiry date,
  passport_expiry date,
  gratuity_eligible boolean not null default true,
  created_at timestamptz not null default now(),
  unique (company_id, code),
  unique (company_id, id),
  foreign key (company_id, project_id) references projects (company_id, id)
);

create table vehicles (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id),
  code text not null,
  plate text not null,
  emirate text,
  make text,
  model text,
  year int check (year is null or year between 1980 and 2100),
  chassis_no text,
  color text,
  status text not null default 'active' check (status in ('active','maintenance','sold')),
  mulkiya_expiry date,
  insurance_company text,
  insurance_policy text,
  insurance_expiry date,
  purchase_date date,
  purchase_cost bigint not null default 0 check (purchase_cost >= 0),
  salvage_value bigint not null default 0 check (salvage_value >= 0),
  life_months int not null default 60 check (life_months > 0),
  opening_accumulated bigint not null default 0 check (opening_accumulated >= 0), -- depreciation already booked before this system
  driver_id uuid,
  project_id uuid,
  notes text,
  created_at timestamptz not null default now(),
  unique (company_id, code),
  unique (company_id, plate),
  unique (company_id, id),
  foreign key (company_id, driver_id) references employees (company_id, id),
  foreign key (company_id, project_id) references projects (company_id, id)
);

-- journal dimensions now reference real, same-company rows
alter table journal_lines
  add foreign key (company_id, party_id) references parties (company_id, id),
  add foreign key (company_id, project_id) references projects (company_id, id),
  add foreign key (company_id, vehicle_id) references vehicles (company_id, id);
alter table journal_entries add column source_type text, add column source_id uuid;

-- ---------- sales documents (proforma / tax invoice / credit note) ----------
create table sales_docs (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id),
  kind text not null check (kind in ('PROFORMA','TAX_INVOICE','CREDIT_NOTE')),
  doc_no text,
  doc_date date not null,
  due_date date,
  supply_date date,
  customer_id uuid not null,
  project_id uuid,
  status text not null default 'draft' check (status in ('draft','sent','converted','posted','void')),
  reference text,
  notes text,
  terms text,
  converted_from_id uuid,
  converted_to_id uuid,
  original_doc_id uuid,
  entry_id uuid,
  net bigint not null default 0,
  vat bigint not null default 0,
  gross bigint not null default 0,
  created_by uuid references users(id),
  posted_by uuid references users(id),
  idempotency_key text,
  created_at timestamptz not null default now(),
  unique (company_id, doc_no),
  unique (company_id, id),
  unique (company_id, idempotency_key),
  foreign key (company_id, customer_id) references parties (company_id, id),
  foreign key (company_id, project_id) references projects (company_id, id),
  foreign key (company_id, entry_id) references journal_entries (company_id, id),
  check (status <> 'posted' or kind <> 'PROFORMA'),               -- a proforma can never be "posted"
  check (kind <> 'PROFORMA' or entry_id is null),                 -- ...and never has a journal entry
  check (status not in ('posted') or (doc_no is not null and entry_id is not null))
);
create index on sales_docs (company_id, customer_id);

create table sales_doc_lines (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id),
  doc_id uuid not null,
  line_no int not null,
  description text not null,
  quantity numeric(18,4) not null check (quantity > 0),
  unit_price bigint not null check (unit_price >= 0),
  account_id uuid not null,
  tax_code_id uuid not null,
  project_id uuid,
  net bigint not null,
  vat bigint not null,
  unique (doc_id, line_no),
  foreign key (company_id, doc_id) references sales_docs (company_id, id) on delete cascade,
  foreign key (company_id, account_id) references accounts (company_id, id),
  foreign key (company_id, tax_code_id) references tax_codes (company_id, id),
  foreign key (company_id, project_id) references projects (company_id, id)
);

-- ---------- purchase documents (bill / debit note / expense) ----------
create table purchase_docs (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id),
  kind text not null check (kind in ('BILL','DEBIT_NOTE','EXPENSE')),
  doc_no text,
  doc_date date not null,
  due_date date,
  supplier_id uuid,
  supplier_invoice_no text,
  supplier_trn text check (supplier_trn is null or supplier_trn ~ '^[0-9]{15}$'),
  payee text,
  paid_from_account_id uuid,
  project_id uuid,
  status text not null default 'draft' check (status in ('draft','posted','void')),
  reference text,
  notes text,
  original_doc_id uuid,
  entry_id uuid,
  net bigint not null default 0,
  vat bigint not null default 0,
  gross bigint not null default 0,
  created_by uuid references users(id),
  posted_by uuid references users(id),
  idempotency_key text,
  created_at timestamptz not null default now(),
  unique (company_id, doc_no),
  unique (company_id, id),
  unique (company_id, idempotency_key),
  foreign key (company_id, supplier_id) references parties (company_id, id),
  foreign key (company_id, paid_from_account_id) references accounts (company_id, id),
  foreign key (company_id, project_id) references projects (company_id, id),
  foreign key (company_id, entry_id) references journal_entries (company_id, id),
  check (kind = 'EXPENSE' or supplier_id is not null),
  check (kind <> 'EXPENSE' or paid_from_account_id is not null),
  check (status <> 'posted' or (doc_no is not null and entry_id is not null))
);
-- duplicate supplier bill detection: same supplier + same supplier invoice number (voided ones don't count)
create unique index purchase_docs_dup_bill on purchase_docs (company_id, supplier_id, supplier_invoice_no)
  where kind = 'BILL' and status <> 'void' and supplier_invoice_no is not null;

create table purchase_doc_lines (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id),
  doc_id uuid not null,
  line_no int not null,
  description text not null,
  quantity numeric(18,4) not null check (quantity > 0),
  unit_price bigint not null check (unit_price >= 0),
  account_id uuid not null,
  tax_code_id uuid not null,
  project_id uuid,
  vehicle_id uuid,
  net bigint not null,
  vat bigint not null,
  unique (doc_id, line_no),
  foreign key (company_id, doc_id) references purchase_docs (company_id, id) on delete cascade,
  foreign key (company_id, account_id) references accounts (company_id, id),
  foreign key (company_id, tax_code_id) references tax_codes (company_id, id),
  foreign key (company_id, project_id) references projects (company_id, id),
  foreign key (company_id, vehicle_id) references vehicles (company_id, id)
);

-- ---------- settlements (receipts / payments) and allocations ----------
create table settlements (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id),
  kind text not null check (kind in ('receipt','payment','refund')), -- refund = money returned to a customer against a credit note
  doc_no text not null,
  settle_date date not null,
  party_id uuid not null,
  bank_account_id uuid not null,
  amount bigint not null check (amount > 0),
  method text not null default 'bank_transfer' check (method in ('bank_transfer','cheque','cash','card')),
  reference text,
  status text not null default 'posted' check (status in ('posted','void')),
  entry_id uuid not null,
  created_by uuid references users(id),
  idempotency_key text,
  created_at timestamptz not null default now(),
  unique (company_id, doc_no),
  unique (company_id, id),
  unique (company_id, idempotency_key),
  foreign key (company_id, party_id) references parties (company_id, id),
  foreign key (company_id, bank_account_id) references accounts (company_id, id),
  foreign key (company_id, entry_id) references journal_entries (company_id, id)
);

create table allocations (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id),
  settlement_id uuid,
  credit_doc_id uuid,           -- sales credit note (customer side)
  debit_doc_id uuid,            -- purchase debit note (supplier side)
  sales_doc_id uuid,
  purchase_doc_id uuid,
  amount bigint not null check (amount > 0),
  -- the date from which this allocation counts in an 'as at' report: the later of the payment/credit date and the document date
  effective_date date not null default current_date,
  created_at timestamptz not null default now(),
  check ((sales_doc_id is not null) <> (purchase_doc_id is not null)),
  check ((settlement_id is not null)::int + (credit_doc_id is not null)::int + (debit_doc_id is not null)::int = 1),
  foreign key (company_id, settlement_id) references settlements (company_id, id),
  foreign key (company_id, credit_doc_id) references sales_docs (company_id, id),
  foreign key (company_id, debit_doc_id) references purchase_docs (company_id, id),
  foreign key (company_id, sales_doc_id) references sales_docs (company_id, id),
  foreign key (company_id, purchase_doc_id) references purchase_docs (company_id, id)
);
create index on allocations (company_id, sales_doc_id);
create index on allocations (company_id, purchase_doc_id);

-- ---------- payroll ----------
create table payroll_runs (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id),
  period text not null check (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  run_date date not null,
  status text not null default 'posted' check (status in ('posted','paid','void')),
  accrual_entry_id uuid,
  provision_entry_id uuid,
  payment_entry_id uuid,
  created_by uuid references users(id),
  paid_by uuid references users(id),
  created_at timestamptz not null default now(),
  unique (company_id, id),
  foreign key (company_id, accrual_entry_id) references journal_entries (company_id, id),
  foreign key (company_id, provision_entry_id) references journal_entries (company_id, id),
  foreign key (company_id, payment_entry_id) references journal_entries (company_id, id)
);

-- one live run per month; a voided run frees the month so it can be run again
create unique index payroll_runs_period on payroll_runs (company_id, period) where status <> 'void';

create table payroll_lines (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id),
  run_id uuid not null,
  employee_id uuid not null,
  basic bigint not null,
  allowances bigint not null,
  deductions bigint not null default 0,
  net bigint not null,
  gratuity_provision bigint not null default 0,
  project_id uuid,
  unique (run_id, employee_id),
  foreign key (company_id, run_id) references payroll_runs (company_id, id),
  foreign key (company_id, employee_id) references employees (company_id, id),
  foreign key (company_id, project_id) references projects (company_id, id)
);

-- ---------- attachments ----------
create table attachments (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id),
  entity_type text not null check (entity_type in ('purchase_doc','sales_doc','vehicle','employee','settlement')),
  entity_id uuid not null,
  filename text not null,
  content_type text not null,
  size_bytes int not null,
  sha256 text not null,
  storage_name text not null,
  uploaded_by uuid references users(id),
  created_at timestamptz not null default now()
);
create index on attachments (company_id, entity_type, entity_id);

-- ---------- guards: posted documents are frozen ----------
create function guard_sales_doc() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if old.status in ('posted','void','converted') then
      raise exception 'Sales document % is % and cannot be deleted', old.id, old.status using errcode = 'restrict_violation';
    end if;
    return old;
  end if;
  if old.status in ('void','converted') then
    raise exception 'Sales document % is % and cannot be changed', old.id, old.status using errcode = 'restrict_violation';
  end if;
  if old.status = 'posted' then
    if (new.company_id, new.kind, new.doc_no, new.doc_date, new.customer_id, new.net, new.vat, new.gross, new.entry_id, new.original_doc_id)
       is distinct from
       (old.company_id, old.kind, old.doc_no, old.doc_date, old.customer_id, old.net, old.vat, old.gross, old.entry_id, old.original_doc_id)
       or new.status not in ('posted','void') then
      raise exception 'Posted sales document % is frozen (void it with a reversal instead)', old.id using errcode = 'restrict_violation';
    end if;
  end if;
  return new;
end $$;
create trigger sales_docs_guard before update or delete on sales_docs for each row execute function guard_sales_doc();

create function guard_purchase_doc() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then
      raise exception 'Purchase document % is % and cannot be deleted', old.id, old.status using errcode = 'restrict_violation';
    end if;
    return old;
  end if;
  if old.status = 'void' then
    raise exception 'Purchase document % is void and cannot be changed', old.id using errcode = 'restrict_violation';
  end if;
  if old.status = 'posted' then
    if (new.company_id, new.kind, new.doc_no, new.doc_date, new.supplier_id, new.supplier_invoice_no, new.net, new.vat, new.gross, new.entry_id)
       is distinct from
       (old.company_id, old.kind, old.doc_no, old.doc_date, old.supplier_id, old.supplier_invoice_no, old.net, old.vat, old.gross, old.entry_id)
       or new.status not in ('posted','void') then
      raise exception 'Posted purchase document % is frozen (void it with a reversal instead)', old.id using errcode = 'restrict_violation';
    end if;
  end if;
  return new;
end $$;
create trigger purchase_docs_guard before update or delete on purchase_docs for each row execute function guard_purchase_doc();

-- Lines of a locked document can't be added, changed or removed.
create function guard_sales_lines() returns trigger language plpgsql as $$
declare s text; d uuid := coalesce(new.doc_id, old.doc_id);
begin
  select status into s from sales_docs where id = d;
  if s in ('posted','void','converted') then
    raise exception 'Lines of a % sales document cannot be changed', s using errcode = 'restrict_violation';
  end if;
  return coalesce(new, old);
end $$;
create trigger sales_lines_guard before insert or update or delete on sales_doc_lines for each row execute function guard_sales_lines();

create function guard_purchase_lines() returns trigger language plpgsql as $$
declare s text; d uuid := coalesce(new.doc_id, old.doc_id);
begin
  select status into s from purchase_docs where id = d;
  if s in ('posted','void') then
    raise exception 'Lines of a % purchase document cannot be changed', s using errcode = 'restrict_violation';
  end if;
  return coalesce(new, old);
end $$;
create trigger purchase_lines_guard before insert or update or delete on purchase_doc_lines for each row execute function guard_purchase_lines();

-- Settlements are never edited; the only change allowed is posted -> void.
create function guard_settlement() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Settlements cannot be deleted (void them with a reversal)' using errcode = 'restrict_violation';
  end if;
  if old.status = 'void' or
     (new.company_id, new.kind, new.doc_no, new.settle_date, new.party_id, new.bank_account_id, new.amount, new.entry_id)
     is distinct from
     (old.company_id, old.kind, old.doc_no, old.settle_date, old.party_id, old.bank_account_id, old.amount, old.entry_id) then
    raise exception 'Settlement % is frozen', old.id using errcode = 'restrict_violation';
  end if;
  return new;
end $$;
create trigger settlements_guard before update or delete on settlements for each row execute function guard_settlement();

-- Payroll runs: only status/payment linkage may change after posting.
create function guard_payroll() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Payroll runs cannot be deleted' using errcode = 'restrict_violation';
  end if;
  -- the accrual entry may be linked once (right after posting); after that it is fixed
  if old.status = 'void' or
     (new.company_id, new.period, new.run_date) is distinct from (old.company_id, old.period, old.run_date) or
     (old.accrual_entry_id is not null and new.accrual_entry_id is distinct from old.accrual_entry_id) then
    raise exception 'Payroll run % is frozen', old.id using errcode = 'restrict_violation';
  end if;
  return new;
end $$;
create trigger payroll_runs_guard before update or delete on payroll_runs for each row execute function guard_payroll();

create function forbid_line_change() returns trigger language plpgsql as $$
begin
  raise exception 'Payroll lines are append-only' using errcode = 'restrict_violation';
end $$;
create trigger payroll_lines_guard before update or delete on payroll_lines for each row execute function forbid_line_change();

-- An account that already has postings cannot change code or type.
create function guard_account() returns trigger language plpgsql as $$
begin
  if (new.code <> old.code or new.type <> old.type) and exists (select 1 from journal_lines where account_id = old.id) then
    raise exception 'Account % has postings; code and type cannot change', old.code using errcode = 'restrict_violation';
  end if;
  return new;
end $$;
create trigger accounts_guard before update on accounts for each row execute function guard_account();

-- ---------- RLS on every new tenant table (fail closed, same as 0001) ----------
do $$
declare t text;
begin
  foreach t in array array['account_mappings','parties','projects','employees','vehicles','sales_docs','sales_doc_lines',
                           'purchase_docs','purchase_doc_lines','settlements','allocations','payroll_runs','payroll_lines','attachments']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy tenant_isolation on %I using (company_id = current_company()) with check (company_id = current_company())', t);
  end loop;
end $$;

-- companies: a request can only see/update its own company row
alter table companies enable row level security;
alter table companies force row level security;
create policy tenant_isolation on companies using (id = current_company()) with check (id = current_company());

-- ---------- privileges for the application role ----------
revoke all on users, memberships, sessions, security_events from app_user;
revoke insert on companies from app_user;
grant update on companies to app_user;
grant select, insert on account_mappings, attachments, allocations, payroll_runs, payroll_lines, settlements to app_user;
grant update on account_mappings, payroll_runs, settlements to app_user;
grant select, insert, update, delete on parties, projects, employees, vehicles, sales_docs, sales_doc_lines, purchase_docs, purchase_doc_lines to app_user;
grant delete on account_mappings, allocations, attachments to app_user;
grant execute on all functions in schema public to app_user;

-- ---------- per-company activation (an administrator of company A must never be able to switch a user off in company B) ----------
alter table memberships add column is_active boolean not null default true;

-- ---------- append-only tables cannot be emptied either (row triggers do not fire for TRUNCATE) ----------
create function forbid_truncate() returns trigger language plpgsql as $$
begin
  raise exception 'TRUNCATE on % is not allowed: records are append-only', tg_table_name using errcode = 'restrict_violation';
end $$;
create trigger journal_entries_no_truncate before truncate on journal_entries for each statement execute function forbid_truncate();
create trigger journal_lines_no_truncate before truncate on journal_lines for each statement execute function forbid_truncate();
create trigger audit_log_no_truncate before truncate on audit_log for each statement execute function forbid_truncate();
create trigger security_events_no_truncate before truncate on security_events for each statement execute function forbid_truncate();
create trigger payroll_lines_no_truncate before truncate on payroll_lines for each statement execute function forbid_truncate();
