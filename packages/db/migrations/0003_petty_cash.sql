-- 0003: petty cash funds (imprest) and cash counts.
-- A fund = one cash account + a float, a custodian and rules. Spends are ordinary expenses paid from the fund's account,
-- top-ups and count differences are ordinary journal entries, so the ledger stays the single source of truth.

create table petty_cash_funds (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id),
  account_id uuid not null,
  name text not null check (length(btrim(name)) between 1 and 100),
  custodian text not null default '' check (length(custodian) <= 100),
  float_amount bigint not null default 0 check (float_amount >= 0),          -- the fixed amount the box is topped up to
  per_spend_limit bigint check (per_spend_limit is null or per_spend_limit > 0), -- a single spend above this is refused
  require_receipt boolean not null default true,                              -- a spend cannot be posted without an attached receipt
  is_active boolean not null default true,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  unique (company_id, account_id),
  unique (company_id, id),
  foreign key (company_id, account_id) references accounts (company_id, id)
);

create table petty_cash_counts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id),
  fund_id uuid not null,
  count_date date not null,
  book_balance bigint not null,      -- what the books said the box should hold at that moment
  counted bigint not null check (counted >= 0), -- what was physically counted (cash only; receipts are not cash)
  difference bigint not null,        -- counted - book_balance: negative = shortage, positive = overage
  entry_id uuid,                     -- the adjusting journal entry (null when the count agreed)
  notes text not null default '' check (length(notes) <= 500),
  counted_by uuid references users(id),
  created_at timestamptz not null default now(),
  foreign key (company_id, fund_id) references petty_cash_funds (company_id, id),
  foreign key (company_id, entry_id) references journal_entries (company_id, id),
  check (difference = counted - book_balance)
);

create index petty_cash_counts_fund on petty_cash_counts (company_id, fund_id, count_date desc);

-- tenant isolation, fail closed (same as 0001/0002)
do $$
declare t text;
begin
  foreach t in array array['petty_cash_funds','petty_cash_counts']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy tenant_isolation on %I using (company_id = current_company()) with check (company_id = current_company())', t);
  end loop;
end $$;

-- a fund can be changed or switched off but never deleted; counts are a permanent record
grant select, insert, update on petty_cash_funds to app_user;
grant select, insert on petty_cash_counts to app_user;

create trigger petty_cash_counts_no_truncate before truncate on petty_cash_counts for each statement execute function forbid_truncate();
