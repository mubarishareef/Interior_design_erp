import { today as dubaiToday } from './ledger';
import { beforeAll, describe, expect, it } from 'vitest';
import { makeKit, type Kit } from './testkit';

// Invoice branding (logo, stamp, signature, layout) and per-company document number formats.
let k: Kit;
let admin: string, accountant: string, clerk: string, viewer: string, betaOnly: string;
const acc: Record<string, string> = {};
const tax: Record<string, string> = {};
const today = dubaiToday(); // the same Dubai-time date the server uses (UTC differs from midnight to 4 am)
const yyyy = today.slice(0, 4), yy = today.slice(2, 4), mm = today.slice(5, 7);
const call = (m: string, u: string, cookie = admin, body?: unknown) => k.call(m, u, { cookie, body });
const ok = async (p: Promise<{ status: number; body: any }>) => {
  const r = await p;
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
let customer: string;
const invoice = (extra: object = {}, postNow = true) =>
  call('POST', '/api/sales-docs', admin, {
    kind: 'TAX_INVOICE', customerId: customer, docDate: today, postNow,
    lines: [{ description: 'Progress payment', quantity: 1, unitPrice: 2_150_000, accountId: acc['4010'], taxCodeId: tax.SR }], ...extra,
  });

/** A real, minimal PNG header (the server checks the signature and the stored size, not the picture). */
function png(w: number, h: number, pad = 0) {
  const b = Buffer.alloc(33 + pad);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'latin1'); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
  return b;
}
function multipart(filename: string, content: Buffer | string) {
  const boundary = '----img' + Math.random().toString(16).slice(2);
  const body = Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`), Buffer.isBuffer(content) ? content : Buffer.from(content), Buffer.from(`\r\n--${boundary}--\r\n`)]);
  return { body, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}
const upload = (kind: string, content: Buffer | string, cookie = admin, filename = 'logo.png') => {
  const m = multipart(filename, content);
  return k.call('POST', `/api/company/images/${kind}`, { cookie, body: m.body, headers: m.headers });
};

beforeAll(async () => {
  k = await makeKit();
  [admin, accountant, clerk, viewer, betaOnly] = await Promise.all([k.login('admin'), k.login('accountant'), k.login('clerk'), k.login('viewer'), k.login('betaonly')]);
  for (const a of (await call('GET', '/api/accounts')).body) acc[a.code] = a.id;
  for (const t of (await call('GET', '/api/tax-codes')).body) tax[t.code] = t.id;
  customer = (await ok(call('POST', '/api/parties', admin, { kind: 'customer', name: 'Seven Eleven Design', trn: '105229378200003' }))).id;
}, 180_000);

describe('logo, stamp and signature', () => {
  it('an administrator uploads a PNG; everyone in the company can fetch it; it is served safely', async () => {
    const img = png(600, 200);
    const r = await upload('logo', img);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ kind: 'logo', contentType: 'image/png', width: 600, height: 200 });
    for (const who of [admin, accountant, clerk, viewer]) {
      const g = await call('GET', '/api/company/images/logo', who);
      expect(g.status).toBe(200);
      expect(g.headers['content-type']).toBe('image/png');
      expect(g.headers['x-content-type-options']).toBe('nosniff');
      expect(g.headers['content-security-policy']).toMatch(/sandbox/);
    }
    const list = (await call('GET', '/api/company/images', viewer)).body;
    expect(list.map((x: any) => x.kind)).toEqual(['logo']);
  });

  it('stamp and signature work the same way, replacing keeps one image per kind, and delete removes it', async () => {
    await ok(Promise.resolve(upload('stamp', png(300, 300))));
    await ok(Promise.resolve(upload('signature', png(300, 120))));
    await ok(Promise.resolve(upload('logo', png(400, 150)))); // replace
    expect((await call('GET', '/api/company/images', admin)).body.map((x: any) => x.kind)).toEqual(['logo', 'signature', 'stamp']);
    await ok(call('DELETE', '/api/company/images/signature'));
    expect((await call('GET', '/api/company/images/signature', admin)).status).toBe(404);
    expect((await call('GET', '/api/company/images', admin)).body).toHaveLength(2);
  });

  it('only PNG and JPEG, by content: a PDF, SVG, an executable and an empty file are refused', async () => {
    const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from('1 0 obj<<>>endobj\n%%EOF')]);
    expect((await upload('logo', pdf, admin, 'logo.png')).status).toBe(400);
    expect((await upload('logo', '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>', admin, 'logo.png')).status).toBe(400);
    expect((await upload('logo', Buffer.concat([Buffer.from('MZ'), Buffer.alloc(200, 1)]), admin, 'logo.png')).status).toBe(400);
    expect((await upload('logo', '', admin)).status).toBe(400);
    expect((await call('GET', '/api/company/images/logo', admin)).headers['content-type']).toBe('image/png'); // the good one is untouched
  });

  it('refuses images that are too large in bytes or in pixels, and unknown kinds', async () => {
    expect((await upload('logo', png(100, 100, 600 * 1024))).status).toBe(413);
    const huge = await upload('logo', png(30000, 30000));
    expect(huge.status).toBe(400);
    expect(huge.body.error).toMatch(/pixels/);
    expect((await upload('banner', png(100, 100))).status).toBe(400);
  });

  it('only company administrators change images; everyone outside the company sees nothing', async () => {
    expect((await upload('logo', png(100, 100), accountant)).status).toBe(403);
    expect((await upload('logo', png(100, 100), clerk)).status).toBe(403);
    expect((await call('DELETE', '/api/company/images/logo', accountant)).status).toBe(403);
    expect((await call('GET', '/api/company/images', betaOnly)).body).toEqual([]);
    expect((await call('GET', '/api/company/images/logo', betaOnly)).status).toBe(404);
    expect((await call('GET', '/api/company/images/logo', '')).status).toBe(401);
  });

  it('invoice layout and the default payment mode are saved per company', async () => {
    await ok(call('PUT', '/api/company', admin, { name: 'Alpha Interiors LLC', trn: '100000000000001', invoiceStyle: 'simple', paymentMode: 'Cheque to Alpha Interiors LLC' }));
    const co = (await call('GET', '/api/company', clerk)).body;
    expect(co.invoiceStyle).toBe('simple');
    expect(co.paymentMode).toBe('Cheque to Alpha Interiors LLC');
    expect((await call('PUT', '/api/company', admin, { name: 'Alpha Interiors LLC', invoiceStyle: 'fancy' })).status).toBe(400);
    expect((await call('GET', '/api/company', betaOnly)).body.invoiceStyle).toBe('detailed'); // the other company is unchanged
  });
});

describe('invoice number formats', () => {
  let project: string;
  beforeAll(async () => {
    project = (await ok(call('POST', '/api/projects', admin, { code: '203', name: 'Seven Eleven fit-out' }))).id;
  });
  const numbering = async (cookie = admin) => (await call('GET', '/api/company/numbering', cookie)).body as any[];
  const put = (kind: string, body: object, cookie = admin) => call('PUT', `/api/company/numbering/${kind}`, cookie, body);

  it('starts with the built-in style and shows what the next number will be', async () => {
    const t = (await numbering()).find((x) => x.kind === 'TAX_INVOICE');
    expect(t).toMatchObject({ custom: false, issued: 0, nextNumber: 1, example: `INV-${yyyy}-0001` });
  });

  it("can be set to the client's own style (project / running number / month / year) and continue their count", async () => {
    await ok(put('TAX_INVOICE', { pattern: 'ACME/{project}/{seq}/{mm}/{yy}', seqPad: 0, resetYearly: false, nextNumber: 279 }));
    const t = (await numbering()).find((x) => x.kind === 'TAX_INVOICE');
    expect(t).toMatchObject({ custom: true, nextNumber: 279, example: `ACME/PRJ-01/279/${mm}/${yy}` });
    const a = await ok(invoice({ projectId: project }));
    const doc = (await call('GET', `/api/sales-docs/${a.id}`)).body;
    expect(doc.docNo).toBe(`ACME/203/279/${mm}/${yy}`);
    const b = await ok(invoice({ projectId: project }));
    expect((await call('GET', `/api/sales-docs/${b.id}`)).body.docNo).toBe(`ACME/203/280/${mm}/${yy}`); // gapless, in order
  });

  it('the number is the journal voucher number too, so the books and the invoice agree', async () => {
    const list = (await call('GET', `/api/journals?q=${encodeURIComponent('ACME/203/279')}`)).body;
    expect(list.map((j: any) => j.voucherNo)).toContain(`ACME/203/279/${mm}/${yy}`);
  });

  it('refuses to post when the format needs a project and the invoice has none; the number is NOT used up', async () => {
    const before = (await numbering()).find((x) => x.kind === 'TAX_INVOICE').nextNumber;
    const r = await invoice({}, true);
    expect(r.status).toBe(422);
    expect(r.body.error).toMatch(/project/i);
    expect((await numbering()).find((x) => x.kind === 'TAX_INVOICE').nextNumber).toBe(before); // gapless: a refused invoice leaves no hole
  });

  it('cannot move the next number backwards below numbers already issued', async () => {
    const r = await put('TAX_INVOICE', { pattern: 'ACME/{project}/{seq}/{mm}/{yy}', seqPad: 0, resetYearly: false, nextNumber: 100 });
    expect(r.status).toBe(422);
    expect(r.body.error).toMatch(/already been issued/);
    expect((await put('TAX_INVOICE', { pattern: 'ACME/{project}/{seq}/{mm}/{yy}', seqPad: 0, resetYearly: false, nextNumber: 500 })).status).toBe(200); // forward is fine
  });

  it('rejects unsafe or incomplete formats', async () => {
    for (const bad of [
      { pattern: 'ACME/2026', seqPad: 0, resetYearly: false },                  // no {seq}
      { pattern: 'A-{seq}', seqPad: 4, resetYearly: true },                      // restarts yearly but no year
      { pattern: 'A <script>-{seq}', seqPad: 0, resetYearly: false },           // unsafe characters
      { pattern: 'A-{nope}-{seq}', seqPad: 0, resetYearly: false },             // unknown token
      { pattern: 'A-{seq}-{seq}', seqPad: 0, resetYearly: false },              // two counters
    ]) {
      expect((await put('TAX_INVOICE', bad)).status, JSON.stringify(bad)).toBe(422);
    }
    expect((await numbering()).find((x) => x.kind === 'TAX_INVOICE').pattern).toBe('ACME/{project}/{seq}/{mm}/{yy}'); // unchanged
  });

  it('credit notes and proformas have their own formats and counters; untouched kinds keep the built-in style', async () => {
    const cn = await ok(call('POST', '/api/sales-docs', admin, {
      kind: 'CREDIT_NOTE', customerId: customer, originalDocId: (await call('GET', '/api/sales-docs?kind=TAX_INVOICE')).body.at(-1).id, docDate: today, notes: 'Scope reduced', postNow: true,
      lines: [{ description: 'Credit', quantity: 1, unitPrice: 10_000, accountId: acc['4010'], taxCodeId: tax.SR }],
    }));
    expect((await call('GET', `/api/sales-docs/${cn.id}`)).body.docNo).toBe(`CN-${yyyy}-0001`);
    await ok(put('PROFORMA', { pattern: 'PF/{yyyy}/{seq}', seqPad: 3, resetYearly: true }));
    const pf = await ok(call('POST', '/api/sales-docs', admin, { kind: 'PROFORMA', customerId: customer, docDate: today, lines: [{ description: 'Deposit', quantity: 1, unitPrice: 100_000, accountId: acc['4010'], taxCodeId: tax.SR }] }));
    expect((await call('GET', `/api/sales-docs/${pf.id}`)).body.docNo).toBe(`PF/${yyyy}/001`);
  });

  it('a format that looks like the built-in one keeps counting in the same series (no accidental restart at 1)', async () => {
    await ok(put('CREDIT_NOTE', { pattern: 'CN-{yyyy}-{seq}', seqPad: 4, resetYearly: true }));
    const inv = (await call('GET', '/api/sales-docs?kind=TAX_INVOICE')).body.at(-1).id;
    const cn = await ok(call('POST', '/api/sales-docs', admin, {
      kind: 'CREDIT_NOTE', customerId: customer, originalDocId: inv, docDate: today, notes: 'Second credit', postNow: true,
      lines: [{ description: 'Credit', quantity: 1, unitPrice: 10_000, accountId: acc['4010'], taxCodeId: tax.SR }],
    }));
    expect((await call('GET', `/api/sales-docs/${cn.id}`)).body.docNo).toBe(`CN-${yyyy}-0002`);
  });

  it('reverting to the built-in style is one call, and only an administrator can change formats', async () => {
    expect((await put('TAX_INVOICE', { pattern: null }, accountant)).status).toBe(403);
    expect((await put('TAX_INVOICE', { pattern: 'X-{seq}', seqPad: 0, resetYearly: false }, clerk)).status).toBe(403);
    expect((await call('GET', '/api/company/numbering', accountant)).status).toBe(200); // reading is fine
    await ok(put('TAX_INVOICE', { pattern: null }));
    expect((await numbering()).find((x) => x.kind === 'TAX_INVOICE').custom).toBe(false);
  });

  it('previews a format without saving it', async () => {
    const p = await ok(call('POST', '/api/company/numbering/preview', admin, { pattern: 'BDI/{project}/{seq}/{mm}', seqPad: 0, resetYearly: false, seq: 111, projectCode: '133', date: '2026-04-24' }));
    expect(p.example).toBe('BDI/133/111/04');
    expect((await call('POST', '/api/company/numbering/preview', admin, { pattern: 'bad', seqPad: 0, resetYearly: true })).status).toBe(422);
  });

  it("one company's format never affects the other company", async () => {
    const t = (await numbering(betaOnly)).find((x) => x.kind === 'TAX_INVOICE');
    expect(t.custom).toBe(false);
    expect((await call('PUT', '/api/company/numbering/TAX_INVOICE', betaOnly, { pattern: 'BETA-{seq}', seqPad: 3, resetYearly: false })).status).toBe(200);
    expect((await numbering()).find((x) => x.kind === 'TAX_INVOICE').custom).toBe(false); // Alpha was reverted above and stays that way
  });
});
