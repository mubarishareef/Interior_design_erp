import { join } from 'node:path';
import { migrate, openPg, openPglite, pendingMigrations } from '@interior-books/db';
import { buildApp } from './app';
import { loadConfig } from './config';
import { inspectLogin } from './dbcheck';

/**
 * DATABASE_URL -> a real PostgreSQL server (production). Otherwise PostgreSQL-in-Node, stored under ./data (local use).
 *
 * Production should use TWO logins: DATABASE_OWNER_URL (owns the tables; used here only to apply migrations, and by the command line
 * tool with `owner: true`) and DATABASE_URL (the restricted application login the running server uses). With only DATABASE_URL, one
 * login does everything (works, but anyone who gets the connection string can switch off the protections).
 */
export async function openDatabase(config = loadConfig(), opts: { owner?: boolean } = {}) {
  if (!config.databaseUrl) {
    const db = await openPglite(join(config.dataDir, 'db'));
    return { db, applied: await migrate(db) };
  }
  if (!config.migrateOnStart && !opts.owner) {
    // Upgrades are applied by a separate step that holds the owner login (`npm run seed -- migrate`). The running server then never
    // needs, and never receives, the owner password: it only checks that nothing is waiting to be applied.
    const db = await openPg(config.databaseUrl);
    const waiting = await pendingMigrations(db);
    if (waiting.length) {
      await db.close();
      throw new Error(`The database is behind: ${waiting.join(', ')} not applied. Run the migrate step with the owner login first (docs/DEPLOY.md).`);
    }
    return { db, applied: [] as string[] };
  }
  const ownerUrl = config.databaseOwnerUrl ?? config.databaseUrl;
  const split = ownerUrl !== config.databaseUrl;
  const owner = await openPg(ownerUrl, { statementTimeoutMs: 0 });
  const applied = await migrate(owner);
  if (opts.owner || !split) return { db: owner, applied };
  await owner.close();
  return { db: await openPg(config.databaseUrl), applied };
}

async function main() {
  const config = loadConfig();
  const { db, applied } = await openDatabase(config);
  if (applied.length) console.log(`Database updated: ${applied.join(', ')}`);
  if (db.kind === 'pg') {
    const login = await inspectLogin(db);
    for (const p of login.problems) console.warn(`  Security warning (database login "${login.user}"): ${p}. See docs/DEPLOY.md, "Two database logins".`);
    if (login.problems.length && config.requireRestrictedDb) throw new Error('REQUIRE_RESTRICTED_DB is on and the database login is not restricted');
  }
  const app = await buildApp({ db, config, logger: true });

  const stop = async (sig: string) => {
    app.log.info(`${sig} received, shutting down`);
    await app.close();
    await db.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void stop('SIGINT'));
  process.on('SIGTERM', () => void stop('SIGTERM'));

  await app.listen({ port: config.port, host: config.host });
  const shown = config.host === '0.0.0.0' ? 'localhost' : config.host;
  console.log(`\n  Interior Books is running:  http://${shown}:${config.port}\n`);
  if (config.host !== '127.0.0.1' && !config.production) console.warn('  Warning: listening on a network address. Put it behind HTTPS (see docs/DEPLOY.md).');
}

// run only when started directly (not when imported by the CLI)
if (process.argv[1] && /server\.(ts|js)$/.test(process.argv[1])) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
