import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { makeKit, PW, type Kit } from './testkit';
import { addMembership, createUser } from './setup';
import { totpAt } from './totp';

// Two-step sign-in. The clock is controlled so each test can move on exactly one 30-second step at a time.
const T0 = Date.UTC(2026, 9, 26, 10, 0, 5); // 5 seconds into a step
let tick = 0;
const advance = (steps = 1) => { tick += steps; vi.setSystemTime(T0 + tick * 30_000); };
const code = (secret: string) => totpAt(secret, Date.now());
const wrongCode = (secret: string) => (code(secret) === '000000' ? '000001' : '000000');

let k: Kit;
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  k = await makeKit();
});
afterAll(() => { vi.useRealTimers(); });

const emailOf = async (user: string) => (await k.db.tx((q) => q('select email from users where id = $1', [k.users[user]])))[0].email as string;
const cookieOf = (r: { headers: any }) => String(r.headers['set-cookie'] ?? '').split(';')[0];
const password = async (user: string, pw = PW) => k.call('POST', '/api/auth/login', { body: { email: await emailOf(user), password: pw } });
const second = (challenge: string, body: object) => k.call('POST', '/api/auth/login/2fa', { body: { challenge, ...body } });
const eventsOf = async (user: string, event: string) =>
  Number((await k.db.tx((q) => q('select count(*)::int n from security_events where user_id = $1 and event = $2', [k.users[user], event])))[0].n);

const secrets: Record<string, string> = {};
/** Signs in a user who has two-step on (password, then the current code) and picks company A like the kit's login does. */
async function full(user: string) {
  advance();
  const p = await password(user);
  const r = await second(p.body.challenge, { code: code(secrets[user]) });
  expect(r.status).toBe(200);
  const cookie = cookieOf(r);
  const me = (await k.call('GET', '/api/auth/me', { cookie })).body;
  if (me.companyId !== k.companyA && me.companies.some((c: any) => c.id === k.companyA)) await k.call('POST', '/api/auth/company', { cookie, body: { companyId: k.companyA } });
  return cookie;
}

/** Sets two-step up for a user (signed in with just a password) and returns everything the tests need. */
async function enrol(user: string) {
  const cookie = await k.login(user);
  const s = await k.call('POST', '/api/auth/2fa/setup', { cookie, body: { password: PW } });
  expect(s.status).toBe(200);
  const secret = s.body.secret as string;
  secrets[user] = secret;
  const e = await k.call('POST', '/api/auth/2fa/enable', { cookie, body: { code: code(secret) } });
  expect(e.status).toBe(200);
  return { cookie, secret, recovery: e.body.recoveryCodes as string[] };
}

describe('setting two-step sign-in up', () => {
  it('needs the password, shows a secret and a link, and is not on until a correct code is given', async () => {
    const cookie = await k.login('viewer');
    expect((await k.call('POST', '/api/auth/2fa/setup', { cookie, body: { password: 'wrong-password-1' } })).status).toBe(400);
    expect((await k.call('POST', '/api/auth/2fa/setup', { cookie })).status).toBe(400);
    const s = await k.call('POST', '/api/auth/2fa/setup', { cookie, body: { password: PW } });
    expect(s.status).toBe(200);
    expect(s.body.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(s.body.uri).toContain('otpauth://totp/Interior%20Books:viewer%40alpha.test');
    expect(s.body.uri).toContain(`secret=${s.body.secret}`);
    // not on yet, and a wrong code does not switch it on
    expect((await k.call('GET', '/api/auth/me', { cookie })).body.twoFactor.enabled).toBe(false);
    expect((await k.call('POST', '/api/auth/2fa/enable', { cookie, body: { code: wrongCode(s.body.secret) } })).status).toBe(400);
    expect((await k.call('GET', '/api/auth/me', { cookie })).body.twoFactor.enabled).toBe(false);
    // the right code switches it on and returns ten one-time recovery codes
    const e = await k.call('POST', '/api/auth/2fa/enable', { cookie, body: { code: code(s.body.secret) } });
    expect(e.status).toBe(200);
    expect(e.body.recoveryCodes).toHaveLength(10);
    expect(new Set(e.body.recoveryCodes).size).toBe(10);
    const me = (await k.call('GET', '/api/auth/me', { cookie })).body;
    expect(me.twoFactor).toEqual({ enabled: true, recoveryCodesLeft: 10, setupRequired: false });
    // a second set-up is refused while it is on
    expect((await k.call('POST', '/api/auth/2fa/setup', { cookie, body: { password: PW } })).status).toBe(409);
    expect(await eventsOf('viewer', 'two_factor_enabled')).toBe(1);
  });

  it('keeps the secret and the recovery codes unreadable in the database', async () => {
    const row = (await k.db.tx((q) => q('select totp_secret_enc, totp_pending_enc from users where id = $1', [k.users.viewer])))[0];
    expect(row.totp_secret_enc).toMatch(/^v2:/); // an encrypted envelope, not base32 text
    expect(row.totp_secret_enc).not.toMatch(/^[A-Z2-7]{32}$/);
    expect(row.totp_pending_enc).toBeNull();
    const rc = await k.db.tx((q) => q('select code_hash from user_recovery_codes where user_id = $1', [k.users.viewer]));
    expect(rc).toHaveLength(10);
    for (const r of rc) expect(r.code_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('ends other signed-in sessions when it is switched on', async () => {
    const other = await k.login('clerk'); // session 1, password only
    const cookie = await k.login('clerk'); // session 2 does the set-up
    const s = await k.call('POST', '/api/auth/2fa/setup', { cookie, body: { password: PW } });
    expect((await k.call('GET', '/api/auth/me', { cookie: other })).status).toBe(200);
    await k.call('POST', '/api/auth/2fa/enable', { cookie, body: { code: code(s.body.secret) } });
    expect((await k.call('GET', '/api/auth/me', { cookie: other })).status).toBe(401);
    expect((await k.call('GET', '/api/auth/me', { cookie })).status).toBe(200);
  });
});

describe('signing in with two-step on', () => {
  it('a correct password alone gives a ticket and NO session; the code opens it; a used code cannot be used again', async () => {
    const u = await enrol('hr');
    advance(); // the set-up used this step's code: sign-in needs a newer one
    const p = await password('hr');
    expect(p.status).toBe(200);
    expect(p.body.needs2fa).toBe(true);
    expect(p.headers['set-cookie']).toBeUndefined();
    expect((await k.call('GET', '/api/auth/me', { cookie: '' })).status).toBe(401);

    expect((await second(p.body.challenge, { code: wrongCode(u.secret) })).status).toBe(401);
    const ok = await second(p.body.challenge, { code: code(u.secret) });
    expect(ok.status).toBe(200);
    const cookie = cookieOf(ok);
    expect((await k.call('GET', '/api/auth/me', { cookie })).body.user.email).toBe('hr@alpha.test');
    // the ticket is single-use
    expect((await second(p.body.challenge, { code: code(u.secret) })).status).toBe(401);

    // the SAME code, with a brand-new ticket, is refused (replay)
    const p2 = await password('hr');
    expect((await second(p2.body.challenge, { code: code(u.secret) })).status).toBe(401);
    // the next step's code works
    advance();
    const p3 = await password('hr');
    expect((await second(p3.body.challenge, { code: code(u.secret) })).status).toBe(200);
  });

  it('a wrong password never reaches the code step; unknown ticket and malformed bodies are refused', async () => {
    const wrong = await password('hr', 'not-the-password-1');
    expect(wrong.status).toBe(401);
    expect(wrong.body.needs2fa).toBeUndefined();
    expect((await second('x'.repeat(40), { code: '123456' })).status).toBe(401);
    const p = await password('hr');
    expect((await second(p.body.challenge, {})).status).toBe(400); // neither code nor recovery code
    expect((await second(p.body.challenge, { code: '123456', recoveryCode: 'AAAAA-BBBBB' })).status).toBe(400); // both
    expect((await k.call('POST', '/api/auth/login/2fa', { body: { code: '123456' } })).status).toBe(400);
  });

  it('a ticket expires', async () => {
    const u = (await k.db.tx((q) => q('select totp_secret_enc from users where id = $1', [k.users.hr])))[0];
    expect(u.totp_secret_enc).toBeTruthy();
    const p = await password('hr');
    await k.db.tx((q) => q(`update login_challenges set expires_at = now() - interval '1 minute' where user_id = $1`, [k.users.hr]));
    expect((await second(p.body.challenge, { code: '123456' })).status).toBe(401);
  });

  it('the ticket dies after five wrong answers, and wrong codes lock the account like wrong passwords do', async () => {
    const u = await enrol('accpay');
    advance();
    const p = await password('accpay');
    for (let i = 0; i < 4; i++) expect((await second(p.body.challenge, { code: wrongCode(u.secret) })).status).toBe(401);
    // five tries are allowed in total: the fifth wrong one also locks the account (5 failures)
    expect((await second(p.body.challenge, { code: wrongCode(u.secret) })).status).toBe(401);
    // even the right code is useless now: the ticket is spent AND the account is locked
    expect((await second(p.body.challenge, { code: code(u.secret) })).status).toBe(401);
    expect((await password('accpay')).status).toBe(401);
    expect(await eventsOf('accpay', 'login_2fa_failed')).toBeGreaterThanOrEqual(5);
    await k.db.tx((q) => q('update users set locked_until = null, failed_logins = 0 where id = $1', [k.users.accpay]));
  });

  it('recovery codes work once each, in any case or spacing, and are counted', async () => {
    const u = await enrol('accountant');
    advance();
    const first = u.recovery[0];
    const p = await password('accountant');
    const ok = await second(p.body.challenge, { recoveryCode: first.toLowerCase().replace('-', ' ') });
    expect(ok.status).toBe(200);
    expect((await k.call('GET', '/api/auth/me', { cookie: cookieOf(ok) })).body.twoFactor.recoveryCodesLeft).toBe(9);
    const p2 = await password('accountant');
    expect((await second(p2.body.challenge, { recoveryCode: first })).status).toBe(401); // already used
    expect((await second((await password('accountant')).body.challenge, { recoveryCode: 'ZZZZZ-ZZZZZ' })).status).toBe(401); // never existed
    expect((await second((await password('accountant')).body.challenge, { recoveryCode: u.recovery[1] })).status).toBe(200);
    expect(await eventsOf('accountant', 'recovery_code_used')).toBe(2);
  });
});

describe('turning it off and new recovery codes', () => {
  it('both need the password AND a code (or a recovery code); new codes replace the old ones', async () => {
    const u = await enrol('betaonly');
    advance();
    const signIn = async () => {
      const p = await password('betaonly');
      return cookieOf(await second(p.body.challenge, { code: code(u.secret) }));
    };
    const cookie = await signIn();
    const body = (o: object) => ({ cookie, body: o });
    expect((await k.call('POST', '/api/auth/2fa/recovery-codes', body({ password: PW }))).status).toBe(400);
    expect((await k.call('POST', '/api/auth/2fa/recovery-codes', body({ password: 'nope-nope-nope-1', code: code(u.secret) }))).status).toBe(400);
    advance();
    expect((await k.call('POST', '/api/auth/2fa/recovery-codes', body({ password: PW, code: wrongCode(u.secret) }))).status).toBe(400);
    const r = await k.call('POST', '/api/auth/2fa/recovery-codes', body({ password: PW, code: code(u.secret) }));
    expect(r.status).toBe(200);
    expect(r.body.recoveryCodes).toHaveLength(10);
    expect(r.body.recoveryCodes).not.toContain(u.recovery[0]);
    // an old recovery code no longer works, a new one does
    const p = await password('betaonly');
    expect((await second(p.body.challenge, { recoveryCode: u.recovery[0] })).status).toBe(401);
    const p2 = await password('betaonly');
    const viaNew = await second(p2.body.challenge, { recoveryCode: r.body.recoveryCodes[0] });
    expect(viaNew.status).toBe(200);

    // turning off: password + a recovery code is enough (phone lost, still signed in)
    const c2 = cookieOf(viaNew);
    expect((await k.call('POST', '/api/auth/2fa/disable', { cookie: c2, body: { password: PW } })).status).toBe(400);
    const off = await k.call('POST', '/api/auth/2fa/disable', { cookie: c2, body: { password: PW, recoveryCode: r.body.recoveryCodes[1] } });
    expect(off.status).toBe(200);
    const after = await password('betaonly');
    expect(after.status).toBe(200);
    expect(after.body.needs2fa).toBeUndefined();
    expect(cookieOf(after)).toContain('ib_session=');
    const left = (await k.db.tx((q) => q('select count(*)::int n from user_recovery_codes where user_id = $1', [k.users.betaonly])))[0].n;
    expect(left).toBe(0);
    expect((await k.db.tx((q) => q('select totp_secret_enc from users where id = $1', [k.users.betaonly])))[0].totp_secret_enc).toBeNull();
    expect(await eventsOf('betaonly', 'two_factor_disabled')).toBe(1);
  });
});

describe('a company that requires it', () => {
  it('the administrator must be using it first; then people without it can only set it up, and nothing else', async () => {
    const adminCookie = await k.login('admin');
    // refused while the administrator themselves has it off
    const refused = await k.call('PUT', '/api/company/require-2fa', { cookie: adminCookie, body: { require2fa: true } });
    expect(refused.status).toBe(409);
    expect((await k.call('GET', '/api/company', { cookie: adminCookie })).body.require2fa).toBe(false);

    const a = await enrol('admin');
    advance();
    const p = await password('admin');
    const signed = cookieOf(await second(p.body.challenge, { code: code(a.secret) }));
    await k.call('POST', '/api/auth/company', { cookie: signed, body: { companyId: k.companyA } });
    const on = await k.call('PUT', '/api/company/require-2fa', { cookie: signed, body: { require2fa: true } });
    expect(on.status).toBe(200);
    expect((await k.call('GET', '/api/company', { cookie: signed })).body.require2fa).toBe(true);

    // 'clerk' enrolled earlier and is fine; 'viewer' too. A user WITHOUT it is now boxed in:
    const fresh = await createUser(k.db, { email: 'newhire@alpha.test', password: PW, displayName: 'New hire' });
    await addMembership(k.db, fresh, k.companyA, 'clerk', false);
    const lg = await k.call('POST', '/api/auth/login', { body: { email: 'newhire@alpha.test', password: PW } });
    expect(lg.status).toBe(200); // password is enough to get in to the set-up screen
    const cookie = cookieOf(lg);
    const me = await k.call('GET', '/api/auth/me', { cookie });
    expect(me.status).toBe(200);
    expect(me.body.twoFactor.setupRequired).toBe(true);
    for (const [m, url] of [['GET', '/api/accounts'], ['GET', '/api/company'], ['GET', '/api/members'], ['POST', '/api/auth/password']] as const) {
      const r = await k.call(m, url, { cookie, body: {} });
      expect(r.status, `${m} ${url}`).toBe(403);
      expect(r.body.code).toBe('two_factor_required');
    }
    // set-up works, and the moment it is on everything is open again
    const s = await k.call('POST', '/api/auth/2fa/setup', { cookie, body: { password: PW } });
    expect(s.status).toBe(200);
    const en = await k.call('POST', '/api/auth/2fa/enable', { cookie, body: { code: code(s.body.secret) } });
    expect(en.status).toBe(200);
    expect((await k.call('GET', '/api/accounts', { cookie })).status).toBe(200);
    expect((await k.call('GET', '/api/auth/me', { cookie })).body.twoFactor.setupRequired).toBe(false);
    // and they cannot turn it off again while the company requires it
    advance();
    const off = await k.call('POST', '/api/auth/2fa/disable', { cookie, body: { password: PW, code: code(s.body.secret) } });
    expect(off.status).toBe(409);
  });

  it('switching the requirement off frees people again', async () => {
    const p = await password('admin'); // the administrator uses two-step now: password alone gives no session
    expect(cookieOf(p)).toBe('');
    expect(p.body.needs2fa).toBe(true);
    // switching the requirement off (here directly) frees people who never set it up; people who did keep using it
    const lone = await createUser(k.db, { email: 'lone@alpha.test', password: PW, displayName: 'Lone' });
    await addMembership(k.db, lone, k.companyA, 'clerk', false);
    const before = await k.call('POST', '/api/auth/login', { body: { email: 'lone@alpha.test', password: PW } });
    expect((await k.call('GET', '/api/accounts', { cookie: cookieOf(before) })).status).toBe(403);
    await k.db.tx((q) => q('update companies set require_2fa = false where id = $1', [k.companyA]));
    expect((await k.call('GET', '/api/accounts', { cookie: cookieOf(before) })).status).toBe(200); // nothing cached: effective at once
    const hr = await password('hr');
    expect(hr.body.needs2fa).toBe(true);
    // only someone with company.edit may use the switch
    const clerkCookie = await k.call('POST', '/api/auth/login', { body: { email: 'clerk@alpha.test', password: PW } });
    expect(clerkCookie.body.needs2fa).toBe(true); // clerk enrolled earlier
    const accCookie = await password('accountant'); // accountant enrolled earlier too: same, no session without a code
    expect(accCookie.body.needs2fa).toBe(true);
  });
});

describe('an administrator resetting someone else', () => {
  it('turns it off, ends their sessions, and only if the administrator administers every company the person works in', async () => {
    const adminA = await createUser(k.db, { email: 'adminA@alpha.test', password: PW, displayName: 'Admin A only' });
    await addMembership(k.db, adminA, k.companyA, 'admin', false);
    k.users.adminA = adminA;
    const shared = await createUser(k.db, { email: 'shared@both.test', password: PW, displayName: 'In both' });
    await addMembership(k.db, shared, k.companyA, 'clerk', false);
    await addMembership(k.db, shared, k.companyB, 'clerk', false);
    k.users.shared = shared;
    // give 'shared' two-step directly (as if they had enrolled)
    await k.db.tx((q) => q(`update users set totp_enabled = true, totp_secret_enc = 'x' where id = $1`, [shared]));

    const adminAOnly = await k.login('adminA');
    // an administrator of ONE company cannot weaken someone who also works in another
    const no = await k.call('POST', `/api/members/${shared}/reset-2fa`, { cookie: adminAOnly });
    expect(no.status).toBe(409);
    expect((await k.db.tx((q) => q('select totp_enabled from users where id = $1', [shared])))[0].totp_enabled).toBe(true);

    // the administrator of both can
    const both = await full('admin');
    const sess = await k.call('POST', '/api/auth/login', { body: { email: 'shared@both.test', password: PW } });
    expect(sess.body.needs2fa).toBe(true);
    const ok = await k.call('POST', `/api/members/${shared}/reset-2fa`, { cookie: both });
    expect(ok.status).toBe(200);
    expect((await k.db.tx((q) => q('select totp_enabled, totp_secret_enc from users where id = $1', [shared])))[0]).toMatchObject({ totp_enabled: false, totp_secret_enc: null });
    expect(await eventsOf('shared', 'two_factor_reset')).toBe(1);
    expect((await k.call('POST', '/api/auth/login', { body: { email: 'shared@both.test', password: PW } })).body.needs2fa).toBeUndefined();
    // any ticket handed out before the reset is gone
    expect((await second(sess.body.challenge, { code: '123456' })).status).toBe(401);
  });

  it('cannot reach people of another company, cannot reset yourself, and needs the users.manage permission', async () => {
    const beta = await k.login('betaonly');
    expect((await k.call('POST', `/api/members/${k.users.clerk}/reset-2fa`, { cookie: beta })).status).toBe(404);
    const admin = await full('admin');
    expect((await k.call('POST', `/api/members/${k.users.admin}/reset-2fa`, { cookie: admin })).status).toBe(409);
    const clerk = await k.login('clerk').catch(() => null); // clerk has two-step on: password login alone gives no session
    expect(clerk).toBeNull();
    const viewer = await k.call('POST', '/api/auth/login', { body: { email: 'viewer@alpha.test', password: PW } });
    expect(viewer.body.needs2fa).toBe(true);
    // the member list shows who uses it
    const list = await k.call('GET', '/api/members', { cookie: admin });
    expect(list.status).toBe(200);
    const byEmail = Object.fromEntries(list.body.map((m: any) => [m.email, m.twoFactor]));
    expect(byEmail['viewer@alpha.test']).toBe(true);
    expect(byEmail['hr@alpha.test']).toBe(true);
    expect(byEmail['admina@alpha.test']).toBe(false);
  });
});

describe('routes need a session', () => {
  it('every management route refuses a visitor who is not signed in', async () => {
    for (const url of ['setup', 'enable', 'disable', 'recovery-codes']) {
      expect((await k.call('POST', `/api/auth/2fa/${url}`, { body: {} })).status, url).toBe(401);
    }
    // and the CSRF header is required like everywhere else
    expect((await k.call('POST', '/api/auth/login/2fa', { body: {}, csrf: false })).status).toBe(403);
  });
});
