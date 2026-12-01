-- 0009: indexes for the screens and reports that filter by date, project or customer.
-- Measured on a throw-away ledger of 30,002 entries / 60,006 lines / 20,001 documents (docs/DATABASE-GUIDE.md section 8):
--   invoice list for a month: 6.9 ms -> 0.15 ms; one project's profit and loss: 59 -> 24 ms; customer statement: 40 -> 26 ms.
-- Indexes cost a little disk and a very small amount of write time; they never change any result.
create index idx_je_company_date on journal_entries (company_id, entry_date);
create index idx_jl_company_project on journal_lines (company_id, project_id) where project_id is not null;
create index idx_jl_company_party on journal_lines (company_id, party_id) where party_id is not null;
create index idx_sd_company_date on sales_docs (company_id, doc_date);
