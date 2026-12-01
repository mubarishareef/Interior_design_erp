import { defineConfig } from 'prisma/config';

// Prisma CLI (migrate, generate, db pull) always uses the OWNER login. The running app never sees this URL.
// Locally the values come from .env.local (written by scripts/local-db.ts); in CI they are secrets.
try {
  process.loadEnvFile('.env.local');
} catch {
  /* no local env file: rely on the real environment */
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env.DATABASE_OWNER_URL ?? '' },
});
