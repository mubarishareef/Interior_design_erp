import type { Db, Q } from '@interior-books/db';
import { PostingError } from '@interior-books/engine';
import { ZodError, type ZodTypeAny, type z } from 'zod';
import type { Perm, Role } from './perms';

export class HttpError extends Error {
  constructor(public status: number, message: string, public code = 'error') {
    super(message);
  }
}
export const bad = (m: string) => new HttpError(400, m, 'bad_request');
export const forbidden = (m = 'Not allowed') => new HttpError(403, m, 'forbidden');
export const notFound = (m = 'Not found') => new HttpError(404, m, 'not_found');
export const conflict = (m: string) => new HttpError(409, m, 'conflict');
export const unprocessable = (m: string) => new HttpError(422, m, 'unprocessable');

const camelKey = (k: string) => k.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
export function camelize<T = any>(rows: any[]): T[] {
  return rows.map((r) => {
    const o: any = {};
    for (const k of Object.keys(r)) o[camelKey(k)] = r[k];
    return o;
  });
}

/** Authenticated caller + the company this request is bound to. */
export interface Auth {
  userId: string;
  email: string;
  displayName: string | null;
  sessionId: string;
  companyId: string | null;
  role?: Role;
  canAccessPayroll?: boolean;
  perms: Set<Perm>;
  ip: string;
  /** True when one of the person's companies requires two-step sign-in and they have not set it up yet: only the set-up screens work. */
  twoFactorSetupRequired?: boolean;
}

export interface Ctx {
  /** Rows come back camelCased. Runs as the least-privilege role with RLS bound to this company. */
  q: Q;
  companyId: string;
  userId: string;
  email: string;
  role: Role;
  perms: Set<Perm>;
  ip: string;
  dualControl: boolean;
}

export function need(c: { perms: Set<Perm> }, perm: Perm) {
  if (!c.perms.has(perm)) throw forbidden(`Missing permission: ${perm}`);
}

/**
 * Run work for ONE company inside one transaction.
 * The company id comes from the server-side session, never from the request body.
 * `set local role app_user` drops superuser rights, so row-level security is enforced by the database.
 */
export async function inCompany<T>(db: Db, auth: Auth, fn: (c: Ctx) => Promise<T>): Promise<T> {
  if (!auth.companyId || !auth.role) throw forbidden('Select a company first');
  const companyId = auth.companyId;
  return db.tx(async (raw) => {
    await raw('set local role app_user');
    await raw("select set_config('app.company_id', $1, true)", [companyId]);
    const q: Q = async (sql, p) => camelize(await raw(sql, p));
    const co = (await q('select dual_control from companies'))[0];
    return fn({
      q,
      companyId,
      userId: auth.userId,
      email: auth.email,
      role: auth.role!,
      perms: auth.perms,
      ip: auth.ip,
      dualControl: !!co?.dualControl,
    });
  });
}

/** Superuser path — ONLY for authentication / user administration tables (no company data). */
export async function asAdmin<T>(db: Db, fn: (q: Q) => Promise<T>): Promise<T> {
  return db.tx(async (raw) => fn(async (sql, p) => camelize(await raw(sql, p))));
}

export function parse<S extends ZodTypeAny>(schema: S, data: unknown): z.infer<S> {
  const r = schema.safeParse(data);
  if (r.success) return r.data;
  const msg = r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).slice(0, 5).join('; ');
  throw bad(msg);
}

/** Translate low-level errors into safe responses. Anything unrecognised becomes a generic 500 (details only in the log). */
export function toHttpError(e: any): { status: number; body: { error: string; code: string } } {
  if (e instanceof HttpError) return { status: e.status, body: { error: e.message, code: e.code } };
  if (e instanceof PostingError) return { status: 422, body: { error: e.message, code: 'posting_rejected' } };
  if (e instanceof ZodError) return { status: 400, body: { error: 'Invalid input', code: 'bad_request' } };
  const sqlstate: string | undefined = e?.code;
  const msg: string = typeof e?.message === 'string' ? e.message : '';
  if (typeof sqlstate === 'string' && sqlstate.startsWith('22')) return { status: 400, body: { error: 'A value in the request is not valid', code: 'bad_request' } }; // malformed date/number/uuid etc.
  switch (sqlstate) {
    case '23505':
      return { status: 409, body: { error: 'That record already exists (duplicate)', code: 'duplicate' } };
    case '23503':
      return { status: 422, body: { error: 'A referenced record was not found (or belongs to another company)', code: 'bad_reference' } };
    case '23514':
      return { status: 422, body: { error: 'A value is not allowed by the data rules', code: 'check_failed' } };
    case '23001': // restrict_violation: our immutability triggers — messages are written to be shown
      return { status: 409, body: { error: msg, code: 'locked' } };
    case 'P0001': // raise exception from our triggers (balance, period)
      return { status: 422, body: { error: msg, code: 'posting_rejected' } };
    case '42501':
      return { status: 403, body: { error: 'Not allowed', code: 'forbidden' } };
    default:
      return { status: 500, body: { error: 'Internal error', code: 'internal' } };
  }
}
