#!/usr/bin/env node
/**
 * perf-report: turns the server's log into a plain table of "what do people use, what is slow, what fails".
 *
 * How to run (on the server, from the project folder):
 *   docker compose logs api --no-log-prefix --since 168h | node scripts/perf-report.mjs
 *   node scripts/perf-report.mjs saved-log.txt            (a log you saved earlier)
 *   node scripts/perf-report.mjs --slow 500 saved-log.txt (flag anything over 500 ms)
 *
 * It reads only the compact lines the server writes for every API call (evt "api" / "slow": route pattern, status, milliseconds, random
 * user and company ids) and the "request failed" error lines. No names, amounts, request bodies or IP addresses are in the log.
 * Read it weekly for the first months, and keep each report: a function that gets slower week after week is the early warning.
 */
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';

const args = process.argv.slice(2);
let slowMs = 1000;
let file = null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--slow') slowMs = Number(args[++i]);
  else file = args[i];
}

const stats = new Map(); // "METHOD route" -> { ms: [], errors, users:Set, companies:Set }
const failures = []; // 5xx lines
const errorLog = new Map(); // reqId -> message from the "request failed" line
let first = Infinity, last = 0, total = 0;

function take(line) {
  let o;
  try { o = JSON.parse(line); } catch { return; }
  if (o.msg === 'request failed' && o.reqId) {
    errorLog.set(o.reqId, String(o.err?.message ?? o.err?.type ?? 'no message').slice(0, 160));
    return;
  }
  if (o.evt !== 'api' && o.evt !== 'slow') return;
  total++;
  if (typeof o.time === 'number') { first = Math.min(first, o.time); last = Math.max(last, o.time); }
  const k = `${o.method} ${o.route}`;
  const s = stats.get(k) ?? { ms: [], errors: 0, users: new Set(), companies: new Set() };
  s.ms.push(o.ms);
  if (o.status >= 500) { s.errors++; failures.push({ k, status: o.status, ms: o.ms, time: o.time, reqId: o.reqId }); }
  if (o.user) s.users.add(o.user);
  if (o.company) s.companies.add(o.company);
  stats.set(k, s);
}

const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
const pad = (v, n) => String(v).padEnd(n);
const num = (v, n) => String(v).padStart(n);

const input = file ? createReadStream(file) : process.stdin;
const rl = createInterface({ input });
rl.on('line', take);
rl.on('close', () => {
  if (!total) { console.log('No API log lines found. Is the server running with logging on, and did you pipe the right log?'); return; }
  const rows = [...stats.entries()].map(([k, s]) => {
    const sorted = [...s.ms].sort((a, b) => a - b);
    return { k, n: sorted.length, p50: pct(sorted, 50), p95: pct(sorted, 95), max: sorted[sorted.length - 1], slow: sorted.filter((m) => m >= slowMs).length, err: s.errors, users: s.users.size };
  });
  const span = last > first ? `${new Date(first).toISOString().slice(0, 16)} to ${new Date(last).toISOString().slice(0, 16)} UTC` : 'unknown span';
  console.log(`\nInterior Books performance report\n${total} API calls, ${span}, "slow" = ${slowMs} ms or more\n`);

  console.log('SLOWEST FUNCTIONS (by 95th percentile: 95 of 100 calls were faster than this)');
  console.log(`${pad('function', 46)}${num('calls', 7)}${num('p50 ms', 8)}${num('p95 ms', 8)}${num('max ms', 8)}${num('slow', 6)}${num('errors', 8)}`);
  for (const r of [...rows].sort((a, b) => b.p95 - a.p95).slice(0, 15))
    console.log(`${pad(r.k.slice(0, 45), 46)}${num(r.n, 7)}${num(r.p50, 8)}${num(r.p95, 8)}${num(r.max, 8)}${num(r.slow, 6)}${num(r.err, 8)}`);

  console.log('\nMOST USED FUNCTIONS (what the client actually does)');
  console.log(`${pad('function', 46)}${num('calls', 7)}${num('people', 8)}`);
  for (const r of [...rows].sort((a, b) => b.n - a.n).slice(0, 15)) console.log(`${pad(r.k.slice(0, 45), 46)}${num(r.n, 7)}${num(r.users, 8)}`);

  console.log('\nSERVER ERRORS (5xx). Each one has a reference: the person saw "(reference ...)" on screen');
  if (!failures.length) console.log('none');
  for (const f of failures.slice(-15)) console.log(`${f.time ? new Date(f.time).toISOString().slice(0, 19) : '?'}  ${pad(f.k, 40)} ${f.status}  ref ${f.reqId ?? '?'}  ${errorLog.get(f.reqId) ?? ''}`);

  const never = rows.filter((r) => r.n <= 2).length;
  console.log(`\n${rows.length} different functions were used; ${never} of them only once or twice (candidates for "nobody needs this" or "nobody found it").`);
  console.log('Read this report every week for the first months and keep each one: a function whose p95 grows week after week is the early warning.\n');
});
