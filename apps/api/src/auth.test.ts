import { beforeAll, describe, expect, it } from 'vitest';
import { makeKit, PW, type Kit } from './testkit';

let k: Kit;
beforeAll(async () => {
  k = await makeKit();
}, 60_000);

describe('authentication', () => {
  it('rejects unauthenticated access to the API', async () => {
    expect((await k.call('GET', '/api/auth/me')).status).toBe(401);
    expect((await k.call('GET', '/api/health')).status).toBe(200); // public
  });

  it('login sets an httpOnly, SameSite cookie and /me shows only my companies', async () => {
    const r = await k.call('POST', '/api/auth/login', { body: { email: 'acc@alpha.test', password: PW } });
    expect(r.status).toBe(200);
    const sc = String(r.headers['set-cookie']);
    expect(sc).toMatch(/HttpOnly/i);
    expect(sc).toMatch(/SameSite=Lax/i);
    const cookie = sc.split(';')[0];
    const me = await k.call('GET', '/api/auth/me', { cookie });
    expect(me.body.companies.map((c: any) => c.name)).toEqual(['Alpha Interiors LLC']);
    expect(me.body.companyId).toBe(k.companyA); // single company is auto-selected
    expect(me.body.role).toBe('accountant');
  });

  it('gives the same answer for a wrong password and an unknown user (no enumeration)', async () => {
    const a = await k.call('POST', '/api/auth/login', { body: { email: 'acc@alpha.test', password: 'wrong-wrong-wrong' } });
    const b = await k.call('POST', '/api/auth/login', { body: { email: 'nobody@alpha.test', password: 'wrong-wrong-wrong' } });
    expect(a.status).toBe(401);
    expect(b.status).toBe(401);
    expect(a.body).toEqual(b.body);
  });

  it('locks the account after 5 failures, even for the correct password', async () => {
    for (let i = 0; i < 5; i++) await k.call('POST', '/api/auth/login', { body: { email: 'viewer@alpha.test', password: 'bad-bad-bad-bad' } });
    const r = await k.call('POST', '/api/auth/login', { body: { email: 'viewer@alpha.test', password: PW } });
    expect(r.status).toBe(401);
    const ev = await k.db.tx((q) => q(`select count(*)::int n from security_events where event = 'login_failed'`));
    expect(ev[0].n).toBeGreaterThanOrEqual(6);
  });

  it('logout revokes the session server-side', async () => {
    const cookie = await k.login('clerk');
    expect((await k.call('GET', '/api/auth/me', { cookie })).status).toBe(200);
    await k.call('POST', '/api/auth/logout', { cookie });
    expect((await k.call('GET', '/api/auth/me', { cookie })).status).toBe(401); // the old cookie is dead
  });

  it('a session cookie is not stored in clear: only its hash is in the database', async () => {
    const cookie = await k.login('hr');
    const token = cookie.split('=')[1];
    const rows = await k.db.tx((q) => q('select token_hash from sessions'));
    expect(rows.some((r) => r.token_hash === token)).toBe(false);
  });
});

describe('CSRF and headers', () => {
  it('blocks state-changing requests without the CSRF header, and cross-origin ones', async () => {
    const cookie = await k.login('admin');
    expect((await k.call('POST', '/api/auth/company', { cookie, csrf: false, body: { companyId: k.companyA } })).status).toBe(403);
    expect((await k.call('POST', '/api/auth/company', { cookie, body: { companyId: k.companyA }, headers: { origin: 'https://evil.example', host: 'localhost' } })).status).toBe(403);
    expect((await k.call('POST', '/api/auth/company', { cookie, body: { companyId: k.companyA } })).status).toBe(200);
  });

  it('sets security headers and forbids caching of API responses', async () => {
    const r = await k.call('GET', '/api/health');
    expect(r.headers['content-security-policy']).toMatch(/default-src 'self'/);
    expect(r.headers['content-security-policy']).toMatch(/frame-ancestors 'none'/);
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['cache-control']).toBe('no-store');
  });
});

describe('company switching', () => {
  it('only lets you switch to a company you belong to', async () => {
    const cookie = await k.login('accpay');
    const r = await k.call('POST', '/api/auth/company', { cookie, body: { companyId: k.companyB } });
    expect(r.status).toBe(403);
    const me = await k.call('GET', '/api/auth/me', { cookie });
    expect(me.body.companyId).toBe(k.companyA);
  });

  it('an admin of both companies can switch, and permissions follow the company', async () => {
    const cookie = await k.login('admin');
    expect((await k.call('POST', '/api/auth/company', { cookie, body: { companyId: k.companyB } })).status).toBe(200);
    const me = await k.call('GET', '/api/auth/me', { cookie });
    expect(me.body.companyId).toBe(k.companyB);
    expect(me.body.perms).toContain('users.manage');
  });
});

describe('permissions matrix', () => {
  it('payroll access is not implied by being an accountant', async () => {
    const acc = await k.call('GET', '/api/auth/me', { cookie: await k.login('accountant') });
    expect(acc.body.perms).not.toContain('payroll.access');
    const accpay = await k.call('GET', '/api/auth/me', { cookie: await k.login('accpay') });
    expect(accpay.body.perms).toContain('payroll.access');
    const hr = await k.call('GET', '/api/auth/me', { cookie: await k.login('hr') });
    expect(hr.body.perms).toContain('payroll.access');
    expect(hr.body.perms).not.toContain('sales.post');
    const clerk = await k.call('GET', '/api/auth/me', { cookie: await k.login('clerk') });
    expect(clerk.body.perms).not.toContain('sales.post');
    expect(clerk.body.perms).not.toContain('reports.read');
  });
});

describe('password change', () => {
  it('enforces the policy and signs out other sessions', async () => {
    const c1 = await k.login('accountant');
    const c2 = await k.login('accountant');
    const weak = await k.call('POST', '/api/auth/password', { cookie: c1, body: { currentPassword: PW, newPassword: 'short' } });
    expect(weak.status).toBe(400);
    const wrong = await k.call('POST', '/api/auth/password', { cookie: c1, body: { currentPassword: 'nope-nope-nope', newPassword: 'A-Fresh-Long-Passphrase-9' } });
    expect(wrong.status).toBe(400);
    const ok = await k.call('POST', '/api/auth/password', { cookie: c1, body: { currentPassword: PW, newPassword: 'A-Fresh-Long-Passphrase-9' } });
    expect(ok.status).toBe(200);
    expect((await k.call('GET', '/api/auth/me', { cookie: c2 })).status).toBe(401);
    expect((await k.call('GET', '/api/auth/me', { cookie: c1 })).status).toBe(200);
    // restore for later tests
    await k.call('POST', '/api/auth/password', { cookie: c1, body: { currentPassword: 'A-Fresh-Long-Passphrase-9', newPassword: PW } });
  });
});

describe('rate limiting', () => {
  it('throttles repeated login attempts per IP', async () => {
    const small = await makeKit({ loginPerMinute: 3 });
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await small.call('POST', '/api/auth/login', { body: { email: 'x@y.test', password: 'whatever-whatever' } })).status);
    expect(codes).toContain(429);
  }, 60_000);
});
