// Builds the test template database ONCE per test run with the real migration path (`prisma migrate deploy` of the baseline),
// then every test file clones it (`create database … template ib_test_template`, a few hundred milliseconds).
// Needs the local PostgreSQL from `npm run db:local` (or any PostgreSQL 16 reachable through DATABASE_OWNER_URL / DATABASE_URL).
import { execSync } from 'node:child_process';
import pg from 'pg';

export const TEMPLATE = 'ib_test_template';

function withDb(url: string, db: string) {
  const u = new URL(url);
  u.pathname = `/${db}`;
  return u.toString();
}

export default async function setup() {
  for (const f of ['.env.local', '../web/.env.local']) { try { process.loadEnvFile(f); break; } catch { /* next candidate; CI provides the variables */ } }
  const owner = process.env.DATABASE_OWNER_URL;
  if (!owner || !process.env.DATABASE_URL) throw new Error('DATABASE_OWNER_URL and DATABASE_URL are needed (run `npm run db:local`)');
  const admin = new pg.Client({ connectionString: withDb(owner, 'postgres') });
  await admin.connect();
  // leftovers from an interrupted run
  for (const r of (await admin.query(`select datname from pg_database where datname like 'ib_kit_%' or datname = $1`, [TEMPLATE])).rows) {
    await admin.query(`drop database if exists "${r.datname}" with (force)`);
  }
  await admin.query(`create database ${TEMPLATE}`);
  await admin.end();
  execSync('npx prisma migrate deploy', { stdio: 'pipe', cwd: new URL('../../web/', import.meta.url), env: { ...process.env, DATABASE_OWNER_URL: withDb(owner, TEMPLATE) } });

  return async function teardown() {
    const a = new pg.Client({ connectionString: withDb(owner, 'postgres') });
    await a.connect();
    for (const r of (await a.query(`select datname from pg_database where datname like 'ib_kit_%' or datname = $1`, [TEMPLATE])).rows) {
      await a.query(`drop database if exists "${r.datname}" with (force)`);
    }
    await a.end();
  };
}
