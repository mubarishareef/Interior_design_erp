import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Db } from '@interior-books/db';
import type { Config } from './config';
import { asAdmin, bad, forbidden, HttpError, parse, type Auth } from './context';
import { permsFor, type Role } from './perms';
import { dummyVerify, hashPassword, newToken, passwordPolicy, sha256, verifyPassword } from './security';
import { proveSecondFactor } from './secondfactor';

export const COOKIE = 'ib_session';
/**
 * Over HTTPS the cookie is named with the `__Host-` prefix: browsers then refuse to accept it unless it is Secure, has Path=/ and
 * no Domain, which stops another sub-domain (or an injected insecure page) from planting a session cookie of its own.
 */
export const cookieNameFor = (cfg: Config) => (cfg.cookieSecure ? `__Host-${COOKIE}` : COOKIE);
const ABSOLUTE_HOURS = 24;
const IDLE_HOURS = 8;
export const MAX_FAILS = 5;
export const LOCK_MINUTES = 15;
const CHALLENGE_MINUTES = 5;
const CHALLENGE_MAX_TRIES = 5;

const PUBLIC = new Set(['POST /api/auth/login', 'POST /api/auth/login/2fa', 'GET /api/health']);
/** While a company requires two-step sign-in and the person has not set it up, only these work (so they can finish setting it up). */
const SETUP_ONLY_OK = new Set(['GET /api/auth/me', 'POST /api/auth/logout', 'POST /api/auth/2fa/setup', 'POST /api/auth/2fa/enable']);
/** The path as the router will see it: percent-decoded, so /%61pi/... cannot slip past the /api/ checks. */
const apiPath = (url: string) => { const p = url.split('?')[0]; try { return decodeURIComponent(p); } catch { return p; } };

/** ONE atomic statement: parallel guesses cannot all read the same old counter and slip under the limit. True when this failure locked the account. */
export async function countPasswordFailure(db: Db, userId: string): Promise<boolean> {
  return !!(await asAdmin(db, (q) =>
    q(
      `update users set
          failed_logins = case when failed_logins + 1 >= $2 then 0 else failed_logins + 1 end,
          locked_until = case when failed_logins + 1 >= $2 then now() + ($3 || ' minutes')::interval else locked_until end
        where id = $1 returning (failed_logins = 0) as locked`,
      [userId, MAX_FAILS, String(LOCK_MINUTES)],
    ),
  ))[0]?.locked;
}

export async function event(db: Db, e: { userId?: string; email?: string; event: string; ip: string; detail?: string }) {
  await asAdmin(db, (q) =>
    q('insert into security_events (user_id, email, event, ip, detail) values ($1,$2,$3,$4,$5)', [e.userId ?? null, e.email ?? null, e.event, e.ip, e.detail ?? null]),
  ).catch(() => {});
}

/** Resolve the session cookie to an Auth object, re-reading the membership every request (role changes apply at once). */
export async function authenticate(db: Db, req: FastifyRequest, cookieName = COOKIE): Promise<Auth | null> {
  const token = req.cookies?.[cookieName];
  if (!token) return null;
  return asAdmin(db, async (q) => {
    const s = (
      await q(
        `select s.id, s.user_id, s.company_id, s.last_seen_at, u.email, u.display_name,
                (not u.totp_enabled and exists (select 1 from memberships mm join companies cc on cc.id = mm.company_id
                                                 where mm.user_id = u.id and mm.is_active and cc.require_2fa)) as setup_required
           from sessions s join users u on u.id = s.user_id
          where s.token_hash = $1 and not s.revoked and u.is_active
            and s.expires_at > now() and s.last_seen_at > now() - ($2 || ' hours')::interval`,
        [sha256(token), String(IDLE_HOURS)],
      )
    )[0];
    if (!s) return null;
    if (Date.now() - new Date(s.lastSeenAt).getTime() > 60_000) await q('update sessions set last_seen_at = now() where id = $1', [s.id]);
    let role: Role | undefined;
    let canPayroll = false;
    let companyId: string | null = s.companyId;
    if (companyId) {
      const m = (await q('select role, can_access_payroll, is_active from memberships where user_id = $1 and company_id = $2', [s.userId, companyId]))[0];
      if (m && m.isActive) {
        role = m.role;
        canPayroll = m.canAccessPayroll;
      } else companyId = null; // membership removed while signed in
    }
    return {
      userId: s.userId, email: s.email, displayName: s.displayName, sessionId: s.id, companyId,
      role, canAccessPayroll: canPayroll, perms: role ? permsFor(role, canPayroll) : new Set(), ip: req.ip,
      twoFactorSetupRequired: !!s.setupRequired,
    } as Auth;
  });
}

export const setCookie = (cfg: Config, reply: FastifyReply, token: string) =>
  reply.setCookie(cookieNameFor(cfg), token, { httpOnly: true, sameSite: 'lax', secure: cfg.cookieSecure, path: '/', maxAge: ABSOLUTE_HOURS * 3600 });

export function registerAuth(app: FastifyInstance, db: Db, cfg: Config, loginPerMinute: number) {
  // --- CSRF: state-changing requests need a custom header (cannot be sent cross-site without a CORS preflight, which we never allow)
  // and, when the browser sends Origin, it must be our own origin.
  app.addHook('onRequest', async (req) => {
    if (!apiPath(req.url).startsWith('/api/') || ['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return;
    if (req.headers['x-ib-csrf'] !== '1') throw forbidden('Missing CSRF header');
    const origin = req.headers.origin;
    if (origin) {
      const ok = [`http://${req.headers.host}`, `https://${req.headers.host}`, cfg.allowedOrigin].filter(Boolean);
      if (!ok.includes(origin)) throw forbidden('Cross-origin request blocked');
    }
  });

  app.addHook('preHandler', async (req) => {
    const path = apiPath(req.url);
    if (!path.startsWith('/api/') || PUBLIC.has(`${req.method} ${path}`)) return;
    const auth = await authenticate(db, req, cookieNameFor(cfg));
    if (!auth) throw new HttpError(401, 'Sign in required', 'unauthorized');
    if (auth.twoFactorSetupRequired && !SETUP_ONLY_OK.has(`${req.method} ${path}`))
      throw new HttpError(403, 'Your company requires two-step sign-in. Set it up in My account first.', 'two_factor_required');
    req.auth = auth;
  });

  // API responses are never cached by browsers or proxies.
  app.addHook('onSend', async (req, reply) => {
    if (apiPath(req.url).startsWith('/api/')) reply.header('Cache-Control', 'no-store');
  });

  app.get('/api/health', async () => ({ ok: true }));

  /** Counts one failure (wrong second-step code). ONE atomic statement; true when this failure locked the account. */
  const countFailure = (userId: string) => countPasswordFailure(db, userId);

  /**
   * Reserves one password attempt BEFORE the (slow) password check, in one atomic statement that also refuses a locked account.
   * Why before: if the failure were counted only after the check, a burst of parallel guesses would all pass the "is it locked?" test
   * while the first few were still being checked, and could test far more than five passwords. Reserving first means at most five
   * requests per lock window ever reach the password check. `lockStamp` is set when THIS reservation was the one that locked the account.
   */
  const reserveAttempt = async (userId: string): Promise<{ ok: boolean; lockStamp: unknown }> => {
    const r = (await asAdmin(db, (q) =>
      q(
        `update users set
            failed_logins = case when failed_logins + 1 >= $2 then 0 else failed_logins + 1 end,
            locked_until = case when failed_logins + 1 >= $2 then now() + ($3 || ' minutes')::interval else locked_until end
          where id = $1 and is_active and (locked_until is null or locked_until <= now())
          returning (failed_logins = 0) as locks_now, locked_until::text as locked_until`, // F-1 (migration fix, approved 2026-12-01): text keeps PostgreSQL's microseconds, so refundAttempt's equality matches; a JS Date would truncate to milliseconds
        [userId, MAX_FAILS, String(LOCK_MINUTES)],
      ),
    ))[0];
    return r ? { ok: true, lockStamp: r.locksNow ? r.lockedUntil : null } : { ok: false, lockStamp: null };
  };

  /** The password was right but the person still has the second step to do: give the reserved attempt back (and undo a lock that only this attempt caused). */
  const refundAttempt = (userId: string, lockStamp: unknown) =>
    asAdmin(db, (q) =>
      q(
        `update users set
            failed_logins = case when $2::timestamptz is not null and locked_until = $2::timestamptz then $3 - 1 else greatest(failed_logins - 1, 0) end,
            locked_until = case when $2::timestamptz is not null and locked_until = $2::timestamptz then null else locked_until end
          where id = $1`,
        [userId, lockStamp ?? null, MAX_FAILS],
      ),
    );

  /** The person has proved who they are (password, plus the code when they use two-step): open the session. */
  const openSession = async (req: FastifyRequest, reply: FastifyReply, userId: string, email: string) => {
    const token = newToken();
    const memberships = await asAdmin(db, async (q) => {
      await q('update users set failed_logins = 0, locked_until = null where id = $1', [userId]);
      const ms = await q(
        `select m.company_id, m.role, c.name from memberships m join companies c on c.id = m.company_id where m.user_id = $1 and m.is_active order by c.name`,
        [userId],
      );
      await q(`insert into sessions (token_hash, user_id, company_id, expires_at) values ($1,$2,$3, now() + ($4 || ' hours')::interval)`, [
        sha256(token), userId, ms.length === 1 ? ms[0].companyId : null, String(ABSOLUTE_HOURS),
      ]);
      return ms;
    });
    await event(db, { userId, email, event: 'login_ok', ip: req.ip });
    setCookie(cfg, reply, token);
    return { ok: true, companyId: memberships.length === 1 ? memberships[0].companyId : null };
  };

  const Login = z.object({ email: z.string().email().max(200), password: z.string().min(1).max(200) });
  app.post('/api/auth/login', { config: { rateLimit: { max: loginPerMinute, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { email: rawEmail, password } = parse(Login, req.body);
    const email = rawEmail.trim().toLowerCase();
    const fail = async (userId?: string, detail?: string) => {
      await event(db, { userId, email, event: 'login_failed', ip: req.ip, detail });
      return reply.code(401).send({ error: 'Invalid email or password, or the account is temporarily locked', code: 'unauthorized' });
    };
    const u = (await asAdmin(db, (q) => q('select id, password_hash, is_active, failed_logins, locked_until, totp_enabled from users where email = $1', [email])))[0];
    if (!u) {
      await dummyVerify(password);
      return fail();
    }
    if (!u.isActive || (u.lockedUntil && new Date(u.lockedUntil) > new Date())) {
      await dummyVerify(password);
      return fail(u.id, 'locked or inactive');
    }
    const slot = await reserveAttempt(u.id);
    if (!slot.ok) { // locked between the read above and now (a parallel burst): refused without even checking the password
      await dummyVerify(password);
      return fail(u.id, 'locked or inactive');
    }
    if (!(await verifyPassword(password, u.passwordHash))) return fail(u.id, slot.lockStamp ? 'account locked' : undefined); // the failure is already counted
    if (u.totpEnabled) {
      await refundAttempt(u.id, slot.lockStamp); // password right: the failure counter only counts wrong answers (the code step counts its own)
      // Password is right but no session yet: hand out a short-lived, single-use ticket that is only good for the code step.
      const ticket = newToken();
      await asAdmin(db, async (q) => {
        await q(`delete from login_challenges where expires_at < now() - interval '1 day'`);
        await q(`insert into login_challenges (token_hash, user_id, expires_at) values ($1,$2, now() + ($3 || ' minutes')::interval)`, [sha256(ticket), u.id, String(CHALLENGE_MINUTES)]);
      });
      return { needs2fa: true, challenge: ticket };
    }
    return openSession(req, reply, u.id, email);
  });

  const Login2fa = z.object({
    challenge: z.string().min(10).max(200),
    code: z.string().max(20).optional(),
    recoveryCode: z.string().max(40).optional(),
  });
  app.post('/api/auth/login/2fa', { config: { rateLimit: { max: loginPerMinute, timeWindow: '1 minute' } } }, async (req, reply) => {
    const b = parse(Login2fa, req.body);
    if (!!b.code === !!b.recoveryCode) throw bad('Send either the 6-digit code or a recovery code');
    const refuse = (userId?: string, email?: string, detail?: string) =>
      event(db, { userId, email, event: 'login_2fa_failed', ip: req.ip, detail }).then(() =>
        reply.code(401).send({ error: 'That code is not correct, or the sign-in has expired. Enter your password again if needed.', code: 'unauthorized' }),
      );
    // Count the try FIRST (atomically), so parallel guesses all count and the ticket dies after a few wrong answers.
    const ch = (await asAdmin(db, (q) =>
      q(
        `update login_challenges set attempts = attempts + 1
          where token_hash = $1 and not used and attempts < $2 and expires_at > now() returning id, user_id`,
        [sha256(b.challenge), CHALLENGE_MAX_TRIES],
      ),
    ))[0];
    if (!ch) return refuse(undefined, undefined, 'no valid ticket');
    const u = (await asAdmin(db, (q) => q('select id, email, is_active, locked_until, totp_enabled, totp_secret_enc, totp_last_step from users where id = $1', [ch.userId])))[0];
    if (!u || !u.isActive || !u.totpEnabled || (u.lockedUntil && new Date(u.lockedUntil) > new Date())) return refuse(u?.id, u?.email, 'locked or inactive');

    const how = await proveSecondFactor(db, cfg, u, b);
    const usedRecovery = how === 'recovery';
    if (!how) {
      const locked = await countFailure(u.id); // wrong codes feed the same lockout as wrong passwords
      return refuse(u.id, u.email, locked ? 'account locked' : undefined);
    }
    const spent = await asAdmin(db, (q) => q('update login_challenges set used = true where id = $1 and not used returning id', [ch.id]));
    if (!spent[0]) return refuse(u.id, u.email, 'ticket already used');
    if (usedRecovery) {
      const left = (await asAdmin(db, (q) => q('select count(*)::int n from user_recovery_codes where user_id = $1 and used_at is null', [u.id])))[0].n;
      await event(db, { userId: u.id, email: u.email, event: 'recovery_code_used', ip: req.ip, detail: `${left} left` });
    }
    return openSession(req, reply, u.id, u.email);
  });

  app.post('/api/auth/logout', async (req, reply) => {
    await asAdmin(db, (q) => q('update sessions set revoked = true where id = $1', [req.auth!.sessionId]));
    await event(db, { userId: req.auth!.userId, email: req.auth!.email, event: 'logout', ip: req.ip });
    reply.clearCookie(cookieNameFor(cfg), { path: '/', secure: cfg.cookieSecure, httpOnly: true, sameSite: 'lax' });
    return { ok: true };
  });

  app.get('/api/auth/me', async (req) => {
    const a = req.auth!;
    const companies = await asAdmin(db, (q) =>
      q(
        `select m.company_id as id, c.name, c.trn, m.role from memberships m join companies c on c.id = m.company_id where m.user_id = $1 and m.is_active order by c.name`,
        [a.userId],
      ),
    );
    const tf = (await asAdmin(db, (q) =>
      q(
        `select u.totp_enabled as enabled, (select count(*)::int from user_recovery_codes where user_id = u.id and used_at is null) as recovery_left
           from users u where u.id = $1`,
        [a.userId],
      ),
    ))[0];
    return {
      user: { id: a.userId, email: a.email, displayName: a.displayName },
      companies,
      companyId: a.companyId,
      role: a.role ?? null,
      perms: [...a.perms],
      twoFactor: { enabled: !!tf?.enabled, recoveryCodesLeft: tf?.recoveryLeft ?? 0, setupRequired: !!a.twoFactorSetupRequired },
    };
  });

  const Switch = z.object({ companyId: z.string().uuid() });
  app.post('/api/auth/company', async (req) => {
    const { companyId } = parse(Switch, req.body);
    const a = req.auth!;
    const ok = await asAdmin(db, async (q) => {
      const m = (await q('select 1 as x from memberships where user_id = $1 and company_id = $2 and is_active', [a.userId, companyId]))[0];
      if (!m) return false;
      await q('update sessions set company_id = $1 where id = $2', [companyId, a.sessionId]);
      return true;
    });
    if (!ok) throw forbidden('You do not have access to that company');
    await event(db, { userId: a.userId, email: a.email, event: 'switch_company', ip: req.ip, detail: companyId });
    return { ok: true };
  });

  const Pw = z.object({ currentPassword: z.string().min(1).max(200), newPassword: z.string().min(1).max(200) });
  app.post('/api/auth/password', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const { currentPassword, newPassword } = parse(Pw, req.body);
    const a = req.auth!;
    const row = (await asAdmin(db, (q) => q('select password_hash from users where id = $1', [a.userId])))[0];
    if (!(await verifyPassword(currentPassword, row.passwordHash))) {
      // a stolen session must not be able to guess the password here for free: it counts towards the lockout and is logged
      await countPasswordFailure(db, a.userId);
      await event(db, { userId: a.userId, email: a.email, event: 'password_check_failed', ip: req.ip, detail: 'change password' });
      throw bad('Current password is incorrect');
    }
    const problem = passwordPolicy(newPassword, a.email);
    if (problem) throw bad(problem);
    const hash = await hashPassword(newPassword);
    await asAdmin(db, async (q) => {
      await q('update users set password_hash = $1 where id = $2', [hash, a.userId]);
      await q('update sessions set revoked = true where user_id = $1 and id <> $2', [a.userId, a.sessionId]); // sign out everywhere else
    });
    await event(db, { userId: a.userId, email: a.email, event: 'password_changed', ip: req.ip });
    return { ok: true };
  });
}
