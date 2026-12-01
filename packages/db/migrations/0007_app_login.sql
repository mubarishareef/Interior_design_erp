-- 0007: a restricted login for the running application, separate from the owner login that creates and changes the tables.
--
-- Why: until now the app connected as the same login that OWNS the tables. Whoever got that connection string could switch off the
-- triggers that keep the books immutable, switch off row-level security, drop or truncate tables. A table owner can do all that;
-- a login that is only a MEMBER of the roles below cannot. The command line tool `create-app-login` creates the login itself
-- (a password cannot live in a migration) and makes it a member of ib_auth and app_user.
--
-- ib_auth holds exactly what the sign-in and user-administration code needs on the tables that business requests cannot touch.
-- Business requests still drop to app_user per request (company walls, row-level security), as before.

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'ib_auth') then
    create role ib_auth nologin;
  end if;
end $$;

grant app_user to ib_auth;          -- so a login in ib_auth may `set local role app_user`
grant usage on schema public to ib_auth;

grant select, insert, update, delete on users, sessions, memberships to ib_auth;
grant select, insert on security_events to ib_auth;                   -- append-only: no update or delete
grant select, update on companies to ib_auth;                         -- sign-in reads companies; "require two-step" updates one flag
-- `companies` is walled by row-level security (one company at a time). Signing in has to list ALL of a person's companies, so the
-- auth role gets its own narrow policy. It applies only while the connection is acting as ib_auth: a business request switches to
-- app_user first (and app_user is not a member of ib_auth), so it still sees one company only. No insert or delete for ib_auth.
create policy auth_read_companies on companies for select to ib_auth using (true);
create policy auth_update_companies on companies for update to ib_auth using (true) with check (true);
grant select, insert, update, delete on user_recovery_codes, login_challenges to ib_auth;
grant usage, select on all sequences in schema public to ib_auth;
grant execute on all functions in schema public to ib_auth;

-- nobody but the owner may create objects in the public schema (PostgreSQL 15 does this by default; older versions do not)
revoke create on schema public from public;
