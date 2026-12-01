// Test kit for the ORIGINAL API test suite, re-targeted at the new stack. Same exports and behaviour as the original testkit.ts
// (same companies, users, roles, password, login helper), but:
//   * real PostgreSQL 16 with the Prisma baseline (a fresh database cloned from the template per test file) instead of PGlite;
//   * every kit.call() goes through the Next.js host adapter (web Request -> Fastify inject -> web Response) used in production;
//   * IB_KIT_MODE=restricted (default): the app connects as the genuine restricted login ib_app_login (production setup);
//     IB_KIT_MODE=owner: the app uses the owner connection like the original default; IB_TEST_RUN_AS still works there.
// kit.db is always the OWNER connection (with runAs support), exactly like the original kit's database handle.
import { mkdtempSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { openPg, type Db, type Exec, type Q } from '@interior-books/db';
import { buildApp } from './app';
import { loadConfig } from './config';
import { addMembership, createCompany, createUser } from './setup';
import type { Role } from './perms';
import { handleWith } from './web-host';

export const PW = 'Correct-Horse-Battery-7';

export interface Kit {
  app: FastifyInstance;
  db: Db;
  companyA: string;
  companyB: string;
  users: Record<string, string>;
  /** Direct database access as the OWNER, for tests that peek at or poke the tables (works the same when the app runs as the restricted role). */
  owner<T>(fn: (q: Q, exec: Exec) => Promise<T>): Promise<T>;
  login(user: string, password?: string): Promise<string>;
  call(method: string, url: string, o?: { cookie?: string; body?: unknown; headers?: Record<string, string>; csrf?: boolean }): Promise<{ status: number; body: any; headers: any }>;
}

const TEMPLATE = 'ib_test_template';
const withDb = (url: string, db: string) => { const u = new URL(url); u.pathname = `/${db}`; return u.toString(); };

/** The owner connection with the original PGlite `runAs` behaviour (`set local role <runAs>` at the start of each transaction). */
function ownerDb(base: Db): Db {
  const db: Db = {
    kind: 'pg',
    runAs: undefined,
    tx: (fn) => base.tx(async (q, exec) => {
      if (db.runAs) await q(`set local role "${db.runAs.replace(/"/g, '')}"`);
      return fn(q, exec);
    }),
    close: () => base.close(),
  };
  return db;
}

/** Real PostgreSQL + the real app: two companies, users in every role. */
export async function makeKit(opts: { loginPerMinute?: number } = {}): Promise<Kit> {
  for (const f of ['.env.local', '../web/.env.local']) { try { process.loadEnvFile(f); break; } catch { /* next candidate; CI provides the variables */ } }
  const ownerUrl = process.env.DATABASE_OWNER_URL!;
  const appUrl = process.env.DATABASE_URL!;
  const name = `ib_kit_${randomBytes(6).toString('hex')}`;
  // CREATE DATABASE cannot run inside a transaction, so a plain client is used for this one statement
  const admin = new pg.Client({ connectionString: withDb(ownerUrl, 'postgres') });
  await admin.connect();
  await admin.query(`create database ${name} template ${TEMPLATE}`);
  await admin.end();

  const db = ownerDb(await openPg(withDb(ownerUrl, name), { statementTimeoutMs: 0 }));
  const restricted = (process.env.IB_KIT_MODE ?? 'restricted') === 'restricted';
  const appDb = restricted ? await openPg(withDb(appUrl, name)) : db;

  const config = loadConfig({ DATA_DIR: mkdtempSync(join(tmpdir(), 'ib-')), FIELD_KEY: process.env.FIELD_KEY } as any);
  const companyA = await createCompany(db, { name: 'Alpha Interiors LLC', trn: '100000000000001' });
  const companyB = await createCompany(db, { name: 'Beta Contracting LLC', trn: '100000000000002' });

  const users: Record<string, string> = {};
  const add = async (key: string, email: string, company: string, role: Role, payroll = false) => {
    users[key] ??= await createUser(db, { email, password: PW, displayName: key });
    await addMembership(db, users[key], company, role, payroll);
  };
  await add('admin', 'admin@alpha.test', companyA, 'admin');
  await add('admin', 'admin@alpha.test', companyB, 'admin'); // admin belongs to both
  await add('accountant', 'acc@alpha.test', companyA, 'accountant');
  await add('clerk', 'clerk@alpha.test', companyA, 'clerk');
  await add('hr', 'hr@alpha.test', companyA, 'hr');
  await add('viewer', 'viewer@alpha.test', companyA, 'viewer');
  await add('accpay', 'accpay@alpha.test', companyA, 'accountant', true);
  await add('betaonly', 'beta@beta.test', companyB, 'admin');

  const app = await buildApp({ db: appDb, config, loginPerMinute: opts.loginPerMinute ?? 1000 });
  await app.ready();
  // Original switch: with the owner connection, IB_TEST_RUN_AS=ib_auth runs the whole application as the restricted role.
  if (!restricted && process.env.IB_TEST_RUN_AS) db.runAs = process.env.IB_TEST_RUN_AS;

  const call: Kit['call'] = async (method, url, o = {}) => {
    const headers: Record<string, string> = { ...(o.headers ?? {}) };
    if (o.cookie) headers.cookie = o.cookie;
    if (o.csrf !== false && method !== 'GET') headers['x-ib-csrf'] = '1';
    let body: BodyInit | undefined;
    // A web Request (and so any request that reaches Next.js) cannot carry a body on GET/HEAD; Fastify's inject could.
    // The deployed app therefore never receives one: the kit drops it the same way.
    if (o.body !== undefined && o.body !== null && method !== 'GET' && method !== 'HEAD') {
      if (typeof o.body === 'string' || o.body instanceof Uint8Array) body = o.body as BodyInit;
      else { body = JSON.stringify(o.body); headers['content-type'] ??= 'application/json'; }
    }
    const res = await handleWith(app, new Request(`http://localhost${url}`, { method, headers, body }));
    const text = await res.text();
    let parsed: any = text;
    try { parsed = JSON.parse(text); } catch { /* not json */ }
    // Fastify-inject-shaped headers: lower-case keys; set-cookie as a string (one) or an array (several)
    const out: Record<string, any> = {};
    res.headers.forEach((v, k) => { if (k !== 'set-cookie') out[k] = v; });
    const cookies = res.headers.getSetCookie();
    if (cookies.length) out['set-cookie'] = cookies.length === 1 ? cookies[0] : cookies;
    return { status: res.status, body: parsed, headers: out };
  };

  const login: Kit['login'] = async (user, password = PW) => {
    const email = (await db.tx((q) => q('select email from users where id = $1', [users[user]])))[0].email;
    const r = await call('POST', '/api/auth/login', { body: { email, password } });
    if (r.status !== 200) throw new Error(`login failed for ${user}: ${r.status} ${JSON.stringify(r.body)}`);
    const sc = String(r.headers['set-cookie']);
    const cookie = sc.split(';')[0];
    // pick the company: A unless this user only has B
    const me = await call('GET', '/api/auth/me', { cookie });
    const target = me.body.companies.find((c: any) => c.id === companyA) ? companyA : me.body.companies[0]?.id;
    if (target && me.body.companyId !== target) await call('POST', '/api/auth/company', { cookie, body: { companyId: target } });
    return cookie;
  };

  const owner: Kit['owner'] = async (fn) => {
    const was = db.runAs;
    db.runAs = undefined;
    try { return await db.tx(fn); } finally { db.runAs = was; }
  };

  return { app, db, companyA, companyB, users, owner, login, call };
}
