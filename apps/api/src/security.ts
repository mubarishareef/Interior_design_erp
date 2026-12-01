import { createCipheriv, createDecipheriv, createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

// scrypt (memory-hard, built into Node: no native dependency). Cost parameters meet the OWASP minimum (N=2^15, r=8, p=3).
// Old hashes keep verifying: the parameters are stored inside each hash.
const N = 1 << 15;
const R = 8;
const P = 3;
const KEYLEN = 64;
const MAXMEM = 128 * N * R * 8;

function derive(password: string, salt: Buffer, n = N, r = R, p = P): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scrypt(password.normalize('NFKC'), salt, KEYLEN, { N: n, r, p, maxmem: MAXMEM }, (e, k) => (e ? reject(e) : resolve(k))),
  );
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt);
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [alg, n, r, p, saltB64, keyB64] = stored.split('$');
  if (alg !== 'scrypt') return false;
  const expected = Buffer.from(keyB64, 'base64');
  const actual = await derive(password, Buffer.from(saltB64, 'base64'), Number(n), Number(r), Number(p));
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

let dummy: string | undefined;
/** Burn the same CPU for unknown users so response time does not reveal which emails exist. */
export async function dummyVerify(password: string): Promise<void> {
  dummy ??= await hashPassword('not-a-real-password');
  await verifyPassword(password, dummy);
}

const COMMON = new Set([
  'password', 'password1', 'password123', '123456789012', 'qwertyuiop12', 'administrator', 'welcome12345',
  'letmein12345', 'iloveyou1234', 'admin1234567', 'changeme1234', 'passw0rd1234',
]);

/** Returns a message if the password is unacceptable, otherwise null. */
export function passwordPolicy(password: string, email?: string): string | null {
  if (password.length < 12) return 'Password must be at least 12 characters';
  if (password.length > 200) return 'Password is too long';
  const lower = password.toLowerCase();
  if (COMMON.has(lower)) return 'That password is too common';
  if (/^(.)\1+$/.test(password)) return 'Password is too repetitive';
  if (email && lower.includes(email.split('@')[0].toLowerCase()) && email.split('@')[0].length >= 4) return 'Password must not contain your email name';
  if (new Set(password).size < 5) return 'Password needs more variety';
  return null;
}

export const newToken = () => randomBytes(32).toString('base64url');
export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

// ---- application-level field encryption (AES-256-GCM) ----
/**
 * ad (additional authenticated data, e.g. <employee id>:iban) binds a ciphertext to the record and column it belongs to,
 * so someone with database write access cannot move one employee's encrypted IBAN onto another employee undetected.
 */
export function encryptField(key: Buffer, plain: string | null | undefined, aad?: string): string | null {
  if (plain == null || plain === '') return null;
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  if (aad) c.setAAD(Buffer.from(aad, 'utf8'));
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [aad ? 'v2' : 'v1', iv.toString('base64'), c.getAuthTag().toString('base64'), ct.toString('base64')].join(':');
}

export function decryptField(key: Buffer, stored: string | null | undefined, aad?: string): string | null {
  if (!stored) return null;
  const [v, iv, tag, ct] = stored.split(':');
  if (v !== 'v1' && v !== 'v2') return null;
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
  if (v === 'v2') d.setAAD(Buffer.from(aad ?? '', 'utf8')); // a v2 value only opens for the record it was written for
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(ct, 'base64')), d.final()]).toString('utf8');
}

/** Show only the last 4 characters of a sensitive value. */
export const maskTail = (v: string | null) => (v ? `${'•'.repeat(Math.max(0, v.length - 4))}${v.slice(-4)}` : null);
