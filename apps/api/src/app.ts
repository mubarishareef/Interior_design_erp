import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Db } from '@interior-books/db';
import { registerAuth } from './auth';
import { registerTwoFactor } from './twofactor';
import type { Config } from './config';
import { toHttpError } from './context';
import { routes } from './http';

declare module 'fastify' {
  interface FastifyInstance {
    /** Every registered route (method + path pattern). Used by the exposure tests. */
    routeTable: { method: string; url: string; need?: string }[];
  }
}

export interface AppOptions {
  db: Db;
  config: Config;
  /** Login attempts allowed per IP per minute (tests raise this). */
  loginPerMinute?: number;
  /** Overall API requests allowed per IP per minute (0 = no overall limit; default: 600 in production, none otherwise). */
  apiPerMinute?: number;
  logger?: boolean;
  /** Where log lines go when `logger` is on (default: standard output, which Docker keeps). Tests pass a collector. */
  logStream?: { write(line: string): void };
}

export async function buildApp({ db, config, loginPerMinute = 10, apiPerMinute = config.production ? 600 : 0, logger = false, logStream }: AppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger: logger ? { redact: ['req.headers.cookie', 'req.headers.authorization'], ...(logStream ? { stream: logStream } : {}) } : false,
    bodyLimit: 1024 * 1024,
    // Request references are random, not a counter: a counter restarts at 1 after every restart (so a reference quoted next month could
    // match unrelated log lines) and would tell a stranger how busy the server is. A reference sent in by the caller is never trusted.
    genReqId: () => randomBytes(8).toString('hex'),
    trustProxy: process.env.TRUST_PROXY === 'true',
    // slow-connection attacks (a client that opens many connections and dribbles bytes) cannot hold the server for ever
    connectionTimeout: 60_000,
    requestTimeout: 120_000, // the largest legitimate request is a spreadsheet upload
    keepAliveTimeout: 65_000,
    routerOptions: { maxParamLength: 200 },
  });

  // A list of every route that gets registered, so tests can check them ALL (a new route is covered automatically, nobody has to remember).
  const routeTable: { method: string; url: string; need?: string }[] = [];
  app.addHook('onRoute', (r) => {
    const need = (r.config as { need?: string } | undefined)?.need;
    for (const method of ([] as string[]).concat(r.method as string | string[])) if (method !== 'HEAD' && method !== 'OPTIONS') routeTable.push({ method, url: r.url, need });
  });
  app.decorate('routeTable', routeTable);

  // Only answer to our own host names (when ALLOWED_HOSTS is set). Stops host-header tricks and DNS rebinding, where a hostile web
  // page makes a visitor's browser talk to this server under a name the attacker controls.
  if (config.allowedHosts.length) {
    const ok = new Set([...config.allowedHosts, 'localhost', '127.0.0.1', '[::1]']);
    app.addHook('onRequest', async (req, reply) => {
      const host = String(req.headers.host ?? '').toLowerCase().replace(/:\d+$/, '');
      if (!ok.has(host)) return reply.code(421).send({ error: 'Unknown host', code: 'misdirected' });
    });
  }

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"], // React inline style attributes; scripts stay locked to 'self'
        imgSrc: ["'self'", 'data:', 'blob:'],
        fontSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
      },
    },
    hsts: config.production ? { maxAge: 31_536_000 } : false,
    referrerPolicy: { policy: 'no-referrer' },
  });
  await app.register(cookie);
  // Per-route limits (login, password, two-step) stay as they are; in production there is also an overall ceiling per address for the API.
  await app.register(rateLimit, {
    global: apiPerMinute > 0,
    ...(apiPerMinute > 0 ? { max: apiPerMinute, timeWindow: '1 minute', allowList: (req: { url: string }) => !req.url.startsWith('/api/') } : {}),
  });

  // One compact log line per API call, so "what is slow, what fails, what do people use" can be answered from the logs weeks later
  // (npm run perf-report). Only the route PATTERN is logged (/api/sales-docs/:id), never the real address, the query string, a request
  // body, a name or an IP. The ids are random uuids. Calls slower than SLOW_REQUEST_MS (default 1000) are also logged as warnings.
  const slowMs = Number(process.env.SLOW_REQUEST_MS ?? 1000);
  app.addHook('onResponse', async (req, reply) => {
    const route = req.routeOptions?.url;
    if (!route || !route.startsWith('/api/')) return;
    const ms = Math.round(reply.elapsedTime);
    const line = { evt: 'api', route, method: req.method, status: reply.statusCode, ms, user: req.auth?.userId, company: req.auth?.companyId };
    if (ms >= slowMs) req.log.warn({ ...line, evt: 'slow' }, 'slow request');
    else req.log.info(line, 'api');
  });

  // This is a private business system: tell search engines and caches to stay away, and switch off browser features it never uses.
  app.addHook('onSend', async (req, reply) => {
    reply.header('X-Request-Id', req.id); // lets a person quote the exact request when something goes wrong
    reply.header('X-Robots-Tag', 'noindex, nofollow, noarchive');
    reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=(), interest-cohort=()');
  });
  app.get('/robots.txt', async (_req, reply) => reply.type('text/plain').send('User-agent: *\nDisallow: /\n'));

  app.setErrorHandler((err, req, reply) => {
    const e = toHttpError(err);
    // Fastify's own errors (bad JSON, rate limit, payload too large) carry a statusCode
    const status = (err as any).statusCode && e.status === 500 ? (err as any).statusCode : e.status;
    if (status >= 500) req.log.error({ err }, 'request failed');
    const body: { error: string; code: string; requestId?: string } = status === e.status ? { ...e.body } : { error: status === 429 ? 'Too many requests, slow down' : 'Bad request', code: status === 429 ? 'rate_limited' : 'bad_request' };
    // A server fault shows its reference number: the person can quote it, and it finds the exact line (with the cause) in the log.
    if (status >= 500) body.requestId = req.id;
    reply.code(status).send(body);
  });

  registerAuth(app, db, config, loginPerMinute);
  registerTwoFactor(app, db, config);
  const r = routes(app, db);
  // module routes are registered by ./modules (added step by step)
  const { registerModules } = await import('./modules');
  await registerModules(app, r, db, config);

  // Static web build (production / single-process local run)
  const webDir = config.webDir ?? join(process.cwd(), '..', 'web', 'dist');
  if (existsSync(webDir)) {
    await app.register(fastifyStatic, { root: webDir, wildcard: false, index: ['index.html'] });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'Not found', code: 'not_found' });
      if (req.method !== 'GET') return reply.code(404).send({ error: 'Not found', code: 'not_found' });
      return reply.sendFile('index.html');
    });
  } else {
    app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: 'Not found', code: 'not_found' }));
  }
  return app;
}
