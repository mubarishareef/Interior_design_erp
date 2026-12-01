// HTTP smoke test of the Next.js-hosted API against the local demo data. Prints results only (never credentials).
//   node scripts/smoke.mjs http://localhost:3100 ../../.local/demo-output.txt
import fs from 'node:fs';
const [base, loginsFile] = process.argv.slice(2);
const line = fs.readFileSync(loginsFile, 'utf8').split('\n').find((l) => /@/.test(l) && /admin/.test(l) && /both/.test(l))
  ?? fs.readFileSync(loginsFile, 'utf8').split('\n').find((l) => /@/.test(l) && /admin/.test(l));
const [email, password] = line.trim().split(/\s+/);
let cookie = '';
const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? '  ' + detail : ''}`); };
async function call(method, path, body, { csrf = true } = {}) {
  const headers = { ...(cookie ? { cookie } : {}), ...(csrf ? { 'x-ib-csrf': '1' } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) };
  const r = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  const sc = r.headers.getSetCookie?.() ?? [];
  for (const c of sc) if (/ib_session=/.test(c)) cookie = c.split(';')[0];
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, headers: r.headers, json, setCookie: sc };
}

let r = await call('GET', '/api/health', undefined, { csrf: false });
check('GET /api/health', r.status === 200 && r.json?.ok === true, JSON.stringify(r.json));
check('security headers on /api', r.headers.get('cache-control') === 'no-store' && /^[0-9a-f]{16}$/.test(r.headers.get('x-request-id') ?? '') && r.headers.get('x-robots-tag') === 'noindex, nofollow, noarchive' && !!r.headers.get('content-security-policy'),
  `cache=${r.headers.get('cache-control')} reqid=${r.headers.get('x-request-id')}`);

r = await call('POST', '/api/auth/login', { email, password }, { csrf: false });
check('login without X-IB-CSRF refused 403', r.status === 403 && r.json?.error === 'Missing CSRF header', JSON.stringify(r.json));
r = await call('POST', '/api/auth/login', { email, password: 'wrong-password-123' });
check('wrong password 401 generic message', r.status === 401 && r.json?.code === 'unauthorized');
r = await call('POST', '/api/auth/login', { email, password });
const sc = r.setCookie.join(' | ');
check('login OK sets httpOnly SameSite=Lax session cookie', r.status === 200 && /ib_session=/.test(sc) && /HttpOnly/i.test(sc) && /SameSite=Lax/i.test(sc), `status ${r.status}`);

r = await call('GET', '/api/auth/me');
const companies = r.json?.companies ?? [];
check('GET /api/auth/me', r.status === 200 && companies.length >= 1 && Array.isArray(r.json?.perms), `companies=${companies.length} role=${r.json?.role}`);
if (!r.json?.companyId) {
  r = await call('POST', '/api/auth/company', { companyId: companies[0].id });
  check('switch company', r.status === 200);
}

r = await call('GET', '/api/sales-docs');
const doc = (r.json ?? [])[0];
check('GET /api/sales-docs (RLS-bound tx as restricted login)', r.status === 200 && Array.isArray(r.json) && r.json.length > 0, `${r.json?.length} docs`);
check('date column serialised as YYYY-MM-DD text (original parser)', /^\d{4}-\d{2}-\d{2}$/.test(doc?.docDate ?? ''), `docDate=${JSON.stringify(doc?.docDate)}`);
check('money (int8) serialised as JSON number', typeof doc?.gross === 'number', `gross=${JSON.stringify(doc?.gross)}`);

r = await call('GET', `/api/sales-docs/${doc.id}`);
check('GET /api/sales-docs/:id with lines', r.status === 200 && Array.isArray(r.json?.lines) && r.json.lines.length > 0 && typeof r.json.lines[0].quantity === 'number', `quantity type=${typeof r.json?.lines?.[0]?.quantity}`);

r = await call('GET', '/api/reports/trial-balance');
check('trial balance balanced', r.status === 200 && r.json?.balanced === true, `debit=${r.json?.debit} credit=${r.json?.credit}`);

r = await call('GET', '/api/dashboard');
check('dashboard', r.status === 200 && typeof r.json?.drafts !== 'undefined');

if (companies.length > 1) {
  const other = companies[1].id;
  r = await call('GET', `/api/sales-docs/${doc.id}`);
  const before = r.status;
  await call('POST', '/api/auth/company', { companyId: other });
  r = await call('GET', `/api/sales-docs/${doc.id}`);
  check("another company's document is invisible (RLS) -> 404", before === 200 && r.status === 404, `status ${r.status}`);
  await call('POST', '/api/auth/company', { companyId: companies[0].id });
}

r = await call('DELETE', '/api/health');
check('wrong method -> 404 JSON (Fastify semantics, not 405)', r.status === 404 && r.json?.code === 'not_found', `status ${r.status}`);
r = await call('GET', '/api/does-not-exist');
check('unknown route -> 404 {error:"Not found"}', r.status === 404 && r.json?.error === 'Not found');
r = await call('GET', '/api/sales-docs/not-a-uuid');
check('invalid id -> 400 bad_request', r.status === 400 && r.json?.code === 'bad_request', JSON.stringify(r.json));
const bad = await fetch(base + '/api/journals', { method: 'POST', headers: { cookie, 'x-ib-csrf': '1', 'content-type': 'application/json' }, body: '{not json' });
check('malformed JSON -> 400', bad.status === 400);

r = await call('POST', '/api/auth/logout');
check('logout', r.status === 200);
r = await call('GET', '/api/auth/me');
check('after logout -> 401', r.status === 401);

const failed = results.filter((x) => !x).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
