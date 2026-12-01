import type { Db } from '@interior-books/db';

export interface LoginReport {
  user: string;
  /** Plain-words reasons this login is more powerful than the running application should have. Empty = restricted. */
  problems: string[];
}

/**
 * Looks at the database login the application is using right now. The application should connect as a login that is NOT a
 * superuser, cannot skip row-level security, cannot create roles or databases, and does NOT own the tables (an owner can switch off
 * the triggers that keep the books immutable). Tables are created and changed by a separate owner login.
 */
export async function inspectLogin(db: Db): Promise<LoginReport> {
  const { me, owned } = await db.tx(async (q) => ({
    me: (await q('select current_user as name, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb from pg_roles where rolname = current_user'))[0],
    owned: (await q(`select count(*)::int as n from pg_tables where schemaname = 'public' and tableowner = current_user`))[0].n as number,
  }));
  const problems: string[] = [];
  if (me.rolsuper) problems.push('the login is a database superuser');
  if (me.rolbypassrls) problems.push('the login can bypass row-level security');
  if (me.rolcreaterole || me.rolcreatedb) problems.push('the login can create roles or databases');
  if (owned > 0) problems.push(`the login owns ${owned} table${owned === 1 ? '' : 's'}, so it could switch off the triggers that protect the books`);
  return { user: me.name, problems };
}
