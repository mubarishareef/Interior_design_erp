import { beforeAll, describe, expect, it } from 'vitest';
import { makeKit, type Kit } from './testkit';

// The "automated attacker loop": an attacker's tool (or an AI agent with a terminal) tries every route with hostile, malformed and
// oversized input, watches what comes back, and adjusts. This does the same to ourselves, on every route, on every test run.
// What must hold for ALL of it: the server never crashes (no 5xx), never answers with internals, and keeps working afterwards.

let k: Kit;
let cookie: string;
beforeAll(async () => { k = await makeKit(); cookie = await k.login('admin'); }, 120_000);

const UUID = '3f2b8c1e-6a4d-4e7b-9c5a-1d2e3f4a5b6c';
const fill = (url: string) => url.replace(/:[A-Za-z]+/g, UUID);
const LEAK = /\bat [\w$.<>]+ \(|node_modules|\.ts:\d+|\.js:\d+|zod|fastify|pg_|syntax error|relation "|column "|violates|SQLSTATE|D:\\|C:\\|\/home\/|stack/i;

// 2,000 levels of nesting, sent as raw JSON text (building it as an object would overflow the TEST's own stack, not the server's)
const DEEP_RAW = '{"a":'.repeat(2000) + '"x"' + '}'.repeat(2000);
type Body = unknown | { __raw: string };
/** Sends one hostile request; a `__raw` body is sent as exactly that JSON text. */
const send = (method: string, url: string, body: Body, cookie?: string) =>
  body && typeof body === 'object' && '__raw' in (body as object)
    ? k.call(method, url, { cookie, body: (body as { __raw: string }).__raw as never, headers: { 'content-type': 'application/json' } })
    : k.call(method, url, { cookie, body: (method === 'GET' ? undefined : body) as never });
const WORDS = ['name', 'description', 'narration', 'reference', 'email', 'trn', 'code', 'kind', 'status', 'notes', 'filename', 'password'];
const PAYLOADS: [string, unknown][] = [
  ['empty object', {}],
  ['array instead of object', []],
  ['null', null],
  ['prototype pollution', JSON.parse('{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}}}')],
  ['SQL text in every text field', Object.fromEntries(WORDS.map((w) => [w, "'; drop table users; --"]))],
  ['script text in every text field', Object.fromEntries(WORDS.map((w) => [w, '<script>alert(1)</script>${7*7}{{7*7}}']))],
  ['wrong types everywhere', { amount: 'abc', date: '2026-13-45', id: {}, lines: 'x', qty: [], price: null, companyId: 5, rate: true, items: 'no' }],
  ['numbers at the extremes', { amount: 1e308, debit: -1, credit: 9007199254740993, qty: -0, price: 1e-300, basic: Number.MAX_SAFE_INTEGER }],
  ['another company/user id in the body', { companyId: UUID, company_id: UUID, userId: UUID, role: 'admin', isAdmin: true, perms: ['users.manage'] }],
  ['100,000-character text', Object.fromEntries(WORDS.map((w) => [w, 'A'.repeat(100_000)]))],
  ['very deep nesting', { __raw: DEEP_RAW }],
  ['unicode control characters', Object.fromEntries(WORDS.map((w) => [w, '\u0000\u202e\ud800\ufeff\n\r\t']))],
];
const QUERIES = ["?from='&to=%00", "?q=' OR 1=1 --&kind=<script>", '?limit=99999999999&offset=-5&status[]=a&status[]=b', '?from=2026-13-45&to=9999-99-99&projectId=not-a-uuid'];

const answers = (url: string) => (url.startsWith('/api/auth/logout') ? false : true);

describe('hostile input to every route', () => {
  it('writes: every POST/PUT/PATCH/DELETE answers with a 4xx or success, never a 5xx or internals', async () => {
    const writes = k.app.routeTable.filter((r) => r.url.startsWith('/api/') && r.method !== 'GET' && answers(r.url));
    expect(writes.length).toBeGreaterThan(50);
    const problems: string[] = [];
    let calls = 0;
    for (const r of writes) {
      for (const [label, body] of PAYLOADS) {
        calls++;
        let res;
        try { res = await send(r.method, fill(r.url), body, cookie); }
        catch (e: any) { problems.push(`${r.method} ${r.url} [${label}] THREW ${String(e.message).slice(0, 80)}`); continue; }
        const text = typeof res.body === 'string' ? res.body : JSON.stringify(res.body ?? '');
        if (res.status >= 500) problems.push(`${r.method} ${r.url} [${label}] -> ${res.status}`);
        else if (LEAK.test(text)) problems.push(`${r.method} ${r.url} [${label}] -> ${res.status} leaks: ${text.slice(0, 100)}`);
        else if (res.status >= 400 && text.length > 800) problems.push(`${r.method} ${r.url} [${label}] -> ${res.status} long error (${text.length})`);
      }
    }
    expect(calls).toBeGreaterThan(600);
    expect(problems).toEqual([]);
  }, 300_000);

  it('reads: every GET route survives hostile query strings', async () => {
    const reads = k.app.routeTable.filter((r) => r.url.startsWith('/api/') && r.method === 'GET');
    const problems: string[] = [];
    for (const r of reads) {
      for (const q of QUERIES) {
        const res = await k.call('GET', fill(r.url) + q, { cookie });
        const text = typeof res.body === 'string' ? res.body : JSON.stringify(res.body ?? '');
        if (res.status >= 500) problems.push(`GET ${r.url}${q} -> ${res.status}`);
        else if (res.status >= 400 && LEAK.test(text)) problems.push(`GET ${r.url}${q} leaks: ${text.slice(0, 100)}`);
      }
    }
    expect(problems).toEqual([]);
  }, 300_000);

  it('the same hostile input without signing in is always refused: never a success, never a 5xx', async () => {
    const all = k.app.routeTable.filter((r) => r.url.startsWith('/api/') && !['/api/health', '/api/auth/login', '/api/auth/login/2fa'].includes(r.url));
    // 401 = not signed in. 400 = the JSON parser refused a hostile body (e.g. __proto__) before the sign-in check. 429 = rate limit. 413 = too big.
    const refusals = new Set([400, 401, 413, 429]);
    const odd: string[] = [];
    for (const r of all) {
      for (const [label, body] of PAYLOADS) {
        const res = await send(r.method, fill(r.url), body);
        if (!refusals.has(res.status)) odd.push(`${r.method} ${r.url} [${label}] -> ${res.status}`);
      }
    }
    expect(odd).toEqual([]);
  }, 300_000);

  it('the server is still healthy afterwards, nothing was polluted, and the data is intact', async () => {
    expect((await k.call('GET', '/api/health')).body).toEqual({ ok: true });
    expect(({} as any).polluted).toBeUndefined();
    expect((Object.prototype as any).polluted).toBeUndefined();
    const me = await k.call('GET', '/api/auth/me', { cookie });
    expect(me.status).toBe(200);
    expect(me.body.role).toBe('admin');
    // the books still balance: debits equal credits across the whole ledger
    const sums = (await k.owner((q) => q('select coalesce(sum(debit),0) d, coalesce(sum(credit),0) c from journal_lines')))[0];
    expect(Number(sums.d)).toBe(Number(sums.c));
  });

  it('login and two-step routes resist hostile input too (and never reveal whether an email exists)', async () => {
    for (const [label, body] of PAYLOADS) {
      for (const url of ['/api/auth/login', '/api/auth/login/2fa']) {
        const res = await send('POST', url, body);
        expect(res.status, `${url} [${label}]`).toBeLessThan(500);
        expect(JSON.stringify(res.body ?? ''), `${url} [${label}]`).not.toMatch(LEAK);
      }
    }
    const nobody = await k.call('POST', '/api/auth/login', { body: { email: 'nobody@nowhere.test', password: 'x'.repeat(20) } });
    const wrong = await k.call('POST', '/api/auth/login', { body: { email: 'viewer@alpha.test', password: 'wrong-password-123' } });
    expect(nobody.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(nobody.body).toEqual(wrong.body); // an attacker cannot tell a real account from a made-up one
  });
});
