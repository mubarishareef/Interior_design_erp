import { beforeAll, describe, expect, it } from 'vitest';
import { makeKit, type Kit } from './testkit';

// The attacker's cheapest trick: sign in as a low-rights user and try every route anyway.
// This tries EVERY route as EVERY role and checks the answer both ways:
//   - a role WITHOUT the route's permission must get 403 "Missing permission: <that permission>", whatever it sends;
//   - a role WITH it must never be told it lacks that permission.
// The permission each role holds is read from the server itself (/api/auth/me), and the permission each route needs is read from the
// route (config.need), so nothing here is typed by hand and a new route or role is covered automatically.

let k: Kit;
beforeAll(async () => { k = await makeKit(); }, 120_000);

const UUID = '3f2b8c1e-6a4d-4e7b-9c5a-1d2e3f4a5b6c';
const fill = (url: string) => url.replace(/:[A-Za-z]+/g, UUID);
const ROLES = ['admin', 'accountant', 'accpay', 'hr', 'clerk', 'viewer'];

describe('every route x every role', () => {
  for (const role of ROLES) {
    it(`${role}: refused (403) exactly where the permission is missing, and never wrongly refused where it is held`, async () => {
      const cookie = await k.login(role);
      const me = (await k.call('GET', '/api/auth/me', { cookie })).body;
      const held = new Set<string>(me.perms);
      const routes = k.app.routeTable.filter((r) => r.url.startsWith('/api/') && r.need && r.need !== 'any');
      expect(routes.length).toBeGreaterThan(90);
      const wrong: string[] = [];
      let refused = 0, allowed = 0;
      for (const r of routes) {
        const res = await k.call(r.method, fill(r.url), { cookie, body: r.method === 'GET' ? undefined : {} });
        const message = res.body?.error ?? '';
        const lacksMessage = `Missing permission: ${r.need}`;
        if (!held.has(r.need!)) {
          refused++;
          if (res.status !== 403 || message !== lacksMessage) wrong.push(`${role} lacks ${r.need} but ${r.method} ${r.url} -> ${res.status} ${String(message).slice(0, 60)}`);
        } else {
          allowed++;
          if (message === lacksMessage) wrong.push(`${role} HOLDS ${r.need} but ${r.method} ${r.url} was refused for it`);
          if (res.status >= 500) wrong.push(`${role} ${r.method} ${r.url} -> ${res.status}`);
        }
      }
      expect(wrong).toEqual([]);
      expect(refused + allowed).toBe(routes.length);
    }, 180_000);
  }

  it('the rights each role holds are the ones intended (a quiet widening of a role would show up here)', async () => {
    const perms: Record<string, string[]> = {};
    for (const role of ROLES) perms[role] = ((await k.call('GET', '/api/auth/me', { cookie: await k.login(role) })).body.perms as string[]).sort();
    // viewers read; they never write, post, pay or touch payroll, users or settings
    for (const p of perms.viewer) expect(p, `viewer holds ${p}`).toMatch(/\.read$/);
    expect(perms.viewer).not.toContain('payroll.access');
    // clerks prepare but never post, settle, journal, see reports or run payroll
    for (const p of ['sales.post', 'purchases.post', 'settle.create', 'journal.post', 'reports.read', 'payroll.access', 'users.manage', 'company.edit']) expect(perms.clerk, `clerk must not hold ${p}`).not.toContain(p);
    // HR runs payroll but never pays it, and has no accounting rights
    expect(perms.hr).toContain('payroll.run');
    for (const p of ['payroll.pay', 'journal.post', 'sales.post', 'reports.read', 'users.manage']) expect(perms.hr, `hr must not hold ${p}`).not.toContain(p);
    // an accountant without the payroll tick has no payroll access; only the administrator manages users and settings
    expect(perms.accountant).not.toContain('payroll.access');
    expect(perms.accountant).not.toContain('users.manage');
    expect(perms.accountant).not.toContain('company.edit');
    expect(perms.admin).toContain('users.manage');
  });
});
