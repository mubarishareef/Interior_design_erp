import { describe, expect, it } from 'vitest';
import { base32Decode, base32Encode, hashRecoveryCode, hotp, newRecoveryCode, newRecoveryCodes, newSecret, normalizeRecoveryCode, otpauthUri, stepOf, totpAt, verifyTotp } from './totp';

// RFC 4226 Appendix D: the published test values for the HMAC-SHA1 secret "12345678901234567890".
const RFC_SECRET = Buffer.from('12345678901234567890');

describe('one-time password maths matches the published standard', () => {
  it('RFC 4226 test vectors (counter 0 to 9)', () => {
    const expected = ['755224', '287082', '359152', '969429', '338314', '254676', '287922', '162583', '399871', '520489'];
    expected.forEach((code, counter) => expect(hotp(RFC_SECRET, counter)).toBe(code));
  });
  it('RFC 6238 test vectors (time-based, 8 digits and the 6-digit tails)', () => {
    const b32 = base32Encode(RFC_SECRET);
    const cases: [number, string][] = [[59, '94287082'], [1111111109, '07081804'], [1111111111, '14050471'], [1234567890, '89005924'], [2000000000, '69279037']];
    for (const [t, eight] of cases) {
      expect(totpAt(b32, t * 1000, 8), `t=${t}`).toBe(eight);
      expect(totpAt(b32, t * 1000, 6), `t=${t} (6 digits)`).toBe(eight.slice(2));
    }
  });
  it('base32 round-trips and tolerates spaces, dashes and lower case', () => {
    const s = newSecret();
    expect(s).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32Decode(s).length).toBe(20);
    expect(base32Encode(base32Decode(s))).toBe(s);
    expect(base32Decode(s.toLowerCase().replace(/(.{4})/g, '$1 ')).equals(base32Decode(s))).toBe(true);
    expect(() => base32Decode('NOT*VALID')).toThrow();
  });
});

describe('checking a code', () => {
  const secret = newSecret();
  const now = Date.UTC(2026, 9, 26, 10, 0, 15);
  const at = (offsetSteps: number) => totpAt(secret, now + offsetSteps * 30_000);

  it('accepts the current code and one step either side (phone clock drift), nothing further away', () => {
    expect(verifyTotp(secret, at(0), now)).toBe(stepOf(now));
    expect(verifyTotp(secret, at(-1), now)).toBe(stepOf(now) - 1);
    expect(verifyTotp(secret, at(1), now)).toBe(stepOf(now) + 1);
    expect(verifyTotp(secret, at(-2), now)).toBeNull();
    expect(verifyTotp(secret, at(2), now)).toBeNull();
  });
  it('refuses a code that has been used: the step it belongs to, or any earlier step, is spent', () => {
    const step = verifyTotp(secret, at(0), now)!;
    expect(verifyTotp(secret, at(0), now, 1, step)).toBeNull();      // same code again
    expect(verifyTotp(secret, at(-1), now, 1, step)).toBeNull();     // an older code
    expect(verifyTotp(secret, at(1), now, 1, step)).toBe(step + 1);  // the next one is fine
  });
  it('refuses anything that is not six digits, and a wrong code', () => {
    for (const bad of ['', '12345', '1234567', 'abcdef', '12 345', '١٢٣٤٥٦']) expect(verifyTotp(secret, bad, now), bad).toBeNull();
    const wrong = at(0) === '000000' ? '000001' : '000000';
    expect(verifyTotp(secret, wrong, now)).toBeNull();
  });
  it('builds the link an authenticator app reads', () => {
    const u = otpauthUri('ABCDEFGHIJKLMNOP', 'owner@demo.test', 'Interior Books');
    expect(u).toBe('otpauth://totp/Interior%20Books:owner%40demo.test?secret=ABCDEFGHIJKLMNOP&issuer=Interior%20Books&algorithm=SHA1&digits=6&period=30');
  });
});

describe('recovery codes', () => {
  it('are readable, random, unique, and compared without regard to dashes, spaces or case', () => {
    const codes = newRecoveryCodes(10);
    expect(new Set(codes).size).toBe(10);
    for (const c of codes) expect(c).toMatch(/^[A-HJKMNP-Z2-9]{5}-[A-HJKMNP-Z2-9]{5}$/);
    const c = newRecoveryCode();
    expect(hashRecoveryCode(c)).toBe(hashRecoveryCode(c.toLowerCase().replace('-', ' ')));
    expect(normalizeRecoveryCode(' ab-cd ef ')).toBe('ABCDEF');
    expect(hashRecoveryCode(codes[0])).not.toBe(hashRecoveryCode(codes[1]));
    expect(hashRecoveryCode(c)).toMatch(/^[0-9a-f]{64}$/);
  });
});
