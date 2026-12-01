import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app';
import { loadConfig } from './config';
import { makeKit, PW, type Kit } from './testkit';

/**
 * Watching the system (docs/WATCHING-THE-SYSTEM.md): every response carries a request reference, every API call writes ONE compact
 * log line (route pattern, status, milliseconds, random ids, nothing personal), slow calls are flagged, a server error shows its
 * reference and the cause is in the log under the same reference, and scripts/perf-report.mjs reads those lines.
 */
let k: Kit;
let lines: any[] = [];
const stream = { write: (s: string) => { for (const l of s.split('\n')) if (l.trim()) { try { lines.push(JSON.parse(l)); } catch { /* not json */ } } } };
let app: Awaited<ReturnType<typeof buildApp>>;
let cookie = '';
const SECRET_CAUSE = 'cause-with-private-detail-12345';

async function makeLoggingApp(slowMs: string) {
  const was = process.env.SLOW_REQUEST_MS;
  process.env.SLOW_REQUEST_MS = slowMs;
  const a = await buildApp({ db: k.db, config: loadConfig({ DATA_DIR: mkdtempSync(join(tmpdir(), 'ib-o-')) } as any), loginPerMinute: 1000, logger: true, logStream: stream });
  if (was === undefined) delete process.env.SLOW_REQUEST_MS; else process.env.SLOW_REQUEST_MS = was;
  a.get('/api/__boom', async () => { throw new Error(SECRET_CAUSE); }); // a route that always fails, to prove the reference path
  await a.ready();
  return a;
}
const get = async (a: typeof app, url: string, withCookie = true) => a.inject({ method: 'GET', url, headers: withCookie ? { cookie } : {} });

beforeAll(async () => {
  k = await makeKit();
  cookie = await k.login('admin'); // sessions live in the database, so this cookie works on the second app too
  app = await makeLoggingApp('100000'); // nothing counts as slow in the first group of tests
});
afterAll(async () => { await app?.close(); });

describe('request reference', () => {
  it('every response carries X-Request-Id, signed in or not, success or refusal', async () => {
    const ok = await k.call('GET', '/api/health');
    const refused = await k.call('GET', '/api/dashboard'); // no cookie: 401
    expect(refused.status).toBe(401);
    for (const r of [ok, refused]) expect(String(r.headers['x-request-id'])).toMatch(/^[0-9a-f]{16}$/); // random, not a counter
    expect(ok.headers['x-request-id']).not.toBe(refused.headers['x-request-id']);
  });

  it('never trusts a reference sent in by the caller (no log forging)', async () => {
    const r = await k.app.inject({ method: 'GET', url: '/api/health', headers: { 'x-request-id': 'forged\nfake log line' } });
    expect(r.headers['x-request-id']).toMatch(/^[0-9a-f]{16}$/);
  });

  it('a server fault shows the reference, not the cause; the cause is in the log under the same reference', async () => {
    lines = [];
    const r = await get(app, '/api/__boom');
    const body = r.json();
    expect(r.statusCode).toBe(500);
    expect(body).toMatchObject({ error: 'Internal error', code: 'internal' });
    expect(body.requestId).toBe(r.headers['x-request-id']);
    expect(JSON.stringify(body)).not.toContain(SECRET_CAUSE);
    const failed = lines.find((l) => l.msg === 'request failed');
    expect(failed?.reqId).toBe(body.requestId);
    expect(String(failed?.err?.message)).toContain(SECRET_CAUSE);
  });

  it('a refusal (4xx) does not get a reference body', async () => {
    const r = await get(app, '/api/dashboard', false);
    expect(r.statusCode).toBe(401);
    expect(r.json().requestId).toBeUndefined();
  });
});

describe('the one-line request log', () => {
  it('has the route, status, milliseconds and random ids, and nothing personal', async () => {
    lines = [];
    await get(app, '/api/dashboard?name=Mohammed&amount=123456');
    const line = lines.find((l) => l.evt === 'api' && l.route === '/api/dashboard');
    expect(line).toMatchObject({ method: 'GET', status: 200, user: k.users.admin, company: k.companyA });
    expect(typeof line.ms).toBe('number');
    const text = JSON.stringify(line);
    for (const leak of ['Mohammed', '123456', 'admin@alpha.test', PW, cookie.split('=')[1]!, 'name=', 'cookie']) expect(text).not.toContain(leak);
  });

  it('logs the route PATTERN, never the real address (ids, names)', async () => {
    lines = [];
    const fake = '3f2b1c9e-6a1d-4b7e-9c55-0a1b2c3d4e5f';
    await get(app, `/api/sales-docs/${fake}`);
    const line = lines.find((l) => l.evt === 'api' && String(l.route).startsWith('/api/sales-docs'));
    expect(line.route).toBe('/api/sales-docs/:id');
    expect(JSON.stringify(line)).not.toContain(fake);
  });

  it('writes no line for the web files themselves, only API calls', async () => {
    lines = [];
    await get(app, '/robots.txt', false);
    expect(lines.filter((l) => l.evt === 'api' || l.evt === 'slow')).toHaveLength(0);
  });

  it('flags a call slower than SLOW_REQUEST_MS as a slow warning', async () => {
    const slow = await makeLoggingApp('0'); // everything is "slow" at 0 ms
    lines = [];
    await get(slow, '/api/dashboard');
    const line = lines.find((l) => l.evt === 'slow' && l.route === '/api/dashboard');
    expect(line).toBeTruthy();
    expect(line.level).toBe(40); // warn
    await slow.close();
  });
});

describe('scripts/perf-report.mjs', () => {
  it('turns the log lines into a report with usage, speed and the error reference', async () => {
    lines = [];
    for (let i = 0; i < 3; i++) await get(app, '/api/dashboard');
    await get(app, '/api/accounts');
    const boom = await get(app, '/api/__boom');
    const file = join(mkdtempSync(join(tmpdir(), 'ib-pr-')), 'log.txt');
    writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n'));
    const script = resolve(__dirname, '../../../scripts/perf-report.mjs');
    const r = spawnSync(process.execPath, [script, file], { encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/GET \/api\/dashboard\s+3\s/);       // used 3 times
    expect(r.stdout).toMatch(/GET \/api\/accounts\s+1\s/);
    expect(r.stdout).toContain(boom.json().requestId);              // the error is listed with its reference...
    expect(r.stdout).toContain(SECRET_CAUSE);                       // ...and its cause, joined from the error line
    expect(r.stdout).toContain('SLOWEST FUNCTIONS');
  });

  it('says so plainly when there is nothing to read', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'ib-pr-')), 'empty.txt');
    writeFileSync(file, 'not json\n{"msg":"hello"}\n');
    const r = spawnSync(process.execPath, [resolve(__dirname, '../../../scripts/perf-report.mjs'), file], { encoding: 'utf8' });
    expect(r.stdout).toContain('No API log lines found');
  });
});
