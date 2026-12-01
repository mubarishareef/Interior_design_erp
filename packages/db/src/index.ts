import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';

/** Run one statement; returns rows. Money columns (bigint) come back as JS numbers (safe up to ~9e13 AED). */
export type Q = (sql: string, params?: unknown[]) => Promise<any[]>;

/** Run a script of several statements (migrations only). Query results are not returned. */
export type Exec = (sql: string) => Promise<void>;

export interface Db {
  readonly kind: 'pglite' | 'pg';
  /**
   * Local (PGlite) database only: run every transaction as this role, to prove the application works with the limited rights of the
   * production application login (the tests switch it on after the schema is built). A real server uses a real restricted login instead.
   */
  runAs?: string;
  /** One transaction; rolls back if fn throws. `exec` is for multi-statement scripts such as migrations. */
  tx<T>(fn: (q: Q, exec: Exec) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const num = (v: string) => Number(v);
const text = (v: string) => v;

/** Local / single-machine database: PostgreSQL running inside Node (no install). Persisted to `dataDir` if given. */
export async function openPglite(dataDir?: string): Promise<Db> {
  const parsers = { 20: num, 1700: num, 1082: text };
  const pg = new PGlite(dataDir, { parsers });
  await pg.waitReady;
  const db: Db = {
    kind: 'pglite',
    tx: (fn) =>
      pg.transaction(async (tx) => {
        if (db.runAs) await tx.exec(`set local role "${db.runAs.replace(/"/g, '')}"`);
        return fn(
          // Always the extended protocol, so every row is parsed by the same type parsers (dates as text, bigint as number).
          async (sql, p) => (await tx.query(sql, (p ?? []) as any[], { parsers })).rows as any[],
          async (sql) => {
            await tx.exec(sql);
          },
        );
      }),
    close: () => pg.close(),
  };
  return db;
}

/** Production database: a real PostgreSQL server. */
export async function openPg(url: string, opts: { statementTimeoutMs?: number } = {}): Promise<Db> {
  const pgmod: any = await import('pg');
  const { Pool, types } = pgmod.default ?? pgmod;
  const pool = new Pool({
    connectionString: url,
    max: 10,
    // a stuck query or a forgotten open transaction cannot hold a connection (and its locks) for ever
    statement_timeout: opts.statementTimeoutMs ?? 60_000, // 0 = no limit (migrations on a large database)
    idle_in_transaction_session_timeout: 60_000,
    connectionTimeoutMillis: 10_000,
    types: {
      getTypeParser: (oid: number, fmt?: string) =>
        oid === 20 || oid === 1700 ? num : oid === 1082 ? text : types.getTypeParser(oid, fmt),
    },
  });
  return {
    kind: 'pg',
    async tx(fn) {
      const c = await pool.connect();
      try {
        await c.query('begin');
        const out = await fn(
          async (sql, p) => (await c.query(sql, (p ?? []) as any[])).rows,
          async (sql) => {
            await c.query(sql);
          },
        );
        await c.query('commit');
        return out;
      } catch (e) {
        await c.query('rollback').catch(() => {});
        throw e;
      } finally {
        c.release();
      }
    },
    close: () => pool.end(),
  };
}

export const MIGRATIONS_DIR = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'migrations');

/** Migration files that have not been applied yet (read-only: works with a login that cannot change tables). */
export async function pendingMigrations(db: Db, dir = MIGRATIONS_DIR): Promise<string[]> {
  const done = new Set(
    (await db.tx(async (q) => ((await q(`select to_regclass('public.schema_migrations') as t`))[0].t ? await q('select name from schema_migrations') : []))).map((r) => r.name as string),
  );
  return readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().filter((f) => !done.has(f));
}

/** Apply any migration files not yet recorded, in filename order, each in its own transaction. */
export async function migrate(db: Db, dir = MIGRATIONS_DIR): Promise<string[]> {
  await db.tx((q) => q('create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())', []));
  const done = new Set((await db.tx((q) => q('select name from schema_migrations'))).map((r) => r.name as string));
  const applied: string[] = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    if (done.has(file)) continue;
    const sql = readFileSync(join(dir, file), 'utf8');
    await db.tx(async (q, exec) => {
      await exec(sql);
      await q('insert into schema_migrations (name) values ($1)', [file]);
    });
    applied.push(file);
  }
  return applied;
}
