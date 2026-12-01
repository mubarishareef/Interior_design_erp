/**
 * Every schema version this build expects to find in `schema_migrations` (the original table, kept and filled by the Prisma baseline).
 * Each new Prisma migration must insert its own name into schema_migrations AND be added here: the app refuses to serve when the
 * database is behind (original behaviour of server.ts with MIGRATE_ON_START=false). tests/schema-version.test.ts keeps this list in
 * step with prisma/migrations.
 */
export const EXPECTED_SCHEMA_VERSIONS = [
  '0001_core.sql',
  '0002_modules.sql',
  '0003_petty_cash.sql',
  '0004_branding_numbering.sql',
  '0005_employee_phones.sql',
  '0006_two_factor.sql',
  '0007_app_login.sql',
  '0008_one_reversal.sql',
  '0009_report_indexes.sql',
] as const;
