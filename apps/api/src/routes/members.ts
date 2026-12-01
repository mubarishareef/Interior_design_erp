import { z } from 'zod';
import type { Db } from '@interior-books/db';
import { asAdmin, bad, conflict, inCompany, notFound, parse, type Auth } from '../context';
import type { Routes } from '../http';
import { audit } from '../ledger';
import { ROLES } from '../perms';
import { dummyVerify, passwordPolicy } from '../security';
import { optText, uuid } from '../schemas';
import { createUser } from '../setup';
import { clearTwoFactor } from '../secondfactor';

/** Users of the CURRENT company. Scoped by the session's company id, never by anything in the request. */
export function memberRoutes(r: Routes, db: Db) {
  const log = (a: Auth, action: string, entity: string, id: string, after?: unknown) =>
    inCompany(db, a, (c) => audit(c, action, entity, id, null, after));

  r.rawGet('/api/members', 'users.manage', async (a) =>
    asAdmin(db, (q) =>
      q(
        `select u.id, u.email, u.display_name, m.is_active, u.locked_until, m.role, m.can_access_payroll, u.totp_enabled as two_factor
           from memberships m join users u on u.id = m.user_id where m.company_id = $1 order by u.email`,
        [a.companyId],
      ),
    ),
  );

  const MemberIn = z.object({
    email: z.string().email().max(200),
    displayName: optText(100),
    password: z.string().max(200).optional(),
    role: z.enum(ROLES as [string, ...string[]]),
    canAccessPayroll: z.boolean().default(false),
  });
  r.rawPost('/api/members', 'users.manage', async (a, req) => {
    const b = parse(MemberIn, req.body);
    const email = b.email.trim().toLowerCase();
    // The answer must not depend on whether this email already exists anywhere in the system (no user enumeration), so the same
    // inputs are required and the same response is returned either way. A password is always required and always checked.
    if (!b.password) throw bad('A starting password is required');
    const problem = passwordPolicy(b.password, email);
    if (problem) throw bad(problem);
    const existing = (await asAdmin(db, (q) => q('select id from users where email = $1', [email])))[0];
    // A new user costs one password hash; do the same amount of work for an existing one, so the response TIME does not reveal either.
    if (existing) await dummyVerify(b.password);
    const userId = existing ? existing.id : await createUser(db, { email, password: b.password, displayName: b.displayName ?? undefined });
    await asAdmin(db, async (q) => {
      const cur = (await q('select role from memberships where user_id = $1 and company_id = $2', [userId, a.companyId]))[0];
      if (cur?.role === 'admin' && b.role !== 'admin') {
        const admins = (await q(`select count(*)::int n from memberships where company_id = $1 and role = 'admin'`, [a.companyId]))[0].n;
        if (admins <= 1) throw conflict('A company must keep at least one administrator');
      }
      await q(
        `insert into memberships (user_id, company_id, role, can_access_payroll) values ($1,$2,$3,$4)
         on conflict (user_id, company_id) do update set role = excluded.role, can_access_payroll = excluded.can_access_payroll, is_active = true`,
        [userId, a.companyId, b.role, b.canAccessPayroll],
      );
      if (cur) await q('update sessions set revoked = true where user_id = $1 and company_id = $2', [userId, a.companyId]);
    });
    await log(a, 'grant', 'member', userId, { email, role: b.role, canAccessPayroll: b.canAccessPayroll });
    return { ok: true };
  });

  const MemberUpd = z.object({
    role: z.enum(ROLES as [string, ...string[]]).optional(),
    canAccessPayroll: z.boolean().optional(),
    isActive: z.boolean().optional(),
  });
  r.rawPut('/api/members/:userId', 'users.manage', async (a, req) => {
    const userId = parse(uuid, (req.params as any).userId);
    const b = parse(MemberUpd, req.body);
    await asAdmin(db, async (q) => {
      const m = (await q('select role, can_access_payroll, is_active from memberships where user_id = $1 and company_id = $2', [userId, a.companyId]))[0];
      if (!m) throw notFound('Not a member of this company');
      if (b.role && b.role !== 'admin' && m.role === 'admin') {
        const admins = (await q(`select count(*)::int n from memberships where company_id = $1 and role = 'admin'`, [a.companyId]))[0].n;
        if (admins <= 1) throw conflict('A company must keep at least one administrator');
      }
      if (b.isActive === false && userId === a.userId) throw conflict('You cannot deactivate yourself');
      // Activation is per COMPANY (membership). An administrator of one company can never switch a person off, or reset their
      // lockout, in another company: those are platform-level actions done with the command line tool.
      await q('update memberships set role = $3, can_access_payroll = $4, is_active = $5 where user_id = $1 and company_id = $2', [
        userId, a.companyId, b.role ?? m.role, b.canAccessPayroll ?? m.canAccessPayroll, b.isActive ?? m.isActive,
      ]);
      if (b.isActive === false) await q('update sessions set revoked = true where user_id = $1 and company_id = $2', [userId, a.companyId]);
      // Role changes apply on the next request anyway (membership is re-read each time); ending the sessions makes it immediate.
      if (b.role || b.canAccessPayroll !== undefined) await q('update sessions set revoked = true where user_id = $1 and company_id = $2', [userId, a.companyId]);
    });
    await log(a, 'update', 'member', userId, b);
    return { ok: true };
  });

  // A person lost their phone AND their recovery codes: an administrator turns two-step off so they can sign in and set it up again.
  // Allowed only when the administrator is an active administrator of EVERY company the person works in (otherwise an admin of one
  // company could weaken the sign-in of someone who also works for another company). Their sessions end at once.
  r.rawPost('/api/members/:userId/reset-2fa', 'users.manage', async (a, req) => {
    const userId = parse(uuid, (req.params as any).userId);
    if (userId === a.userId) throw conflict('Use "Turn off" in My account for your own sign-in');
    await asAdmin(db, async (q) => {
      const m = (await q('select 1 as x from memberships where user_id = $1 and company_id = $2', [userId, a.companyId]))[0];
      if (!m) throw notFound('Not a member of this company');
      const outside = (await q(
        `select count(*)::int n from memberships t
          where t.user_id = $1 and t.is_active
            and not exists (select 1 from memberships me where me.user_id = $2 and me.company_id = t.company_id and me.is_active and me.role = 'admin')`,
        [userId, a.userId],
      ))[0].n;
      if (outside > 0) throw conflict('This person also works in a company you do not administer. Ask that company\'s administrator, or use the command line tool.');
      await clearTwoFactor(q, userId);
      await q('update sessions set revoked = true where user_id = $1', [userId]);
    });
    await log(a, 'reset_2fa', 'member', userId);
    await asAdmin(db, (q) => q('insert into security_events (user_id, event, ip, detail) values ($1,$2,$3,$4)', [userId, 'two_factor_reset', req.ip, `by ${a.email}`]));
    return { ok: true };
  });

  r.rawDel('/api/members/:userId', 'users.manage', async (a, req) => {
    const userId = parse(uuid, (req.params as any).userId);
    if (userId === a.userId) throw conflict('You cannot remove yourself');
    await asAdmin(db, async (q) => {
      const m = (await q('select role from memberships where user_id = $1 and company_id = $2', [userId, a.companyId]))[0];
      if (!m) throw notFound();
      if (m.role === 'admin') {
        const admins = (await q(`select count(*)::int n from memberships where company_id = $1 and role = 'admin'`, [a.companyId]))[0].n;
        if (admins <= 1) throw conflict('A company must keep at least one administrator');
      }
      await q('delete from memberships where user_id = $1 and company_id = $2', [userId, a.companyId]);
      await q('update sessions set revoked = true where user_id = $1 and company_id = $2', [userId, a.companyId]);
    });
    await log(a, 'remove', 'member', userId);
    return { ok: true };
  });
}
