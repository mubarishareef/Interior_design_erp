import { Worker } from 'node:worker_threads';
import { z } from 'zod';
import type { Db } from '@interior-books/db';
import { bad, conflict, forbidden, inCompany, parse, unprocessable } from '../context';
import type { Routes } from '../http';
import { audit, loadPostingContext, nextNo, postVoucher } from '../ledger';
import { isoDate } from '../schemas';
import { toFils, type VoucherDraft } from '@interior-books/engine';
import { makeLimiter } from '../limiter';
import { MAX_UPLOAD } from './attachments';
import { nextCode } from './parties';

const MAX_ROWS = 5000;

/** Minimal RFC-4180 CSV reader (quotes, escaped quotes, commas and newlines inside quotes). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  const s = text.replace(/^﻿/, '');
  // ONE delimiter for the whole file, decided from the header line — a comma decimal in a semicolon file must not split cells
  const first = s.split(/\r?\n/)[0] ?? '';
  const count = (d: string) => first.split(d).length - 1;
  const delim = [',', ';', '\t'].reduce((best, d) => (count(d) > count(best) ? d : best), ',');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((x) => x.trim() !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((x) => x.trim() !== '')) rows.push(row);
  (rows as any).decimalComma = delim === ';'; // European-style files: 1.234,50
  return rows;
}

/** Reject an archive whose central directory declares too many entries or too much unpacked data. */
function checkZip(buf: Buffer) {
  const refuse = () => bad('That workbook is too large or not a normal Excel file');
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw refuse();
  const entries = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  if (entries === 0 || entries > 200) throw refuse();
  let total = 0;
  for (let i = 0; i < entries; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw refuse();
    const size = buf.readUInt32LE(p + 24);
    if (size > 15_000_000) throw refuse();
    total += size;
    p += 46 + buf.readUInt16LE(p + 28) + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  if (total > 40_000_000) throw refuse();
}

/** Unpack an .xlsx in a separate, memory-capped thread. `all` = every sheet (workbook import), otherwise the first sheet only. */
function readXlsxInWorker<T>(buf: Buffer, all: boolean, pick: (m: any) => T): Promise<T> {
  // .xlsx (a zip). Loaded lazily: the reader is only needed when someone imports a workbook.
  // A real workbook is a zip that contains xl/workbook.xml. Check that before handing it to the library,
  // and never let a broken file hold the request open.
  if (!buf.includes('xl/workbook.xml') || !buf.includes(Buffer.from([0x50, 0x4b, 0x05, 0x06]))) {
    throw bad('That is not a valid Excel (.xlsx) workbook — save it as .xlsx or CSV and try again');
  }
  checkZip(buf); // cheap structural check of the declared sizes
  // The declared sizes can be forged, so the real unpacking happens in a separate thread with a memory cap and a
  // timeout: a zip bomb can only crash that thread, never the server. At most 2 run at once (a few more wait, the rest are
  // told to try again), so a burst of uploads cannot start dozens of them and exhaust the server's memory.
  return xlsxLimiter(() => new Promise<T>((resolve, reject) => {
    const w = new Worker(new URL('./xlsx-worker.mjs', import.meta.url), {
      workerData: { buf, all },
      resourceLimits: { maxOldGenerationSizeMb: 192, maxYoungGenerationSizeMb: 32 },
    });
    const fail = () => reject(bad('Could not read that Excel file — save it as .xlsx (or CSV) and try again'));
    const timer = setTimeout(() => { void w.terminate(); fail(); }, all ? 20_000 : 10_000);
    w.once('message', (m: any) => { clearTimeout(timer); void w.terminate(); m.ok ? resolve(pick(m)) : fail(); });
    w.once('error', () => { clearTimeout(timer); fail(); });
    w.once('exit', (code) => { clearTimeout(timer); if (code !== 0) fail(); });
  }));
}

/** Process-wide: every import route shares it. */
export const xlsxLimiter = makeLimiter(2, 8);

const isXlsx = (buf: Buffer) => buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b;

async function readRows(buf: Buffer): Promise<string[][]> {
  if (isXlsx(buf)) return readXlsxInWorker(buf, false, (m) => m.rows as string[][]);
  if (buf.includes(0)) throw bad('That does not look like a CSV or Excel (.xlsx) file');
  return parseCsv(buf.toString('utf8'));
}

/** Every sheet of a workbook (a CSV counts as one sheet). Used by the monthly-workbook import. */
export async function readWorkbook(buf: Buffer): Promise<{ name: string; rows: string[][] }[]> {
  if (isXlsx(buf)) return readXlsxInWorker(buf, true, (m) => m.sheets as { name: string; rows: string[][] }[]);
  if (buf.includes(0)) throw bad('That does not look like a CSV or Excel (.xlsx) file');
  return [{ name: 'CSV file', rows: parseCsv(buf.toString('utf8')) }];
}

/** Stop spreadsheet-formula text ("=HYPERLINK(...)") from ever being stored as live content. */
export const neutralize = (s: string) => (/^[=+@]/.test(s) || /^-[^0-9.]/.test(s) ? `'${s}` : s);
const cleanText = (s: string | undefined) => neutralize((s ?? '').trim());
const dec = (s: string | undefined, decimalComma = false) => {
  const t = decimalComma ? (s ?? '').replace(/[.\s]/g, '').replace(',', '.') : (s ?? '').replace(/[,\s]/g, '');
  if (t === '') return 0;
  if (!/^-?\d+(\.\d{1,2})?$/.test(t)) return NaN;
  return toFils(Number(t));
};

interface Parsed<T> { rows: T[]; errors: { row: number; message: string }[] }

function table(rows: string[][], required: string[]): { head: Map<string, number>; body: string[][]; decimalComma: boolean } {
  const decimalComma = !!(rows as any).decimalComma;
  if (rows.length < 2) throw bad('The file has no data rows');
  if (rows.length - 1 > MAX_ROWS) throw bad(`Too many rows (max ${MAX_ROWS})`);
  const width = rows[0].length;
  for (let i = 1; i < rows.length; i++) {
    // ANY extra cell is refused (even an empty one): `1020,12,345.00,` is the number 12,345.00 split by its thousands comma
    if (rows[i].length > width) throw bad(`Row ${i + 1} has more columns than the header. If amounts contain commas (1,234.50) put quotes around them, or save the file as .xlsx.`);
    while (rows[i].length < width) rows[i].push('');
    rows[i] = rows[i].slice(0, width);
  }
  const head = new Map(rows[0].map((h, i) => [h.trim().toLowerCase(), i] as const));
  const missing = required.filter((r) => !head.has(r));
  if (missing.length) throw bad(`Missing column(s): ${missing.join(', ')}`);
  return { head, body: rows.slice(1), decimalComma };
}

export function importRoutes(r: Routes, db: Db) {
  const upload = async (req: any): Promise<Buffer> => {
    const file = await req.file();
    if (!file) throw bad('Choose a file');
    const buf: Buffer = await file.toBuffer();
    if (file.file.truncated || buf.length > MAX_UPLOAD) throw Object.assign(new Error('File too large (max 5 MB)'), { statusCode: 413 });
    return buf;
  };
  const Q = z.object({ commit: z.enum(['0', '1']).default('0'), asOf: isoDate.optional() });

  // ---------------- parties (customers / suppliers) ----------------
  r.rawPost('/api/import/parties', 'import.run', async (a, req) => {
    const q = parse(Q, req.query);
    const { head, body } = table(await readRows(await upload(req)), ['name']);
    const get = (row: string[], k: string) => (head.has(k) ? row[head.get(k)!] : undefined);
    const out: Parsed<any> = { rows: [], errors: [] };
    const seen = new Set<string>();
    body.forEach((row, i) => {
      const n = i + 2;
      const name = cleanText(get(row, 'name'));
      const type = (get(row, 'type') ?? 'customer').trim().toLowerCase() || 'customer';
      const trn = (get(row, 'trn') ?? '').replace(/[\s-]/g, '');
      if (!name) return void out.errors.push({ row: n, message: 'Name is required' });
      if (!['customer', 'supplier', 'both'].includes(type)) return void out.errors.push({ row: n, message: `Type "${type}" must be customer, supplier or both` });
      if (trn && !/^\d{15}$/.test(trn)) return void out.errors.push({ row: n, message: 'TRN must be 15 digits' });
      const key = `${type === 'supplier' ? 's' : 'c'}:${name.toLowerCase()}`;
      if (seen.has(key)) return void out.errors.push({ row: n, message: `"${name}" appears twice in the file` });
      seen.add(key);
      const terms = Number(get(row, 'terms') ?? 30) || 30;
      out.rows.push({ type, name, trn: trn || null, email: cleanText(get(row, 'email')) || null, phone: cleanText(get(row, 'phone')) || null, address: cleanText(get(row, 'address')) || null, terms });
    });
    if (q.commit !== '1') return { dryRun: true, valid: out.rows.length, errors: out.errors, preview: out.rows.slice(0, 10) };
    if (out.errors.length) throw unprocessable('Fix the errors first — nothing was imported');
    return inCompany(db, a, async (c) => {
      for (const p of out.rows) {
        const code = await nextCode(c, p.type === 'supplier' ? 'party-supplier' : 'party-customer', p.type === 'supplier' ? 'S' : 'C');
        await c.q(`insert into parties (company_id, kind, code, name, trn, email, phone, address, payment_terms_days) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [c.companyId, p.type, code, p.name, p.trn, p.email, p.phone, p.address, p.terms]);
      }
      await audit(c, 'import', 'parties', null, null, { rows: out.rows.length });
      return { dryRun: false, created: out.rows.length, errors: [] };
    });
  });

  // ---------------- chart of accounts ----------------
  r.rawPost('/api/import/accounts', 'accounts.write', async (a, req) => {
    const q = parse(Q, req.query);
    const { head, body } = table(await readRows(await upload(req)), ['code', 'name', 'type']);
    const types = new Map(['Asset', 'Liability', 'Equity', 'Revenue', 'Expense'].map((t) => [t.toLowerCase(), t]));
    const out: Parsed<any> = { rows: [], errors: [] };
    const seen = new Set<string>();
    body.forEach((row, i) => {
      const n = i + 2;
      const code = (row[head.get('code')!] ?? '').trim();
      const name = cleanText(row[head.get('name')!]);
      const type = types.get((row[head.get('type')!] ?? '').trim().toLowerCase());
      if (!/^[0-9A-Za-z.\-]{2,12}$/.test(code)) return void out.errors.push({ row: n, message: 'Code must be 2-12 letters/digits' });
      if (!name) return void out.errors.push({ row: n, message: 'Name is required' });
      if (!type) return void out.errors.push({ row: n, message: 'Type must be Asset, Liability, Equity, Revenue or Expense' });
      if (seen.has(code)) return void out.errors.push({ row: n, message: `Code ${code} appears twice` });
      seen.add(code);
      out.rows.push({ code, name, type, bank: head.has('bank') && /^(1|yes|true|y)$/i.test((row[head.get('bank')!] ?? '').trim()) });
    });
    return inCompany(db, a, async (c) => {
      const existing = new Set((await c.q('select code from accounts')).map((x) => x.code));
      for (const row of out.rows) if (existing.has(row.code)) out.errors.push({ row: 0, message: `Account ${row.code} already exists` });
      if (q.commit !== '1') return { dryRun: true, valid: out.rows.length, errors: out.errors, preview: out.rows.slice(0, 10) };
      if (out.errors.length) throw unprocessable('Fix the errors first — nothing was imported');
      for (const p of out.rows) await c.q(`insert into accounts (company_id, code, name, type, is_bank) values ($1,$2,$3,$4,$5)`, [c.companyId, p.code, p.name, p.type, p.bank]);
      await audit(c, 'import', 'accounts', null, null, { rows: out.rows.length });
      return { dryRun: false, created: out.rows.length, errors: [] };
    });
  });

  // ---------------- opening trial balance ----------------
  // Receivable, payable and VAT accounts are EXCLUDED: open invoices/bills must be entered as documents so the
  // customer/supplier ledgers, aging and the VAT return stay correct. Everything else comes in as one balanced entry.
  r.rawPost('/api/import/opening-balances', 'import.run', async (a, req) => {
    const q = parse(Q, req.query);
    if (!q.asOf) throw bad('Say the date the balances are as at (asOf=YYYY-MM-DD)');
    if (!a.perms.has('journal.post')) throw forbidden('Missing permission: journal.post');
    const { head, body, decimalComma } = table(await readRows(await upload(req)), ['account']);
    return inCompany(db, a, async (c) => {
      const pc = await loadPostingContext(c);
      const byCode = new Map(pc.accounts.map((x) => [x.code, x]));
      const blocked = new Map(['receivable', 'payable'].map((role) => [(pc.map as any)[role] as string, role]));
      const errors: { row: number; message: string }[] = [];
      const lines: VoucherDraft['lines'] = [];
      body.forEach((row, i) => {
        const n = i + 2;
        const code = (row[head.get('account')!] ?? '').trim();
        const acc = byCode.get(code);
        if (!acc) return void errors.push({ row: n, message: `Unknown account "${code}"` });
        if (!acc.isPostable) return void errors.push({ row: n, message: `${code} is a group account` });
        if (blocked.has(acc.id)) return void errors.push({ row: n, message: `${code} (${acc.name}) is fed by invoices/bills — enter the open documents instead of a balance (VAT accounts MAY be loaded here)` });
        let dr = dec(row[head.get('debit') ?? -1], decimalComma);
        let cr = dec(row[head.get('credit') ?? -1], decimalComma);
        if (Number.isNaN(dr) || Number.isNaN(cr)) return void errors.push({ row: n, message: 'Debit/credit must be numbers with at most 2 decimals' });
        if (!head.has('debit') && !head.has('credit')) return void errors.push({ row: n, message: 'Add a debit and a credit column' });
        if (dr < 0 || cr < 0) return void errors.push({ row: n, message: 'Amounts cannot be negative' });
        if (dr > 0 && cr > 0) { if (dr >= cr) { dr -= cr; cr = 0; } else { cr -= dr; dr = 0; } }
        if (dr === 0 && cr === 0) return;
        lines.push({ accountId: acc.id, debit: dr, credit: cr, role: 'other', narration: 'Opening balance' });
      });
      const dr = lines.reduce((t, l) => t + l.debit, 0), cr = lines.reduce((t, l) => t + l.credit, 0);
      if (!errors.length && dr !== cr) errors.push({ row: 0, message: `The balances do not balance: debit ${(dr / 100).toFixed(2)} vs credit ${(cr / 100).toFixed(2)}` });
      const already = (await c.q(`select voucher_no from journal_entries where type = 'OB' and reverses_id is null and not exists (select 1 from journal_entries x where x.reverses_id = journal_entries.id) limit 1`))[0];
      if (already && !errors.length) errors.push({ row: 0, message: `Opening balances were already loaded (${already.voucherNo}). Reverse that entry first if you need to redo them.` });
      const summary = { debit: dr, credit: cr, accounts: lines.length };
      if (q.commit !== '1') return { dryRun: true, valid: lines.length, errors, summary };
      if (errors.length) throw unprocessable('Fix the errors first — nothing was posted');
      const draft: VoucherDraft = { type: 'OB', date: q.asOf!, narration: `Opening balances as at ${q.asOf}`, reference: 'OPENING', lines };
      const id = await postVoucher(c, pc, draft, { voucherNo: await nextNo(c, 'OB', q.asOf!), sourceType: undefined });
      await audit(c, 'import', 'opening_balances', id, null, summary);
      return { dryRun: false, id, errors: [], summary };
    });
  });
}

export { conflict };
