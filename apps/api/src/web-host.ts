// NEW FILE (not part of the original API): adapter between the web platform (Request/Response, used by Next.js Route Handlers)
// and the original Fastify application. Used in production by apps/web/server/api-host.ts and by the test kit, so the original
// test suite exercises exactly the code path that serves real requests.
import type { FastifyInstance } from 'fastify';

type Method = 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'OPTIONS';

/** Web Request -> Fastify inject -> Web Response (status, every header including repeated Set-Cookie, raw body bytes). */
export async function handleWith(app: FastifyInstance, request: Request): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method.toUpperCase() as Method;
  const payload = method === 'GET' || method === 'HEAD' ? undefined : Buffer.from(await request.arrayBuffer());
  const headers: Record<string, string> = {};
  request.headers.forEach((v, k) => { headers[k] = v; });
  // The client address comes from X-Forwarded-For when TRUST_PROXY=true (as behind Caddy originally, behind Vercel now).
  const res = await app.inject({ method, url: url.pathname + url.search, headers, payload, remoteAddress: '127.0.0.1' });
  const out = new Headers();
  for (const [k, v] of Object.entries(res.headers)) {
    if (v === undefined || k === 'content-length' || k === 'transfer-encoding' || k === 'connection') continue;
    if (Array.isArray(v)) for (const x of v) out.append(k, String(x));
    else out.set(k, String(v));
  }
  const body = method === 'HEAD' || res.statusCode === 204 || res.statusCode === 304 ? null : new Uint8Array(res.rawPayload);
  return new Response(body, { status: res.statusCode, headers: out });
}
