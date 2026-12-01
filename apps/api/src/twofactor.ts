import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '@interior-books/db';
import type { Config } from './config';
import { asAdmin, bad, conflict, parse } from './context';
import { countPasswordFailure, event } from './auth';
import { clearTwoFactor, issueRecoveryCodes, proveSecondFactor, totpAad } from './secondfactor';
import { decryptField, encryptField, verifyPassword } from './security';
import { newSecret, otpauthUri, verifyTotp } from './totp';

const ISSUER = 'Interior Books';
const limit = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };

/** Self-service two-step sign-in: set up, switch on, switch off, new recovery codes. Every route needs a signed-in session. */
export function registerTwoFactor(app: FastifyInstance, db: Db, cfg: Config) {
  const load = async (userId: string) =>
    (await asAdmin(db, (q) => q('select id, email, password_hash, totp_enabled, totp_secret_enc, totp_pending_enc, totp_last_step from users where id = $1', [userId])))[0];

  // A wrong password here counts towards the account lockout and is logged: otherwise a stolen session could guess the password for free.
  const requirePassword = async (u: { id: string; email: string; passwordHash: string }, password: string, ip: string) => {
    if (!(await verifyPassword(password, u.passwordHash))) {
      await countPasswordFailure(db, u.id);
      await event(db, { userId: u.id, email: u.email, event: 'password_check_failed', ip, detail: 'two-step' });
      throw bad('Password is incorrect');
    }
  };

  // Step 1: make a secret and show it (as a QR code and as text). Not active until step 2 proves the phone has it.
  app.post('/api/auth/2fa/setup', limit, async (req) => {
    const { password } = parse(z.object({ password: z.string().min(1).max(200) }), req.body);
    const a = req.auth!;
    const u = await load(a.userId);
    await requirePassword(u, password, req.ip);
    if (u.totpEnabled) throw conflict('Two-step sign-in is already on. Turn it off first to set it up again.');
    const secret = newSecret();
    await asAdmin(db, (q) => q('update users set totp_pending_enc = $2 where id = $1', [u.id, encryptField(cfg.fieldKey, secret, totpAad(u.id))]));
    return { secret, uri: otpauthUri(secret, u.email, ISSUER) };
  });

  // Step 2: the person types the code their phone now shows. Only then does it switch on, and only now are recovery codes made.
  app.post('/api/auth/2fa/enable', limit, async (req) => {
    const { code } = parse(z.object({ code: z.string().min(6).max(10) }), req.body);
    const a = req.auth!;
    const u = await load(a.userId);
    if (u.totpEnabled) throw conflict('Two-step sign-in is already on');
    const secret = decryptField(cfg.fieldKey, u.totpPendingEnc, totpAad(u.id));
    if (!secret) throw bad('Start the set-up first');
    const step = verifyTotp(secret, code.replace(/\s/g, ''));
    if (step === null) {
      await event(db, { userId: u.id, email: u.email, event: 'two_factor_enable_failed', ip: req.ip });
      throw bad('That code is not correct. Check the phone clock is automatic and try the newest code.');
    }
    const recoveryCodes = await asAdmin(db, async (q) => {
      await q(
        `update users set totp_enabled = true, totp_secret_enc = totp_pending_enc, totp_pending_enc = null, totp_enrolled_at = now(), totp_last_step = $2 where id = $1`,
        [u.id, step],
      );
      await q('update sessions set revoked = true where user_id = $1 and id <> $2', [u.id, a.sessionId]); // anyone else signed in must now use the code
      return issueRecoveryCodes(q, u.id);
    });
    await event(db, { userId: u.id, email: u.email, event: 'two_factor_enabled', ip: req.ip });
    return { ok: true, recoveryCodes };
  });

  const Proof = z.object({
    password: z.string().min(1).max(200),
    code: z.string().max(20).optional(),
    recoveryCode: z.string().max(40).optional(),
  });
  // Switching it off or making new recovery codes needs everything at once: the password AND a current code (or a recovery code).
  const proveAll = async (req: any, userId: string) => {
    const b = parse(Proof, req.body);
    if (!!b.code === !!b.recoveryCode) throw bad('Send the password and either the 6-digit code or a recovery code');
    const u = await load(userId);
    if (!u.totpEnabled) throw conflict('Two-step sign-in is not on');
    await requirePassword(u, b.password, req.ip);
    if (!(await proveSecondFactor(db, cfg, u, b))) {
      await event(db, { userId: u.id, email: u.email, event: 'two_factor_check_failed', ip: req.ip });
      throw bad('That code is not correct');
    }
    return u;
  };

  app.post('/api/auth/2fa/disable', limit, async (req) => {
    const a = req.auth!;
    const required = (await asAdmin(db, (q) =>
      q('select 1 as x from memberships m join companies c on c.id = m.company_id where m.user_id = $1 and m.is_active and c.require_2fa limit 1', [a.userId]),
    ))[0];
    if (required) throw conflict('A company you work in requires two-step sign-in, so it cannot be turned off.');
    const u = await proveAll(req, a.userId);
    await asAdmin(db, async (q) => {
      await clearTwoFactor(q, u.id);
      await q('update sessions set revoked = true where user_id = $1 and id <> $2', [u.id, a.sessionId]);
    });
    await event(db, { userId: u.id, email: u.email, event: 'two_factor_disabled', ip: req.ip });
    return { ok: true };
  });

  app.post('/api/auth/2fa/recovery-codes', limit, async (req) => {
    const u = await proveAll(req, req.auth!.userId);
    const recoveryCodes = await asAdmin(db, (q) => issueRecoveryCodes(q, u.id));
    await event(db, { userId: u.id, email: u.email, event: 'recovery_codes_regenerated', ip: req.ip });
    return { ok: true, recoveryCodes };
  });
}
