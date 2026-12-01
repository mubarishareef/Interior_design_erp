import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from '@interior-books/db';
import { forbidden, inCompany, type Auth, type Ctx } from './context';
import type { Perm } from './perms';

declare module 'fastify' {
  interface FastifyRequest {
    auth?: Auth;
  }
  /** The permission a route requires, stored on the route so tests and the route map can read it. */
  interface FastifyContextConfig {
    need?: string;
  }
}

/** 'any' = any signed-in member of the selected company. Every other route must name the permission it needs. */
export type Need = Perm | 'any';
type Handler = (c: Ctx, req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
/** For routes that manage users/sessions: they must NOT hold a company transaction open while they work. */
type RawHandler = (auth: Auth & { companyId: string }, req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;

/**
 * Route registration where the permission is a REQUIRED argument and is checked BEFORE a database
 * transaction is opened. Forgetting authorization is a compile error, not a silent hole.
 */
export function routes(app: FastifyInstance, db: Db) {
  const authed = (need: Need, req: FastifyRequest) => {
    const auth = req.auth;
    if (!auth) throw forbidden('Sign in required');
    if (!auth.companyId || !auth.role) throw forbidden('Select a company first');
    if (need !== 'any' && !auth.perms.has(need)) throw forbidden(`Missing permission: ${need}`);
    return auth as Auth & { companyId: string };
  };
  const wrap = (need: Need, h: Handler) => async (req: FastifyRequest, reply: FastifyReply) =>
    inCompany(db, authed(need, req), (c) => h(c, req, reply));
  const raw = (need: Need, h: RawHandler) => async (req: FastifyRequest, reply: FastifyReply) => h(authed(need, req), req, reply);
  // `config.need` records the permission on the route itself, so tests and the route map can read it (and a route without one is caught).
  const meta = (need: Need) => ({ config: { need } });
  return {
    get: (path: string, need: Need, h: Handler) => app.get(path, meta(need), wrap(need, h)),
    post: (path: string, need: Need, h: Handler) => app.post(path, meta(need), wrap(need, h)),
    put: (path: string, need: Need, h: Handler) => app.put(path, meta(need), wrap(need, h)),
    patch: (path: string, need: Need, h: Handler) => app.patch(path, meta(need), wrap(need, h)),
    del: (path: string, need: Need, h: Handler) => app.delete(path, meta(need), wrap(need, h)),
    rawGet: (path: string, need: Need, h: RawHandler) => app.get(path, meta(need), raw(need, h)),
    rawPost: (path: string, need: Need, h: RawHandler) => app.post(path, meta(need), raw(need, h)),
    rawPut: (path: string, need: Need, h: RawHandler) => app.put(path, meta(need), raw(need, h)),
    rawDel: (path: string, need: Need, h: RawHandler) => app.delete(path, meta(need), raw(need, h)),
  };
}
export type Routes = ReturnType<typeof routes>;

export const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
