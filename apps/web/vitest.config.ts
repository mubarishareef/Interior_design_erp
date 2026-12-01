import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Tests of the Next.js layer itself. The original API test suite lives in apps/api (npm test --workspace @interior-books/api).
export default defineConfig({
  resolve: {
    alias: {
      'server-only': fileURLToPath(new URL('./tests/server-only-stub.ts', import.meta.url)),
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
    passWithNoTests: true,
    testTimeout: 60_000,
  },
});
