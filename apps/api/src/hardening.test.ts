import { today as dubaiToday } from './ledger';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app';
import { loadConfig } from './config';
import { inspectLogin } from './dbcheck';
import { makeKit, PW, type Kit } from './testkit';

let k: Kit;
beforeAll(async () => { k = await makeKit(); });
const baseConfig = () => loadConfig({ DATA_DIR: mkdtempSync(join(tmpdir(), 'ib-h-')) } as any);

/** Runs `fn` with every database transaction acting as the restricted application role (ib_auth), then puts things back. */
async function asRestricted<T>(fn: () => Promise<T>): Promise<T> {
  const was = k.db.runAs;
  k.db.runAs = 'ib_auth';
  try { return await fn(); } finally { k.db.runAs = was; }
}
const asApp = (sql: string, params: unknown[] = []) => asRestricted(() => k.db.tx((q) => q(sql, params)));

describe('the restricted application login (migration 0007)', () => {
  it('is recognised as restricted, and the owner login is flagged as too powerful', async () => {
    const owner = await inspectLogin({ ...k.db, tx: (fn: any) => k.owner(fn) } as any);
    expect(owner.problems.join(' ')).toMatch(/superuser/);
    const app = await asRestricted(() => inspectLogin(k.db));
    expect(app).toEqual({ user: 'ib_auth', problems: [] });
  });

  it('cannot change the structure, switch off the protections, or empty the books', async () => {
    await expect(asApp('alter table journal_lines disable trigger all')).rejects.toThrow(/must be owner/i);
    await expect(asApp('alter table journal_entries disable row level security')).rejects.toThrow(/must be owner/i);
    await expect(asApp('drop trigger journal_lines_immutable on journal_lines')).rejects.toThrow(/must be owner|does not exist/i);
    await expect(asApp('drop table users')).rejects.toThrow(/must be owner/i);
    await expect(asApp('truncate journal_lines')).rejects.toThrow(/permission denied/i);
    await expect(asApp('truncate users')).rejects.toThrow(/permission denied/i);
    await expect(asApp('create table smuggled (a int)')).rejects.toThrow(/permission denied/i);
    await expect(asApp('create role evil superuser')).rejects.toThrow(/permission denied/i);
    await expect(asApp('alter role ib_auth superuser')).rejects.toThrow(/permission denied/i);
  });

  it('cannot rewrite posted books or the audit trail, even though it can run the application', async () => {
    await expect(asApp('update journal_lines set debit = 0')).rejects.toThrow(/permission denied/i);
    await expect(asApp('delete from journal_entries')).rejects.toThrow(/permission denied/i);
    await expect(asApp('delete from audit_log')).rejects.toThrow(/permission denied/i);
    await expect(asApp('update security_events set event = \'x\'')).rejects.toThrow(/permission denied/i);
    await expect(asApp('delete from security_events')).rejects.toThrow(/permission denied/i);
  });

  it('can do exactly what sign-in and user administration need', async () => {
    expect((await asApp('select count(*)::int n from users'))[0].n).toBeGreaterThan(0);
    expect((await asApp('select count(*)::int n from sessions'))[0].n).toBeGreaterThanOrEqual(0);
    await asApp(`insert into security_events (event, ip) values ('hardening_test', 'test')`);
    // every company is visible to the sign-in code (to list a person's companies) but companies cannot be added or removed
    expect((await asApp('select count(*)::int n from companies'))[0].n).toBe(2);
    await expect(asApp(`insert into companies (name) values ('Rogue Co')`)).rejects.toThrow(/permission denied|row-level security/i);
    await expect(asApp('delete from companies')).rejects.toThrow(/permission denied/i);
  });

  it('runs the real application: sign in, two-step set-up, posting, reports and user administration all work under it', async () => {
    await asRestricted(async () => {
      const cookie = await k.login('admin');
      const me = await k.call('GET', '/api/auth/me', { cookie });
      expect(me.body.companies).toHaveLength(2);
      const cust = await k.call('POST', '/api/parties', { cookie, body: { kind: 'customer', name: 'Restricted Test Customer' } });
      expect(cust.status).toBe(200);
      const accounts = (await k.call('GET', '/api/accounts', { cookie })).body as any[];
      const id = (code: string) => accounts.find((a) => a.code === code).id;
      const je = await k.call('POST', '/api/journals', { cookie, body: { date: dubaiToday(), narration: 'Capital', lines: [{ accountId: id('1010'), debit: 100_000, credit: 0 }, { accountId: id('3010'), debit: 0, credit: 100_000 }] } });
      expect(je.status).toBe(200);
      const tb = await k.call('GET', '/api/reports/trial-balance', { cookie });
      expect(tb.status).toBe(200);
      expect((await k.call('GET', '/api/members', { cookie })).status).toBe(200);
      const setup = await k.call('POST', '/api/auth/2fa/setup', { cookie, body: { password: PW } });
      expect(setup.status).toBe(200);
      expect((await k.call('POST', '/api/auth/logout', { cookie })).status).toBe(200);
    });
  });

  it('still sees no company data without a company: row-level security stays fail-closed for this login', async () => {
    expect((await k.owner((q) => q('select count(*)::int n from accounts')))[0].n).toBeGreaterThan(0);
    expect((await asApp('select count(*)::int n from accounts'))[0].n).toBe(0);
    expect((await asApp('select count(*)::int n from journal_entries'))[0].n).toBe(0);
  });
});

describe('response headers and public files', () => {
  it('adds the privacy and browser-feature headers to every response and leaks no server details', async () => {
    for (const url of ['/api/health', '/robots.txt', '/no-such-page']) {
      const r = await k.call('GET', url);
      expect(r.headers['x-robots-tag'], url).toBe('noindex, nofollow, noarchive');
      expect(r.headers['permissions-policy'], url).toContain('camera=()');
      expect(r.headers['x-content-type-options'], url).toBe('nosniff');
      expect(r.headers['x-powered-by'], url).toBeUndefined();
      expect(r.headers['server'], url).toBeUndefined();
    }
    const h = (await k.call('GET', '/api/health')).headers;
    expect(h['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(h['content-security-policy']).toContain("script-src 'self'");
    expect(h['cache-control']).toBe('no-store');
  });

  it('serves robots.txt that disallows everything', async () => {
    const r = await k.call('GET', '/robots.txt');
    expect(r.status).toBe(200);
    expect(r.body).toContain('Disallow: /');
  });

  it('unknown API paths and wrong methods give a plain 404 with no detail', async () => {
    const r = await k.call('GET', '/api/does-not-exist', { cookie: await k.login('admin') });
    expect(r.status).toBe(404);
    expect(r.body).toEqual({ error: 'Not found', code: 'not_found' });
    expect((await k.call('GET', '/api/does-not-exist')).status).toBe(401); // not even the existence of paths is shown to visitors
  });
});

describe('host names', () => {
  it('only answers to the configured names (plus localhost), otherwise 421', async () => {
    const app = await buildApp({ db: k.db, config: { ...baseConfig(), allowedHosts: ['books.example.ae'] } });
    await app.ready();
    const get = (host: string) => app.inject({ method: 'GET', url: '/api/health', headers: { host } });
    expect((await get('books.example.ae')).statusCode).toBe(200);
    expect((await get('BOOKS.example.ae:443')).statusCode).toBe(200);
    expect((await get('localhost:5080')).statusCode).toBe(200);
    expect((await get('evil.example.com')).statusCode).toBe(421);
    expect((await get('books.example.ae.evil.com')).statusCode).toBe(421);
    await app.close();
  });

  it('answers to any name when none is configured (local use)', async () => {
    const r = await k.app.inject({ method: 'GET', url: '/api/health', headers: { host: 'anything.test' } });
    expect(r.statusCode).toBe(200);
  });
});

describe('overall rate limit', () => {
  it('stops one address flooding the API, but never limits the web files', async () => {
    const app = await buildApp({ db: k.db, config: baseConfig(), apiPerMinute: 4, loginPerMinute: 1000 });
    await app.ready();
    const codes: number[] = [];
    for (let i = 0; i < 7; i++) codes.push((await app.inject({ method: 'GET', url: '/api/health' })).statusCode);
    expect(codes).toEqual([200, 200, 200, 200, 429, 429, 429]);
    const limited = await app.inject({ method: 'GET', url: '/api/health' });
    expect(JSON.parse(limited.body)).toEqual({ error: 'Too many requests, slow down', code: 'rate_limited' });
    for (let i = 0; i < 10; i++) expect((await app.inject({ method: 'GET', url: '/robots.txt' })).statusCode).toBe(200);
    await app.close();
  });

  it('is off by default outside production', async () => {
    for (let i = 0; i < 30; i++) expect((await k.call('GET', '/api/health')).status).toBe(200);
  });
});

describe('session cookie over HTTPS', () => {
  it('uses the __Host- prefix with Secure, HttpOnly, Path=/ and no Domain, and works end to end', async () => {
    const app = await buildApp({ db: k.db, config: { ...baseConfig(), production: true, cookieSecure: true }, loginPerMinute: 1000 });
    await app.ready();
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'x-ib-csrf': '1' }, payload: { email: 'admin@alpha.test', password: PW } });
    expect(login.statusCode).toBe(200);
    const sc = String(login.headers['set-cookie']);
    expect(sc).toMatch(/^__Host-ib_session=/);
    expect(sc).toMatch(/;\s*Secure/i);
    expect(sc).toMatch(/;\s*HttpOnly/i);
    expect(sc).toMatch(/;\s*Path=\//i);
    expect(sc).toMatch(/SameSite=Lax/i);
    expect(sc).not.toMatch(/Domain=/i);
    expect(login.headers['strict-transport-security']).toContain('max-age=31536000');
    const cookie = sc.split(';')[0];
    expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })).statusCode).toBe(200);
    // the plain-named cookie is NOT accepted in this mode (that is the whole point of the prefix)
    const plain = cookie.replace('__Host-', '');
    expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: plain } })).statusCode).toBe(401);
    const out = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { 'x-ib-csrf': '1', cookie } });
    expect(String(out.headers['set-cookie'])).toMatch(/^__Host-ib_session=;/);
    expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })).statusCode).toBe(401);
    await app.close();
  });
});

describe('settings', () => {
  it('reads the two database logins, the host list and the strict switch from the environment', () => {
    const c = loadConfig({
      DATA_DIR: mkdtempSync(join(tmpdir(), 'ib-c-')),
      DATABASE_URL: 'postgres://app@db/books',
      DATABASE_OWNER_URL: 'postgres://owner@db/books',
      REQUIRE_RESTRICTED_DB: 'true',
      ALLOWED_HOSTS: ' Books.Example.ae , www.books.example.ae ',
    } as any);
    expect(c.databaseUrl).toBe('postgres://app@db/books');
    expect(c.databaseOwnerUrl).toBe('postgres://owner@db/books');
    expect(c.requireRestrictedDb).toBe(true);
    expect(c.allowedHosts).toEqual(['books.example.ae', 'www.books.example.ae']);
    const d = baseConfig();
    expect([d.requireRestrictedDb, d.allowedHosts, d.databaseOwnerUrl]).toEqual([false, [], undefined]);
  });
});
