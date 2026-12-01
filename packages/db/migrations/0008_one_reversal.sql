-- 0008: an entry can be reversed only once.
-- Found by the AI security audit (2026-11-08): "already reversed?" was a plain read followed by a write, so two simultaneous requests
-- (a double click, two browser tabs) could both pass and post two reversals of the same entry, inverting its effect.
-- The database now refuses the second one whatever the application does. (Voiding a document also posts a reversal; each original is voided once.)
create unique index journal_entries_one_reversal on journal_entries (company_id, reverses_id) where reverses_id is not null;
