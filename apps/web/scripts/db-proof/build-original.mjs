// Builds a database from the ORIGINAL migration files exactly as the original migrator does (one transaction per file,
// recorded in schema_migrations), for catalog comparison with the Prisma baseline. Read-only use of the original files.
//   node scripts/db-proof/build-original.mjs <owner-url-of-admin-db> <new-db-name> <original-migrations-dir>
// Roles are cluster-wide: if app_user already exists (created by the baseline in another database), 0001's unconditional
// `create role app_user nologin;` cannot run again; it is skipped and reported (this is exactly why the baseline has D-01).
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';

const [adminUrl, dbName, dir] = process.argv.slice(2);
const admin = new pg.Client({ connectionString: adminUrl });
await admin.connect();
await admin.query(`drop database if exists ${dbName}`);
await admin.query(`create database ${dbName}`);
const roleExists = (await admin.query(`select 1 from pg_roles where rolname = 'app_user'`)).rowCount > 0;
await admin.end();

const url = new URL(adminUrl);
url.pathname = `/${dbName}`;
const c = new pg.Client({ connectionString: url.toString() });
await c.connect();
await c.query('create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())');
for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
  let sql = fs.readFileSync(path.join(dir, f), 'utf8');
  if (roleExists && sql.includes('create role app_user nologin;')) {
    sql = sql.replace('create role app_user nologin;', () => '-- (skipped: role app_user already exists in this cluster)');
    console.log(`${f}: app_user already exists in the cluster, so its create statement was skipped`);
  }
  await c.query('begin');
  await c.query(sql);
  await c.query('insert into schema_migrations (name) values ($1)', [f]);
  await c.query('commit');
}
await c.end();
console.log(`built ${dbName} from the original migrations`);
