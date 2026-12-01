import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join, resolve } from 'node:path';

export interface Config {
  port: number;
  host: string;
  dataDir: string;
  /** The application's own database login (restricted). */
  databaseUrl?: string;
  /** The owner login, used only to create/upgrade tables and by the command line tool. When unset, databaseUrl does both (not recommended). */
  databaseOwnerUrl?: string;
  /** Apply database upgrades when the server starts (default). Turn off (MIGRATE_ON_START=false) once a separate step runs them with the owner login. */
  migrateOnStart: boolean;
  /** Refuse to start if the application login is a superuser, can bypass row-level security, or owns tables. */
  requireRestrictedDb: boolean;
  /** Host names this site answers to (e.g. books.example.ae). Empty = any. localhost is always allowed. */
  allowedHosts: string[];
  production: boolean;
  cookieSecure: boolean;
  /** 32-byte key for application-level encryption of sensitive columns (IBAN, Emirates ID, passport). */
  fieldKey: Buffer;
  /** Static web build to serve (optional). */
  webDir?: string;
  /** Extra allowed Origin for state-changing requests (default: same host only). */
  allowedOrigin?: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const production = env.NODE_ENV === 'production';
  const dataDir = resolve(env.DATA_DIR ?? './data');
  mkdirSync(dataDir, { recursive: true });

  let fieldKey: Buffer;
  if (env.FIELD_KEY) {
    fieldKey = Buffer.from(env.FIELD_KEY, 'base64');
  } else if (production) {
    // Fail closed: never silently generate a key that would be lost with the container.
    throw new Error('FIELD_KEY (base64, 32 bytes) must be set in production');
  } else {
    const keyFile = join(dataDir, 'field.key');
    if (!existsSync(keyFile)) writeFileSync(keyFile, randomBytes(32).toString('base64'), { mode: 0o600 });
    fieldKey = Buffer.from(readFileSync(keyFile, 'utf8').trim(), 'base64');
  }
  if (fieldKey.length !== 32) throw new Error('FIELD_KEY must decode to exactly 32 bytes');

  return {
    port: Number(env.PORT ?? 5080),
    // Local by default: not reachable from other machines unless you opt in with HOST=0.0.0.0
    host: env.HOST ?? '127.0.0.1',
    dataDir,
    databaseUrl: env.DATABASE_URL,
    databaseOwnerUrl: env.DATABASE_OWNER_URL,
    migrateOnStart: env.MIGRATE_ON_START !== 'false',
    requireRestrictedDb: env.REQUIRE_RESTRICTED_DB === 'true',
    allowedHosts: (env.ALLOWED_HOSTS ?? '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean),
    production,
    cookieSecure: env.COOKIE_SECURE ? env.COOKIE_SECURE === 'true' : production,
    fieldKey,
    webDir: env.WEB_DIR,
    allowedOrigin: env.ALLOWED_ORIGIN,
  };
}
