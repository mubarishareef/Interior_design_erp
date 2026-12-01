// Prints a table of every route the server has, with the permission each one needs, as Markdown.
//   npx tsx src/route-map.ts ../../docs/ROUTES.md          (run from apps/api)
// The list comes from the real server (not from reading the source), so it cannot drift from the code.
import { writeFileSync } from 'node:fs';
import { migrate, openPglite } from '@interior-books/db';
import { buildApp } from './app';
import { loadConfig } from './config';
import { ALL_PERMS, permsFor, ROLES } from './perms';

const db = await openPglite();
await migrate(db);
const app = await buildApp({ db, config: loadConfig() });
await app.ready();

const rows = app.routeTable
  .filter((r) => r.url.startsWith('/api/'))
  .sort((a, b) => a.url.localeCompare(b.url) || a.method.localeCompare(b.method));
const group = (u: string) => u.split('/')[2] ?? '';
const needOf = (r: { url: string; need?: string }) => r.need ?? (r.url === '/api/health' || r.url === '/api/auth/login' || r.url === '/api/auth/login/2fa' ? 'nobody (open)' : 'own session');

const out: string[] = [];
out.push('# Route map', '');
out.push('Generated from the running server by `npx tsx src/route-map.ts` (in `apps/api`). **Do not edit by hand**: regenerate after adding or changing routes.', '');
out.push(`${rows.length} API routes. "any" = every signed-in member of the selected company (each of those checks finer permissions inside its handler). "own session" = sign-in, password and two-step routes that work on the caller's own session.`, '');
out.push('| Method | Path | Permission needed |', '|---|---|---|');
let last = '';
for (const r of rows) {
  const g = group(r.url);
  if (g !== last) { out.push(`| **${g}** | | |`); last = g; }
  out.push(`| ${r.method} | \`${r.url}\` | ${needOf(r)} |`);
}
out.push('', '## Who holds which permission', '');
out.push(`| Permission | ${ROLES.join(' | ')} |`, `|---|${ROLES.map(() => '---').join('|')}|`);
for (const p of ALL_PERMS) out.push(`| ${p} | ${ROLES.map((role) => (permsFor(role, false).has(p) ? 'yes' : '')).join(' | ')} |`);
out.push('', 'Payroll access can also be given to an accountant per company (the "payroll access" tick on a user). `payroll.pay` goes to admins, and to accountants who have payroll access.', '');
// With a file name it writes the file itself (no shell redirection, so no text-encoding surprises on Windows).
const target = process.argv[2];
if (target) writeFileSync(target, out.join('\n') + '\n', 'utf8');
else console.log(out.join('\n'));
await app.close();
await db.close();
