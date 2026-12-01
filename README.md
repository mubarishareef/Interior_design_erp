# Interior Books (Next.js migration)

Next.js 16 + PostgreSQL (Neon-ready) + Prisma 7 rebuild of Interior Books. The original application
(`INTERIOR-DESIGN-main`) is the reference implementation and is never modified. Design and decisions:
`../apps/migration-docs/phase2/` and `../apps/migration-docs/MIGRATION_TRACKER.md`.

## Layout
```
packages/engine        accounting engine: VERBATIM copy of the original (43 tests)
packages/db            original db wrapper: VERBATIM copy (pg driver + original type parsers; its migrations are reference only)
apps/web               Next.js 16 app
  app/api/[...path]    one Route Handler: every /api/* request -> server/api-host.ts
  server/api-host.ts   hosts the ORIGINAL API (server/api) with Fastify inject(): same routing, hooks, errors, headers
  server/api/          VERBATIM copy of the original apps/api/src (+ its tests); testkit.ts re-targeted at the new stack
  server/schema-version.ts   schema versions this build requires (checked at start-up)
  prisma/              schema.prisma (introspected from the original) + migrations/0_baseline (original SQL + D-01, D-02)
  scripts/local-db.ts  local PostgreSQL 16 for development and tests
  scripts/db-proof/    catalog proof: original migrations vs Prisma baseline
  scripts/smoke.mjs    HTTP smoke test against a running app
  tests/               test setup (template database built with `prisma migrate deploy`)
```

## Run locally (demo data only: real client data is not allowed until the residency decision, Q1)
```
npm install
npm run db:local                       # terminal 1: PostgreSQL 16 on 127.0.0.1:54329, writes apps/web/.env.local
cd apps/web
npx prisma migrate deploy              # baseline, as the OWNER login
# restricted runtime login (same statement as the original `create-app-login`): see MIGRATION_TRACKER, "local setup"
npx next dev --port 3100               # http://localhost:3100
```

## Tests
```
npm test --workspace @interior-books/engine          # original engine tests (43)
cd apps/web && npx vitest run                        # original API tests (322) on PostgreSQL 16 through the Next.js host
IB_KIT_MODE=owner npx vitest run                     # same suite with the owner connection (the original's default mode)
```

## Rules
* Never edit files under `packages/engine`, `packages/db/src` or `server/api` except through a documented, reviewed change
  (they are the original code; the parity suite depends on them).
* Schema changes: `prisma migrate dev --create-only`, then add CHECK/RLS/policy/grant SQL by hand, insert the migration name into
  `schema_migrations`, and add it to `server/schema-version.ts`. Never `prisma db push`.
* The running app uses a restricted, SQL-created login (`DATABASE_URL`); migrations use the owner login (`DATABASE_OWNER_URL`).
