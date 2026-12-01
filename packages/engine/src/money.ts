import type { Fils } from './types';

/** AED (decimal) -> fils. Rounds half away from zero; use only at input boundaries. */
export function toFils(aed: number): Fils {
  return Math.sign(aed) * Math.round(Math.abs(aed) * 100 + 1e-9);
}

export function fromFils(f: Fils): number {
  return f / 100;
}

/** Round half away from zero to a whole number of fils. */
export function roundFils(x: number): Fils {
  return Math.sign(x) * Math.round(Math.abs(x) + 1e-9);
}

export function fmtAed(f: Fils): string {
  const neg = f < 0 ? '-' : '';
  const abs = Math.abs(f);
  const whole = Math.floor(abs / 100).toLocaleString('en-US');
  return `${neg}${whole}.${String(abs % 100).padStart(2, '0')}`;
}
