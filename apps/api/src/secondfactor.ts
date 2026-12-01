import type { Db, Q } from '@interior-books/db';
import type { Config } from './config';
import { asAdmin } from './context';
import { decryptField } from './security';
import { hashRecoveryCode, newRecoveryCodes, verifyTotp } from './totp';

export const totpAad = (userId: string) => `${userId}:totp`;

/**
 * Checks the second step for a person who has two-step sign-in on: either the 6-digit code from their phone or one recovery code.
 * Both are single-use and the check-and-spend is ONE statement, so two requests at the same moment cannot both succeed.
 * Returns how they proved it, or null.
 */
export async function proveSecondFactor(
  db: Db, cfg: Config, u: { id: string; totpSecretEnc: string | null; totpLastStep: string | number | null },
  input: { code?: string; recoveryCode?: string },
): Promise<'totp' | 'recovery' | null> {
  if (input.code) {
    const secret = decryptField(cfg.fieldKey, u.totpSecretEnc, totpAad(u.id));
    const step = secret ? verifyTotp(secret, input.code.replace(/\s/g, ''), Date.now(), 1, Number(u.totpLastStep ?? 0)) : null;
    if (step === null) return null;
    const claimed = (await asAdmin(db, (q) => q('update users set totp_last_step = $2 where id = $1 and totp_last_step < $2 returning id', [u.id, step])))[0];
    return claimed ? 'totp' : null;
  }
  if (input.recoveryCode) {
    const used = (await asAdmin(db, (q) =>
      q('update user_recovery_codes set used_at = now() where user_id = $1 and code_hash = $2 and used_at is null returning id', [u.id, hashRecoveryCode(input.recoveryCode!)]),
    ))[0];
    return used ? 'recovery' : null;
  }
  return null;
}

/** Replaces all of a person's recovery codes with a fresh set of ten. Returns the plain codes: this is the only time they exist in readable form. */
export async function issueRecoveryCodes(q: Q, userId: string): Promise<string[]> {
  const codes = newRecoveryCodes(10);
  await q('delete from user_recovery_codes where user_id = $1', [userId]);
  for (const c of codes) await q('insert into user_recovery_codes (user_id, code_hash) values ($1,$2)', [userId, hashRecoveryCode(c)]);
  return codes;
}

/** Turns two-step sign-in off for a person and forgets everything about it. */
export async function clearTwoFactor(q: Q, userId: string) {
  await q('update users set totp_enabled = false, totp_secret_enc = null, totp_pending_enc = null, totp_enrolled_at = null, totp_last_step = 0 where id = $1', [userId]);
  await q('delete from user_recovery_codes where user_id = $1', [userId]);
  await q('delete from login_challenges where user_id = $1', [userId]);
}
