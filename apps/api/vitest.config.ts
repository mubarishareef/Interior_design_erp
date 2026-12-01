import { defineConfig } from 'vitest/config';

// Original settings (apps/api/vitest.config.ts): password hashing is deliberately slow (scrypt, 32 MB), so test files run one at a
// time and get generous timeouts. ADDED for the migration: a global setup that builds the PostgreSQL 16 template database with the
// Prisma baseline (`prisma migrate deploy`), which every test file clones (see src/testkit.ts).
export default defineConfig({
  test: {
    globalSetup: ['./test-setup/global-setup.ts'],
    testTimeout: 60_000,
    hookTimeout: 180_000,
    fileParallelism: false,
  },
});
