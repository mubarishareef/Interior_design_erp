-- 0005: contact numbers on the employee record (the client's staff sheet has a UAE number and a home-country number).
-- Same access rule as the rest of the employee record: only people with payroll access can read or change them.
alter table employees add column phone_uae text check (phone_uae is null or length(phone_uae) <= 40);
alter table employees add column phone_home text check (phone_home is null or length(phone_home) <= 40);
