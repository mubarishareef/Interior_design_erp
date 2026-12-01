import type { NextConfig } from 'next';

const config: NextConfig = {
  // The engine, the db wrapper and the original API are TypeScript workspace packages (no build step), exactly as in the original monorepo.
  transpilePackages: ['@interior-books/engine', '@interior-books/db', '@interior-books/api'],
  // Server-only Node packages are loaded from node_modules at runtime instead of being bundled (dynamic requires, wasm, workers).
  serverExternalPackages: [
    'fastify', '@fastify/cookie', '@fastify/helmet', '@fastify/multipart', '@fastify/rate-limit', '@fastify/static',
    'pg', '@electric-sql/pglite', 'read-excel-file',
  ],
  // The original API touches the file system with computed paths (config: data dir; app: optional static dir; db: migrations dir),
  // which makes Next's tracer conservative. Measured trace for /api/[...path]: ~1,200 dependency files, no local data. This guard makes
  // sure local databases, keys, env files and tests can never be shipped in a deployment, whatever is added later.
  outputFileTracingExcludes: {
    '*': ['../../.local/**', '**/.env*', '**/field.key', '**/data/**', '**/*.test.ts', '../../apps/api/test-setup/**', '**/.next/cache/**'],
  },
  // The original screens (client/, verbatim) import react-router-dom; Next.js does the routing, so the import resolves to a small
  // compatibility layer on next/navigation (client-next/router-compat.tsx). react-router-dom itself is not installed.
  turbopack: {
    resolveAlias: { 'react-router-dom': './client-next/router-compat.tsx' },
  },
  poweredByHeader: false,
};

export default config;
