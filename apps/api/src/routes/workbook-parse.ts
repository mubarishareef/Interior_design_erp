// Reading the client's Excel workbook: find each sheet's header row, work out what kind of sheet it is from its column names,
// and check every row. Pure functions: no database, no network, so every rule can be tested with plain arrays.

export type SheetKind = 'vat_bills' | 'fuel' | 'non_vat' | 'employees';
export const KIND_LABEL: Record<SheetKind, string> = {
  vat_bills: 'Bills with VAT',
  fuel: 'Fuel bills',
  non_vat: 'Bills without VAT',
  employees: 'Employee list',
};

export type RowStatus = 'ok' | 'warning' | 'error' | 'skipped';
export interface RowResult<D = Record<string, any>> { row: number; status: RowStatus; messages: string[]; data: D }
export interface SheetAnalysis {
  name: string;
  kind: SheetKind | null;
  headerRow: number | null;               // 1-based Excel row number of the header
  columns: Record<string, string>;        // our field -> the heading the client used
  unmapped: string[];                     // headings we did not use
  rows: RowResult[];
  hint: string | null;                    // why a sheet was not recognised
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');

// ------------------------------------------------------------------------------------------------ headings
const ID_FIELDS: Record<SheetKind, { required: string[]; optional: string[]; forbidden?: string[]; minScore: number }> = {
  vat_bills: { required: ['date', 'amount', 'vat'], optional: ['description', 'vatNo', 'total', 'invoiceNo', 'slNo', 'supplier', 'project', 'accountCode', 'remarks'], forbidden: ['vehicleNo'], minScore: 4 },
  fuel: { required: ['date', 'amount', 'vehicleNo'], optional: ['vat', 'total', 'slNo', 'description', 'supplier', 'project', 'remarks'], minScore: 3 },
  non_vat: { required: ['date', 'amount', 'description'], optional: ['remarks', 'slNo', 'supplier', 'project', 'accountCode'], forbidden: ['vat', 'vehicleNo'], minScore: 3 },
  employees: { required: ['name'], optional: ['designation', 'contact', 'emiratesId', 'labourCardExpiry', 'visaExpiry', 'passportExpiry', 'company', 'phoneHome', 'passportNo', 'nationality', 'slNo'], minScore: 4 },
};

/** Which of our fields a heading means, for a kind of sheet. null = not one we use. */
export function fieldFor(kind: SheetKind, heading: string): string | null {
  const h = norm(heading);
  if (!h) return null;
  if (/^(sl|sr|s)?(no|num|number)$|^(sl|sr)$|^slno$|^serial(no)?$|^sno$/.test(h)) return 'slNo';
  if (kind === 'employees') {
    if (/expiry|expire|validity|validuntil/.test(h)) {
      if (/labou?r/.test(h)) return 'labourCardExpiry';
      if (/passport|^pp/.test(h)) return 'passportExpiry';
      if (/visa|eid|emirates|residen/.test(h)) return 'visaExpiry';
      return null;
    }
    if (/home|overseas|abroad|country/.test(h) && /phone|mobile|contact|tel/.test(h)) return 'phoneHome';
    if (/contact|mobile|phone|tel/.test(h)) return 'contact';
    if (/passport/.test(h)) return 'passportNo';
    if (/emiratesid|eidno|^eid$|^eidnumber$|emiratesidno/.test(h)) return 'emiratesId';
    if (/^company/.test(h)) return 'company';
    if (/nationality/.test(h)) return 'nationality';
    if (/^(employee)?name$|employeename|fullname|^staffname/.test(h)) return 'name';
    if (/designation|position|jobtitle|^title$|trade/.test(h)) return 'designation';
    return null;
  }
  if (/total|grandtotal/.test(h)) return 'total';
  if (/vatno|vatnumber|vatregistration|vatreg|^trn|taxregistration|^vatid/.test(h)) return 'vatNo';
  if (/^(invoice|bill|inv)(no|num|number)$|^invoice$|^billno$/.test(h)) return 'invoiceNo';
  if (/vehicle|plate|^veh/.test(h)) return 'vehicleNo';
  if (/^date$|^invoicedate$|^billdate$|^dateofinvoice$|^dated$/.test(h)) return 'date';
  if (/^(vat|vatamount|vataed|vat5|vat5percent|tax|taxamount)$/.test(h)) return 'vat';
  if (/^(amount|netamount|amountaed|amountbeforevat|taxableamount|value)$/.test(h)) return 'amount';
  if (/descript|detail|material|particular|^items?$|narration/.test(h)) return 'description';
  if (/remark|^notes?$|comment/.test(h)) return 'remarks';
  if (/^(supplier|vendor|payee|suppliername|vendorname|party|paidto)$/.test(h)) return 'supplier';
  if (/^(project|job|jobno|projectcode|projectno|jobnumber)$/.test(h)) return 'project';
  if (/^(account|accountcode|ledger|ledgeraccount)$/.test(h)) return 'accountCode';
  return null;
}

interface Candidate { kind: SheetKind; headerIdx: number; map: Map<string, number>; score: number }

function scoreRow(kind: SheetKind, cells: string[], forced = false): Candidate | null {
  const map = new Map<string, number>();
  cells.forEach((c, i) => {
    const f = fieldFor(kind, String(c ?? ''));
    if (f && !map.has(f)) map.set(f, i);
  });
  const spec = ID_FIELDS[kind];
  if (!spec.required.every((f) => map.has(f))) return null;
  if (spec.forbidden?.some((f) => map.has(f))) return null;
  const score = [...map.keys()].filter((f) => spec.required.includes(f) || spec.optional.includes(f)).length;
  if (score < (forced ? spec.required.length : spec.minScore)) return null; // a sheet the user classified by hand only needs its required columns
  return { kind, headerIdx: -1, map, score };
}

function kindHint(sheetName: string, rows: string[][]): SheetKind | null {
  const text = norm([sheetName, ...rows.slice(0, 6).map((r) => r.join(' '))].join(' '));
  if (/withoutvat|novat|nonvat/.test(text)) return 'non_vat';
  if (/fuel|petrol|diesel/.test(text)) return 'fuel';
  if (/employee|staff|manpower|labourlist/.test(text)) return 'employees';
  if (/vat/.test(text)) return 'vat_bills';
  return null;
}

// ------------------------------------------------------------------------------------------------ cell values
/** A date in the client's style first: day/month/year ("4/8/2026"), then ISO, "4 Aug 2026", or an Excel serial number. */
export function parseDateCell(input: string | undefined | null): string | null {
  const t = String(input ?? '').trim();
  if (!t) return null;
  const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  let y: number, mo: number, d: number;
  let m: RegExpExecArray | null;
  if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/.exec(t))) { y = +m[1]; mo = +m[2]; d = +m[3]; }
  else if ((m = /^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2}|\d{4})$/.exec(t))) { d = +m[1]; mo = +m[2]; y = m[3].length === 2 ? 2000 + +m[3] : +m[3]; }
  else if ((m = /^(\d{1,2})[\s\-\/.]*([A-Za-z]{3,9})[\s\-\/.,]*(\d{2}|\d{4})$/.exec(t))) {
    const i = MON.indexOf(m[2].slice(0, 3).toLowerCase());
    if (i < 0) return null;
    d = +m[1]; mo = i + 1; y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
  } else if (/^\d{5}(\.\d+)?$/.test(t) && +t >= 36526 && +t <= 73050) {
    const dt = new Date(Date.UTC(1899, 11, 30) + Math.floor(+t) * 86400_000);
    y = dt.getUTCFullYear(); mo = dt.getUTCMonth() + 1; d = dt.getUTCDate();
  } else return null;
  if (y < 2000 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null; // 31/02 and the like
  return dt.toISOString().slice(0, 10);
}

/** Dirhams in a cell to whole fils. '' and '-' are nothing (null); anything that is not a plain amount is NaN. */
export function parseMoneyCell(input: string | undefined | null): { fils: number | null; rounded: boolean } {
  let t = String(input ?? '').trim();
  if (t === '' || t === '-' || t === '—') return { fils: null, rounded: false };
  t = t.replace(/aed|dhs?|د\.إ/gi, '').replace(/\/-$/, '').replace(/\s/g, '');
  // A comma is only allowed as a thousands separator (1,250.00). "12,50" is NOT read as 1250: it could mean 12.50 in a European-style
  // sheet, so it is refused instead of silently making a bill a hundred times bigger.
  if (t.includes(',')) {
    if (!/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) return { fils: NaN, rounded: false };
    t = t.replace(/,/g, '');
  }
  if (!/^-?\d+(\.\d+)?$/.test(t)) return { fils: NaN, rounded: false };
  const n = Number(t);
  const fils = Math.round(n * 100);
  return { fils, rounded: Math.abs(n * 100 - fils) > 0.001 };
}

export const digitsOnly = (s: string | undefined | null) => String(s ?? '').replace(/\D/g, '');
export const cleanText = (s: string | undefined | null) => String(s ?? '').replace(/\s+/g, ' ').trim();
/** Plate numbers compare without spaces, dashes or case: "DXB A 12345", "dxb-a-12345". */
export const normPlate = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
export const vatOf = (netFils: number) => Math.floor((netFils * 5 + 50) / 100); // 5%, half up, in whole fils

// ------------------------------------------------------------------------------------------------ rows
type Get = (field: string) => string;

function billRow(kind: SheetKind, get: Get, out: RowResult) {
  const d = out.data;
  d.date = parseDateCell(get('date'));
  if (!d.date) out.messages.push(get('date') ? `The date "${get('date')}" is not a real date (write it as day/month/year, e.g. 4/8/2026)` : 'The date is missing');
  const amt = parseMoneyCell(get('amount'));
  const vat = parseMoneyCell(get('vat'));
  const tot = parseMoneyCell(get('total'));
  if (amt.fils === null || Number.isNaN(amt.fils)) out.messages.push(get('amount') ? `The amount "${get('amount')}" is not a number` : 'The amount is missing');
  else if (amt.fils <= 0) out.messages.push('The amount must be above zero');
  if (Number.isNaN(vat.fils)) out.messages.push(`The VAT "${get('vat')}" is not a number`);
  if (Number.isNaN(tot.fils)) out.messages.push(`The total "${get('total')}" is not a number`);
  d.amount = amt.fils && !Number.isNaN(amt.fils) ? amt.fils : 0;
  d.vat = vat.fils && !Number.isNaN(vat.fils) ? vat.fils : 0;
  d.total = tot.fils !== null && !Number.isNaN(tot.fils) ? tot.fils : null;
  if ([amt, vat, tot].some((x) => x.rounded)) out.messages.push('An amount had more than two decimals and was rounded to fils');
  d.description = cleanText(get('description'));
  d.supplier = cleanText(get('supplier'));
  d.invoiceNo = cleanText(get('invoiceNo'));
  d.remarks = cleanText(get('remarks'));
  d.project = cleanText(get('project'));
  d.accountCode = cleanText(get('accountCode'));
  const okAmounts = d.amount > 0 && !Number.isNaN(vat.fils) && !Number.isNaN(tot.fils);
  if (okAmounts) {
    if (d.total !== null && Math.abs(d.total - (d.amount + d.vat)) > 1) {
      out.messages.push(`Amount ${(d.amount / 100).toFixed(2)} + VAT ${(d.vat / 100).toFixed(2)} does not equal the total ${(d.total / 100).toFixed(2)}`);
    }
    if (d.vat > 0 && Math.abs(d.vat - vatOf(d.amount)) > 1) {
      out.messages.push(`VAT ${(d.vat / 100).toFixed(2)} is not 5% of ${(d.amount / 100).toFixed(2)} (that would be ${(vatOf(d.amount) / 100).toFixed(2)}). Check the amount, or the VAT, in the sheet`);
    }
  }
  if (kind === 'vat_bills') {
    if (d.vat <= 0 && okAmounts) out.messages.push('The VAT is zero: put this bill in the "without VAT" sheet, or enter the VAT');
    const trn = digitsOnly(get('vatNo'));
    d.trn = trn;
    if (!trn) out.messages.push("The supplier's VAT number is missing: input VAT can only be claimed with it");
    else if (trn.length !== 15) out.messages.push(`The VAT number "${get('vatNo')}" has ${trn.length} digits: a UAE tax registration number has 15`);
    if (!d.description) out.messages.push('The description is missing');
    if (!d.invoiceNo) out.messages.push('__warn__The supplier invoice number is empty');
  }
  if (kind === 'non_vat') {
    if (!d.description) out.messages.push('The materials / details are missing');
  }
  if (kind === 'fuel') {
    d.vehicle = cleanText(get('vehicleNo'));
    d.plate = normPlate(d.vehicle);
    if (!d.plate) out.messages.push('The vehicle number is missing');
  }
}

function employeeRow(get: Get, out: RowResult) {
  const d = out.data;
  d.name = cleanText(get('name'));
  if (!d.name) out.messages.push('The employee name is missing');
  d.designation = cleanText(get('designation'));
  d.nationality = cleanText(get('nationality'));
  d.contact = cleanText(get('contact'));
  d.phoneHome = cleanText(get('phoneHome'));
  d.company = cleanText(get('company'));
  const eid = digitsOnly(get('emiratesId'));
  d.emiratesId = eid;
  if (get('emiratesId') && eid.length !== 15) out.messages.push(`The Emirates ID "${get('emiratesId')}" has ${eid.length} digits: it should have 15 (784-YYYY-NNNNNNN-N)`);
  d.passportNo = cleanText(get('passportNo'));
  for (const f of ['labourCardExpiry', 'visaExpiry', 'passportExpiry'] as const) {
    const raw = get(f);
    d[f] = parseDateCell(raw);
    if (raw && !d[f]) out.messages.push(`The ${f === 'labourCardExpiry' ? 'labour card' : f === 'visaExpiry' ? 'EID / visa' : 'passport'} expiry "${raw}" is not a real date`);
  }
}

/** Analyse one sheet's cells. */
export function analyzeSheet(name: string, cells: string[][], forceKind?: SheetKind): SheetAnalysis {
  const rows = cells.map((r) => r.map((c) => String(c ?? '')));
  const hint = kindHint(name, rows);
  // The header is the row (in the first 30) that matches a kind of sheet best. The sheet's own title is only a tie-breaker.
  let best: Candidate | null = null;
  let bestTotal = -1;
  const scan = Math.min(rows.length, 30);
  for (let i = 0; i < scan; i++) {
    for (const kind of forceKind ? [forceKind] : (Object.keys(ID_FIELDS) as SheetKind[])) {
      const c = scoreRow(kind, rows[i], !!forceKind);
      if (!c) continue;
      c.headerIdx = i;
      const total = c.score + (hint === kind ? 0.5 : 0);
      if (total > bestTotal) { best = c; bestTotal = total; } // strictly greater: on a tie the earlier row wins
    }
  }
  if (!best) {
    return { name, kind: null, headerRow: null, columns: {}, unmapped: [], rows: [], hint: rows.length === 0 ? 'The sheet is empty' : 'No row looks like the headings of a bills, fuel or employee sheet (for bills: Date, Amount and VAT; for fuel: Date, Amount and Vehicle no; for employees: Employee name)' };
  }
  const header = rows[best.headerIdx];
  const columns: Record<string, string> = {};
  for (const [f, i] of best.map) columns[f] = cleanText(header[i]);
  const used = new Set(best.map.values());
  const unmapped = header.map((h, i) => ({ h: cleanText(h), i })).filter((x) => x.h && !used.has(x.i)).map((x) => x.h);

  const out: RowResult[] = [];
  for (let i = best.headerIdx + 1; i < rows.length; i++) {
    const cells2 = rows[i];
    if (cells2.every((c) => c.trim() === '')) continue;
    const get: Get = (f) => (best!.map.has(f) ? (cells2[best!.map.get(f)!] ?? '') : '');
    const res: RowResult = { row: i + 1, status: 'ok', messages: [], data: {} };
    if (best.kind === 'employees') {
      employeeRow(get, res);
    } else {
      const textCells = cells2.map((c) => c.trim()).filter(Boolean);
      const noDate = !get('date').trim();
      const looksTotal = noDate && (textCells.some((c) => /^total\b|^grand total|^sub ?total/i.test(c)) || (!get('description').trim() && !get('vehicleNo').trim() && !get('vatNo').trim()));
      if (looksTotal) { res.status = 'skipped'; res.messages.push('Looks like a totals row: not imported'); out.push(res); continue; }
      billRow(best.kind, get, res);
    }
    const warns = res.messages.filter((m) => m.startsWith('__warn__')).map((m) => m.slice(8));
    const errs = res.messages.filter((m) => !m.startsWith('__warn__') && !/rounded to fils/.test(m));
    const infos = res.messages.filter((m) => /rounded to fils/.test(m));
    res.messages = [...errs, ...warns, ...infos];
    res.status = errs.length ? 'error' : warns.length || infos.length ? 'warning' : 'ok';
    out.push(res);
  }
  return { name, kind: best.kind, headerRow: best.headerIdx + 1, columns, unmapped, rows: out, hint: null };
}
