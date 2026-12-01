-- 0004: invoice branding (logo, stamp, signature), invoice style, and per-company document number formats.

-- How an invoice is laid out, and the default "Payment mode" line printed on it (e.g. "Cheque to <company name>").
alter table companies add column invoice_style text not null default 'detailed' check (invoice_style in ('detailed','simple'));
alter table companies add column payment_mode text check (payment_mode is null or length(payment_mode) <= 300);

-- One image per kind per company. Stored in the database so it is backed up with everything else.
create table company_images (
  company_id uuid not null references companies(id),
  kind text not null check (kind in ('logo','stamp','signature')),
  content_type text not null check (content_type in ('image/png','image/jpeg')),
  data bytea not null check (octet_length(data) between 1 and 524288),
  size_bytes int not null,
  sha256 text not null,
  updated_by uuid references users(id),
  updated_at timestamptz not null default now(),
  primary key (company_id, kind)
);

-- A custom number format for sales documents. No row = the built-in format (INV-2026-0001).
create table number_formats (
  company_id uuid not null references companies(id),
  doc_kind text not null check (doc_kind in ('TAX_INVOICE','PROFORMA','CREDIT_NOTE')),
  pattern text not null check (length(pattern) between 3 and 60),
  seq_pad int not null default 4 check (seq_pad between 0 and 8),
  reset_yearly boolean not null default true,   -- false = one running number that never restarts
  updated_by uuid references users(id),
  updated_at timestamptz not null default now(),
  primary key (company_id, doc_kind)
);

-- Next running number for a series. year = 0 is the never-restarting series. Same row-locked counter as next_doc_no, so numbers stay gapless.
create function next_seq(p_company uuid, p_type text, p_year int) returns int
language plpgsql as $$
declare n int;
begin
  insert into number_sequences (company_id, doc_type, year, last_no) values (p_company, p_type, p_year, 1)
  on conflict (company_id, doc_type, year) do update set last_no = number_sequences.last_no + 1
  returning last_no into n;
  return n;
end $$;

do $$
declare t text;
begin
  foreach t in array array['company_images','number_formats']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy tenant_isolation on %I using (company_id = current_company()) with check (company_id = current_company())', t);
  end loop;
end $$;

grant select, insert, update, delete on company_images to app_user;
grant select, insert, update, delete on number_formats to app_user;
grant execute on function next_seq(uuid, text, int) to app_user;
