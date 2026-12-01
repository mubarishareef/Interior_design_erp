import { beforeAll, describe, expect, it } from 'vitest';
import { makeKit, type Kit } from './testkit';

// "What can a stranger, or a signed-in person, see through the browser's address bar and network tab?"
// These tests walk EVERY route the server registers, so a route added tomorrow is checked without anyone remembering to.

let k: Kit;
beforeAll(async () => { k = await makeKit(); }, 120_000);

const UUID = '3f2b8c1e-6a4d-4e7b-9c5a-1d2e3f4a5b6c';
const fill = (url: string) => url.replace(/:[A-Za-z]+/g, UUID);
/** Routes a visitor may call without signing in. Anything else must answer 401. */
const OPEN = new Set(['GET /api/health', 'POST /api/auth/login', 'POST /api/auth/login/2fa', 'GET /robots.txt']);

/** Property names that must never appear in any response: secrets, hashes, encrypted values. */
const FORBIDDEN_KEY = /^(password(_?hash)?|passwordhash|token(_?hash)?|totp.*|secret.*|.*(_|)enc|code_?hash|recovery.*codes?_?hash|field_?key|database_?url)$/i;
const ENCRYPTED_VALUE = /^v[12]:[A-Za-z0-9+/=_-]{16,}/; // our encrypted-field envelope
const SCRYPT_HASH = /^(scrypt|\$scrypt)/i;

function scan(value: unknown, path = '$', found: string[] = []): string[] {
  if (Array.isArray(value)) value.forEach((v, i) => scan(v, `${path}[${i}]`, found));
  else if (value && typeof value === 'object') {
    for (const [key, v] of Object.entries(value)) {
      if (FORBIDDEN_KEY.test(key)) found.push(`${path}.${key}`);
      scan(v, `${path}.${key}`, found);
    }
  } else if (typeof value === 'string' && (ENCRYPTED_VALUE.test(value) || SCRYPT_HASH.test(value))) found.push(`${path} = <encrypted/hashed value>`);
  return found;
}

describe('opening URLs without signing in', () => {
  it('every API route refuses a visitor with 401 (except the few that must be open)', async () => {
    const table = k.app.routeTable.filter((r) => r.url.startsWith('/api/'));
    expect(table.length).toBeGreaterThan(100); // sanity: we really are looking at the whole API (129 routes when this was written)
    const open: string[] = [];
    for (const r of table) {
      if (OPEN.has(`${r.method} ${r.url}`)) continue;
      const res = await k.call(r.method, fill(r.url), { body: r.method === 'GET' ? undefined : {} });
      if (res.status !== 401) open.push(`${r.method} ${r.url} -> ${res.status}`);
    }
    expect(open).toEqual([]);
  }, 120_000);

  it('every business route declares the permission it needs (a route added without one fails here)', () => {
    // Sign-in, password and two-step routes are not business routes: they work on the person's own session and are checked by their own tests.
    const own = (u: string) => u.startsWith('/api/auth/') || u === '/api/health';
    const missing = k.app.routeTable.filter((r) => r.url.startsWith('/api/') && !own(r.url) && !r.need).map((r) => `${r.method} ${r.url}`);
    expect(missing).toEqual([]);
    // and the permission names are real ones (a typo would silently lock everyone out or, worse, be mistyped as 'any')
    const known = new Set(k.app.routeTable.map((r) => r.need).filter(Boolean));
    expect(known.has('any')).toBe(true);
    const anyRoutes = k.app.routeTable.filter((r) => r.need === 'any').map((r) => `${r.method} ${r.url}`).sort();
    // Routes open to EVERY signed-in member (clerk, HR and viewer included). Each one checks finer permissions INSIDE its handler
    // (a statement needs sales or purchase read, the dashboard adds money figures only for people with the matching rights, and so on).
    // Keep this list short and deliberate: a new entry must be added here on purpose, after checking what it returns.
    expect(anyRoutes).toEqual([
      'GET /api/attachments/:id', 'GET /api/company', 'GET /api/company/images', 'GET /api/company/images/:kind', 'GET /api/dashboard',
      'GET /api/parties/:id/statement', 'GET /api/settlements', 'GET /api/settlements/:id',
    ].sort());
  });

  it('the routes that are open answer with nothing sensitive', async () => {
    const health = await k.call('GET', '/api/health');
    expect(health.body).toEqual({ ok: true });
    expect(await k.call('GET', '/robots.txt').then((r) => r.status)).toBe(200);
  });

  it('files outside the web build can never be fetched by URL', async () => {
    const tries = ['/.env', '/package.json', '/../package.json', '/%2e%2e/package.json', '/..%2f..%2fpackage.json', '/node_modules/fastify/package.json',
      '/apps/api/src/config.ts', '/data/field.key', '/packages/db/migrations/0001_core.sql', '/.git/config', '/docker-compose.yml', '/Caddyfile', '/uploads/anything.pdf'];
    for (const url of tries) {
      const res = await k.call('GET', url);
      const text = typeof res.body === 'string' ? res.body : JSON.stringify(res.body);
      expect(text, url).not.toMatch(/FIELD_KEY|"dependencies"|create table|POSTGRES_PASSWORD|reverse_proxy|import .* from/);
      expect([200, 400, 404], url).toContain(res.status); // 200 only ever means the app's own index page
    }
  });
});

describe('what signed-in people receive', () => {
  const GETS = () => k.app.routeTable.filter((r) => r.method === 'GET' && r.url.startsWith('/api/') && !r.url.includes(':') && !OPEN.has(`GET ${r.url}`));

  for (const who of ['admin', 'accountant', 'accpay', 'hr', 'clerk', 'viewer']) {
    it(`${who}: no listing or report ever contains a password hash, token, secret or encrypted value, and nothing crashes`, async () => {
      const cookie = await k.login(who);
      const leaks: string[] = [];
      const crashes: string[] = [];
      let served = 0;
      for (const r of GETS()) {
        const res = await k.call('GET', r.url, { cookie });
        if (res.status >= 500) crashes.push(`${r.url} -> ${res.status}`);
        if (res.status === 200) {
          served++;
          const body = typeof res.body === 'string' ? safeJson(res.body) : res.body;
          for (const f of scan(body)) leaks.push(`${r.url} ${f}`);
        }
      }
      expect(crashes).toEqual([]);
      expect(leaks).toEqual([]);
      expect(served).toBeGreaterThan(5);
    }, 120_000);
  }

  it('/api/auth/me and /api/members show only what the screen needs', async () => {
    const cookie = await k.login('admin');
    const me = (await k.call('GET', '/api/auth/me', { cookie })).body;
    expect(Object.keys(me).sort()).toEqual(['companies', 'companyId', 'perms', 'role', 'twoFactor', 'user']);
    expect(Object.keys(me.user).sort()).toEqual(['displayName', 'email', 'id']);
    expect(Object.keys(me.twoFactor).sort()).toEqual(['enabled', 'recoveryCodesLeft', 'setupRequired']);
    const members = (await k.call('GET', '/api/members', { cookie })).body as any[];
    for (const m of members) expect(Object.keys(m).sort()).toEqual(['canAccessPayroll', 'displayName', 'email', 'id', 'isActive', 'lockedUntil', 'role', 'twoFactor']);
  });

  it('people without payroll access never see pay or ID data in the employee list', async () => {
    for (const who of ['clerk', 'viewer', 'accountant']) {
      const res = await k.call('GET', '/api/employees', { cookie: await k.login(who) });
      expect([401, 403], who).toContain(res.status);
    }
  });
});

describe('error answers', () => {
  it('bad input, bad ids and broken JSON give a short plain error: no stack trace, SQL, file path or library name', async () => {
    const cookie = await k.login('admin');
    const answers = [
      await k.call('GET', '/api/journals/not-a-uuid', { cookie }),
      await k.call('GET', `/api/sales/${UUID}`, { cookie }),
      await k.call('POST', '/api/parties', { cookie, body: { kind: 'customer' } }),
      await k.call('POST', '/api/parties', { cookie, body: 'this is not json' as any, headers: { 'content-type': 'application/json' } }),
      await k.call('POST', '/api/journals', { cookie, body: { lines: 'x' } }),
      await k.call('GET', '/api/reports/trial-balance?to=not-a-date', { cookie }),
      await k.call('GET', '/api/reports/trial-balance?to=%00', { cookie }),
      await k.call('GET', "/api/accounts?x=' or 1=1 --", { cookie }),
      await k.call('POST', '/api/parties', { cookie, body: { kind: 'customer', name: 'x'.repeat(100_000) } }),
    ];
    for (const a of answers) {
      expect(a.status).toBeLessThan(500);
      const text = typeof a.body === 'string' ? a.body : JSON.stringify(a.body);
      expect(text).not.toMatch(/\bat [\w$.<>]+ \(|node_modules|\.ts:\d+|\.js:\d+|zod|fastify|pg_|syntax error|relation "|column "|violates|SQLSTATE|D:\\|C:\\|\/home\//i);
      if (a.status >= 400) expect(text.length, `${a.status} ${text.slice(0, 80)}`).toBeLessThan(600); // an error is a short sentence, never a dump
    }
  });

  it('a wrong HTTP method on a real path, and unknown API paths, reveal nothing', async () => {
    const cookie = await k.login('admin');
    for (const [m, u] of [['DELETE', '/api/auth/me'], ['PUT', '/api/health'], ['GET', '/api/auth/password'], ['GET', '/api/nope/nothing']] as const) {
      const res = await k.call(m, u, { cookie, body: m === 'GET' ? undefined : {} });
      expect([404, 405], `${m} ${u}`).toContain(res.status);
      expect(JSON.stringify(res.body)).not.toMatch(/route|fastify|method/i);
    }
  });
});

function safeJson(s: string) { try { return JSON.parse(s); } catch { return s; } }
