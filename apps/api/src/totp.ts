import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

// Time-based one-time passwords (RFC 6238 on top of RFC 4226): the six-digit codes shown by Google Authenticator, Microsoft
// Authenticator, Authy and similar apps. Pure functions, no external service, no dependency.

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const STEP_SECONDS = 30;
export const DIGITS = 6;

export function base32Encode(buf: Buffer): string {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Buffer {
  const clean = s.toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error('not a valid base32 secret');
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

/** A new 160-bit secret (the size the standard recommends), as base32 text. */
export const newSecret = () => base32Encode(randomBytes(20));

/** HOTP for one counter value. */
export function hotp(secret: Buffer, counter: number, digits = DIGITS): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac('sha1', secret).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const bin = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}

export const stepOf = (nowMs: number) => Math.floor(nowMs / 1000 / STEP_SECONDS);
export const totpAt = (secretB32: string, nowMs: number, digits = DIGITS) => hotp(base32Decode(secretB32), stepOf(nowMs), digits);

const sameCode = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * Checks a code. Accepts the current 30-second step and one step either side (phone clocks drift a little).
 * `lastUsedStep`: a code from that step or earlier is refused, so a code that has been used once can never be used again.
 * Returns the step that matched, or null.
 */
export function verifyTotp(secretB32: string, code: string, nowMs = Date.now(), window = 1, lastUsedStep = 0): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const secret = base32Decode(secretB32);
  const now = stepOf(nowMs);
  let hit: number | null = null;
  for (let s = now - window; s <= now + window; s++) { // always checks every step: the time taken does not reveal which one matched
    if (sameCode(hotp(secret, s), code) && s > lastUsedStep && hit === null) hit = s;
  }
  return hit;
}

/** The link an authenticator app understands (shown as a QR code). */
export function otpauthUri(secretB32: string, account: string, issuer: string): string {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
  return `otpauth://totp/${label}?secret=${secretB32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${DIGITS}&period=${STEP_SECONDS}`;
}

// ---- recovery codes: one-time codes for a lost phone ----
const RC = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O/1/I/L: nothing to misread when copying from paper
/** Ten characters shown as XXXXX-XXXXX (about 50 bits). */
export function newRecoveryCode(): string {
  const bytes = randomBytes(10);
  let s = '';
  for (let i = 0; i < 10; i++) s += RC[bytes[i] % RC.length];
  return `${s.slice(0, 5)}-${s.slice(5)}`;
}
export const newRecoveryCodes = (n = 10) => Array.from({ length: n }, newRecoveryCode);
export const normalizeRecoveryCode = (s: string) => s.toUpperCase().replace(/[\s-]/g, '');
/** Stored as a hash (the code itself is long and random, so a fast hash is enough). */
export const hashRecoveryCode = (s: string) => createHash('sha256').update(`ib-recovery:${normalizeRecoveryCode(s)}`).digest('hex');
