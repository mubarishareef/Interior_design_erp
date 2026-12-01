import 'server-only';
import type { FastifyInstance } from 'fastify';
import { handleWith } from '@interior-books/api/src/web-host';

/**
 * Hosts the ORIGINAL Interior Books API (workspace package apps/api, the original source verbatim) inside the Next.js catch-all
 * Route Handler. One Fastify instance per server instance, created on first use. Requests are handed over with Fastify's own
 * inject(), so routing, hooks (host check, CSRF, sessions, two-step gate), validation, error mapping and headers are the original code.
 */
let ready: Promise<FastifyInstance> | null = null;

async function boot(): Promise<FastifyInstance> {
  // NOTE: apps/api/src/server.ts is deliberately NOT imported: it starts its own HTTP server when process.argv[1] ends in
  // "server.js", which Next.js's own start-server.js does. Its openDatabase() is reproduced here for the PostgreSQL case.
  const [{ loadConfig }, { openPg }, { buildApp }, { inspectLogin }, { EXPECTED_SCHEMA_VERSIONS }] = await Promise.all([
    import('@interior-books/api/src/config'),
    import('@interior-books/db'),
    import('@interior-books/api/src/app'),
    import('@interior-books/api/src/dbcheck'),
    import('./schema-version'),
  ]);
  const config = loadConfig();
  if (!config.databaseUrl) throw new Error('DATABASE_URL is not set');
  const db = await openPg(config.databaseUrl);
  // Read-only check that nothing is waiting to be applied (original: pendingMigrations with MIGRATE_ON_START=false).
  const done = new Set((await db.tx((q) => q('select name from schema_migrations'))).map((r) => r.name as string));
  const waiting = EXPECTED_SCHEMA_VERSIONS.filter((v) => !done.has(v));
  if (waiting.length) {
    await db.close();
    throw new Error(`The database is behind: ${waiting.join(', ')} not applied. Run "npm run db:migrate" with the owner login first.`);
  }
  // Refuse to serve with a login that could switch off the protections (original REQUIRE_RESTRICTED_DB).
  const login = await inspectLogin(db);
  for (const p of login.problems) console.warn(`Security warning (database login "${login.user}"): ${p}.`);
  if (login.problems.length && config.requireRestrictedDb) throw new Error('REQUIRE_RESTRICTED_DB is on and the database login is not restricted');
  const app = await buildApp({ db, config, logger: process.env.API_LOG !== 'off' });
  await app.ready();
  return app;
}

export function getApi(): Promise<FastifyInstance> {
  ready ??= boot().catch((e) => {
    ready = null; // allow a retry on the next request
    throw e;
  });
  return ready;
}

/** The Route Handler entry point: every /api/* request. */
export async function handleApi(request: Request): Promise<Response> {
  return handleWith(await getApi(), request);
}
