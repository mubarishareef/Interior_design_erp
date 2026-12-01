import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app';
import { loadConfig } from './config';
import { hashPassword } from './security';
import { clearTwoFactor } from './secondfactor';
import { openDatabase } from './server';
import { addMembership, createCompany, createUser } from './setup';
import type { Role } from './perms';

/** A strong random password, shown once. Nothing is ever hardcoded. */
const randomPassword = () => `${randomBytes(15).toString('base64url')}-${randomBytes(2).toString('hex')}`;

function flags(args: string[]) {
  const o: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) if (args[i].startsWith('--')) o[args[i].slice(2)] = args[i + 1]?.startsWith('--') || args[i + 1] === undefined ? 'true' : args[++i];
  return o;
}

const HELP = `
Interior Books — command line

  npm run seed -- setup --company "Alpha Interiors LLC" --admin-email you@firm.ae [--trn 100000000000001] [--admin-name "Your Name"]
        Creates a company with the standard chart of accounts, tax codes and periods, and an administrator
        (a strong random password is generated and shown once).

  npm run seed -- add-company --company "Second Co LLC" --admin-email you@firm.ae [--trn ...]
        Adds another company and gives an existing user administrator access to it.

  npm run seed -- demo
        Creates two demo companies filled with realistic sample data, and demo users for every role.

  npm run seed -- reset-password --email someone@firm.ae
        Sets a new random password for a user and ends their sessions.

  npm run seed -- migrate
        Applies any waiting database upgrades (use the OWNER login). The running server can then be started without the owner password.

  npm run seed -- create-app-login [--name ib_app_login]
        PostgreSQL server only: creates (or re-passwords) the restricted login the running application should use.

  npm run seed -- reset-2fa --email someone@firm.ae
        Turns two-step sign-in off for a user who lost their phone and recovery codes, and ends their sessions.

  npm run seed -- backup
        Copies the data folder (database, uploads, encryption key). Stop the server first.
`;

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const f = flags(rest);
  const config = loadConfig();
  if (!cmd || cmd === 'help') return console.log(HELP);

  if (cmd === 'backup') {
    const dest = join(config.dataDir, '..', 'backups', new Date().toISOString().replace(/[:.]/g, '-'));
    mkdirSync(dest, { recursive: true });
    cpSync(config.dataDir, dest, { recursive: true });
    return console.log(`Backed up ${config.dataDir}\n        to ${dest}\n(Keep field.key safe: without it encrypted fields cannot be read.)`);
  }

  const { db, applied } = await openDatabase(config, { owner: true }); // the command line tool uses the OWNER login when two logins are set up
  try {
    if (cmd === 'setup' || cmd === 'add-company') {
      if (!f.company || !f['admin-email']) return console.log(HELP);
      const existing = (await db.tx((q) => q('select id from users where email = $1', [f['admin-email'].toLowerCase()])))[0];
      const companyId = await createCompany(db, { name: f.company, trn: f.trn });
      let password: string | null = null;
      let userId: string;
      if (existing) userId = existing.id;
      else {
        password = randomPassword();
        userId = await createUser(db, { email: f['admin-email'], password, displayName: f['admin-name'] });
      }
      await addMembership(db, userId, companyId, 'admin', true);
      console.log(`\nCompany created: ${f.company}\nAdministrator:   ${f['admin-email']}`);
      console.log(password ? `Password:        ${password}\n\n(Shown once — change it after signing in.)` : '(existing user — their password is unchanged)');
    } else if (cmd === 'reset-password') {
      if (!f.email) return console.log(HELP);
      const password = randomPassword();
      const hash = await hashPassword(password);
      const n = await db.tx(async (q) => {
        const u = (await q('update users set password_hash = $1, failed_logins = 0, locked_until = null where email = $2 returning id', [hash, f.email.toLowerCase()]))[0];
        if (u) await q('update sessions set revoked = true where user_id = $1', [u.id]);
        return u ? 1 : 0;
      });
      console.log(n ? `New password for ${f.email}: ${password}\n(Shown once.)` : `No user with email ${f.email}`);
    } else if (cmd === 'migrate') {
      // opening the database as the owner already applied any waiting upgrades; this command exists so deployment can run it as its own step
      console.log(applied.length ? `Database updated: ${applied.join(', ')}` : 'Database is up to date.');
    } else if (cmd === 'create-app-login') {
      if (db.kind !== 'pg') return console.log('This is for a PostgreSQL server. Set DATABASE_OWNER_URL (or DATABASE_URL) to the OWNER login first. The local database has no separate logins.');
      const name = (f.name ?? 'ib_app_login').toLowerCase();
      if (!/^[a-z_][a-z0-9_]{2,40}$/.test(name)) return console.log('--name must be 3 to 41 characters: lower-case letters, digits and underscore.');
      // A password can be supplied (APP_DB_PASSWORD, for automated set-up where the server is given the same one); otherwise one is made.
      const given = process.env.APP_DB_PASSWORD;
      if (given && !/^[A-Za-z0-9_-]{20,100}$/.test(given)) return console.log('APP_DB_PASSWORD must be 20 to 100 characters, letters, digits, - and _ only (it goes into a URL).');
      const password = given ?? randomBytes(24).toString('base64url'); // only letters, digits, - and _: safe inside the SQL literal and a URL
      const existed = await db.tx(async (q, exec) => {
        const had = !!(await q('select 1 from pg_roles where rolname = $1', [name]))[0];
        await exec(`${had ? 'alter' : 'create'} role "${name}" login password '${password}' nosuperuser nocreatedb nocreaterole nobypassrls inherit connection limit 30`);
        await exec(`grant ib_auth, app_user to "${name}"`); // ib_auth exists once migration 0007 has been applied (it was, when this command opened the database)
        return had;
      });
      console.log(`\nApplication login "${name}" ${existed ? 'password changed' : 'created'}. It can use the books but cannot change the tables, switch off triggers, or truncate.\n`);
      if (given) return console.log('(The password is the APP_DB_PASSWORD you supplied.)');
      console.log(`Set these on the server (the password is shown ONCE; keep it in your secrets store):\n  DATABASE_URL=postgres://${name}:${password}@<host>:5432/<database>   <- the running application\n  DATABASE_OWNER_URL=<the owner login's URL>                         <- migrations only (never given to anything else)\n  REQUIRE_RESTRICTED_DB=true                                           <- the server refuses to start with a powerful login\n`);
    } else if (cmd === 'reset-2fa') {
      if (!f.email) return console.log(HELP);
      const n = await db.tx(async (q) => {
        const u = (await q('select id from users where email = $1', [f.email.toLowerCase()]))[0];
        if (!u) return 0;
        await clearTwoFactor(q, u.id);
        await q('update sessions set revoked = true where user_id = $1', [u.id]);
        await q('insert into security_events (user_id, email, event, ip, detail) values ($1,$2,$3,$4,$5)', [u.id, f.email.toLowerCase(), 'two_factor_reset', 'cli', 'command line tool']);
        return 1;
      });
      console.log(n ? `Two-step sign-in is now off for ${f.email}. They sign in with their password and can set it up again.` : `No user with email ${f.email}`);
    } else if (cmd === 'demo') {
      await demo(db, config);
    } else console.log(HELP);
  } finally {
    await db.close();
  }
}

// ---------------------------------------------------------------------------------------------- demo data
const aed = (n: number) => Math.round(n * 100);
const ago = (days: number) => new Date(Date.now() - days * 86400_000).toISOString().slice(0, 10);
const ahead = (days: number) => new Date(Date.now() + days * 86400_000).toISOString().slice(0, 10);

async function demo(db: Awaited<ReturnType<typeof openDatabase>>['db'], config: ReturnType<typeof loadConfig>) {
  if ((await db.tx((q) => q('select count(*)::int n from companies')))[0].n > 0) {
    console.log('This database already has companies — demo data is only loaded into an empty one.');
    return;
  }
  const A = await createCompany(db, { name: 'Aurum Interiors LLC', trn: '100234567800003', address: 'Business Bay, Dubai, UAE', phone: '+971 4 555 0100', email: 'accounts@aurum-interiors.example', bankDetails: 'Emirates NBD · IBAN AE00 0000 0000 0000 0000 000', invoiceFooter: 'Payment due within the stated terms. Thank you for your business.' });
  const B = await createCompany(db, { name: 'Aurum Contracting LLC', trn: '100234567800011', address: 'Al Quoz Industrial 3, Dubai, UAE', phone: '+971 4 555 0200' });

  const logins: { who: string; email: string; password: string; role: string }[] = [];
  const mk = async (who: string, email: string, role: Role, companies: string[], payroll = false) => {
    const password = randomPassword();
    const id = await createUser(db, { email, password, displayName: who });
    for (const c of companies) await addMembership(db, id, c, role, payroll);
    logins.push({ who, email, password, role: role + (companies.length > 1 ? ' (both companies)' : '') });
  };
  await mk('Owner', 'owner@demo.test', 'admin', [A, B], true);
  await mk('Accountant', 'accountant@demo.test', 'accountant', [A, B]);
  await mk('HR Manager', 'hr@demo.test', 'hr', [A]);
  await mk('Sales Clerk', 'clerk@demo.test', 'clerk', [A]);
  await mk('Auditor (read-only)', 'viewer@demo.test', 'viewer', [A, B]);

  const app = await buildApp({ db, config, loginPerMinute: 10_000 });
  await app.ready();
  const owner = logins[0];
  const session = async (company: string) => {
    const r = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'x-ib-csrf': '1' }, payload: { email: owner.email, password: owner.password } });
    const cookie = String(r.headers['set-cookie']).split(';')[0];
    await app.inject({ method: 'POST', url: '/api/auth/company', headers: { cookie, 'x-ib-csrf': '1' }, payload: { companyId: company } });
    return async (method: string, url: string, body?: unknown) => {
      const res = await app.inject({ method: method as any, url, headers: { cookie, 'x-ib-csrf': '1' }, payload: body as any });
      const json = res.body ? JSON.parse(res.body) : null;
      if (res.statusCode >= 400) throw new Error(`${method} ${url} → ${res.statusCode} ${res.body}`);
      return json;
    };
  };

  async function lookups(api: Awaited<ReturnType<typeof session>>) {
    const acc: Record<string, string> = {}, tax: Record<string, string> = {};
    for (const a of await api('GET', '/api/accounts')) acc[a.code] = a.id;
    for (const t of await api('GET', '/api/tax-codes')) tax[t.code] = t.id;
    return { acc, tax };
  }
  const line = (description: string, price: number, account: string, taxCode: string, extra: object = {}) => ({ description, quantity: 1, unitPrice: aed(price), accountId: account, taxCodeId: taxCode, ...extra });

  // ================= Company A: Aurum Interiors =================
  {
    const api = await session(A);
    const { acc, tax } = await lookups(api);
    const party = (kind: string, name: string, trn?: string) => api('POST', '/api/parties', { kind, name, trn }).then((p) => p.id as string);
    const c = {
      palm: await party('customer', 'Palm Jumeirah Villa — Mr. Al Mansoori', '100311122200003'),
      marina: await party('customer', 'Marina Heights Developers LLC', '100455566600003'),
      hamdan: await party('customer', 'Hamdan Private Residence'),
      hotel: await party('customer', 'Creek Boutique Hotel LLC', '100777788800003'),
    };
    const s = {
      timber: await party('supplier', 'Gulf Timber Trading LLC', '100999888700003'),
      marble: await party('supplier', 'Dubai Marble & Granite', '100888777600003'),
      clean: await party('supplier', 'Al Noor Cleaning Services'),
      enoc: await party('supplier', 'ENOC Retail', '100222333300003'),
      salik: await party('supplier', 'Salik Company PJSC', '100333444400003'),
      milan: await party('supplier', 'Studio Moretti Milano'),
      sub: await party('supplier', 'Precision Joinery Contractors', '100444455500003'),
    };
    const p = {
      palm: (await api('POST', '/api/projects', { name: 'Palm Villa Full Fit-out', clientId: c.palm, contractValue: aed(450_000) })).id as string,
      marina: (await api('POST', '/api/projects', { name: 'Marina Heights Lobby & Reception', clientId: c.marina, contractValue: aed(820_000) })).id as string,
      majlis: (await api('POST', '/api/projects', { name: 'Hamdan Majlis Renovation', clientId: c.hamdan, contractValue: aed(95_000) })).id as string,
      hotel: (await api('POST', '/api/projects', { name: 'Creek Hotel Suites Refresh', clientId: c.hotel, contractValue: aed(310_000) })).id as string,
    };

    await api('POST', '/api/journals', { date: ago(75), narration: 'Capital introduced by shareholders', lines: [{ accountId: acc['1010'], debit: aed(600_000), credit: 0 }, { accountId: acc['3010'], debit: 0, credit: aed(600_000) }] });

    // staff and vehicles
    const emp = async (name: string, designation: string, basic: number, housing: number, transport: number, join: string, project?: string, visaDays = 400) =>
      (await api('POST', '/api/employees', { name, designation, basic: aed(basic), housing: aed(housing), transport: aed(transport), otherAllowance: 0, joinDate: join, projectId: project, visaExpiry: ahead(visaDays), eidExpiry: ahead(visaDays + 20), labourCardExpiry: ahead(visaDays - 10), passportExpiry: ahead(1200), iban: `AE0703312345678901234${Math.floor(Math.random() * 90 + 10)}` })).id as string;
    const e = {
      design: await emp('Layla Haddad', 'Senior Interior Designer', 11_000, 4_000, 1_000, '2019-04-01'),
      pm: await emp('Imran Qureshi', 'Project Manager', 12_500, 4_500, 1_000, '2020-09-15', p.marina, 22),
      site: await emp('Sunil Perera', 'Site Supervisor', 5_500, 1_800, 500, '2021-02-01', p.palm, 45),
      joiner: await emp('Ravi Kumar', 'Carpenter', 2_800, 900, 300, '2023-06-01', p.palm, 300),
      joiner2: await emp('Faisal Ahmed', 'Draftsman', 4_200, 1_300, 400, '2022-11-01'),
    };
    const v1 = (await api('POST', '/api/vehicles', { plate: 'DXB B 48213', emirate: 'Dubai', make: 'Toyota', model: 'Hiace', year: 2022, mulkiyaExpiry: ahead(18), insuranceCompany: 'Orient Insurance', insurancePolicy: 'MV-2231', insuranceExpiry: ahead(95), purchaseDate: '2022-05-01', purchaseCost: aed(98_000), salvageValue: aed(18_000), lifeMonths: 60, driverId: e.site, projectId: p.palm })).id as string;
    const v2 = (await api('POST', '/api/vehicles', { plate: 'DXB K 77102', emirate: 'Dubai', make: 'Nissan', model: 'Urvan', year: 2021, mulkiyaExpiry: ahead(210), insuranceExpiry: ahead(6), purchaseDate: '2021-09-01', purchaseCost: aed(85_000), salvageValue: aed(12_000), driverId: e.joiner })).id as string;
    await api('POST', '/api/vehicles', { plate: 'AUH A 5521', emirate: 'Abu Dhabi', make: 'Mitsubishi', model: 'L200', year: 2020, mulkiyaExpiry: ahead(300), insuranceExpiry: ahead(280), status: 'maintenance' });

    // sales
    await api('POST', '/api/sales-docs', { kind: 'PROFORMA', customerId: c.marina, projectId: p.marina, docDate: ago(6), notes: 'Phase 2 — joinery & feature wall', terms: '50% advance, balance on completion', lines: [line('Feature wall — walnut veneer & LED cove', 185_000, acc['4010'], tax.SR), line('Reception desk — Corian', 62_000, acc['4010'], tax.SR)] });
    const palm1 = await api('POST', '/api/sales-docs', { kind: 'TAX_INVOICE', customerId: c.palm, projectId: p.palm, docDate: ago(58), postNow: true, reference: 'Milestone 1', lines: [line('Milestone 1 — demolition, MEP first fix', 135_000, acc['4010'], tax.SR)] });
    const palm2 = await api('POST', '/api/sales-docs', { kind: 'TAX_INVOICE', customerId: c.palm, projectId: p.palm, docDate: ago(20), postNow: true, reference: 'Milestone 2', lines: [line('Milestone 2 — joinery & wardrobes', 112_500, acc['4010'], tax.SR), line('Variation VO-03 — extra lighting', 8_400, acc['4030'], tax.SR)] });
    const marina1 = await api('POST', '/api/sales-docs', { kind: 'TAX_INVOICE', customerId: c.marina, projectId: p.marina, docDate: ago(44), postNow: true, reference: 'Advance 30%', lines: [line('Advance payment — 30% of contract', 246_000, acc['4010'], tax.SR)] });
    await api('POST', '/api/sales-docs', { kind: 'TAX_INVOICE', customerId: c.marina, projectId: p.marina, docDate: ago(9), postNow: true, reference: 'Progress 1', lines: [line('Progress claim 1 — stone flooring', 164_000, acc['4010'], tax.SR), line('DEWA connection fee paid on your behalf', 1_850, acc['4010'], tax.DISB)] });
    const majlis = await api('POST', '/api/sales-docs', { kind: 'TAX_INVOICE', customerId: c.hamdan, projectId: p.majlis, docDate: ago(30), postNow: true, lines: [line('Majlis renovation — final account', 95_000, acc['4010'], tax.SR)] });
    await api('POST', '/api/sales-docs', { kind: 'TAX_INVOICE', customerId: c.hotel, projectId: p.hotel, docDate: ago(3), postNow: true, lines: [line('Suites 201-204 — furniture package (export to Oman branch)', 72_000, acc['4010'], tax.ZR), line('Design fee', 18_000, acc['4020'], tax.SR)] });
    await api('POST', '/api/sales-docs', { kind: 'CREDIT_NOTE', notes: 'Scope reduced', customerId: c.palm, originalDocId: palm2.id, docDate: ago(12), postNow: true, lines: [line('Credit — variation VO-03 revised down', 1_400, acc['4030'], tax.SR)] });
    await api('POST', '/api/settlements', { kind: 'receipt', partyId: c.palm, bankAccountId: acc['1010'], amount: aed(141_750), date: ago(50), method: 'bank_transfer', reference: 'TRF 88213', allocations: [{ docId: palm1.id, amount: aed(141_750) }] });
    await api('POST', '/api/settlements', { kind: 'receipt', partyId: c.marina, bankAccountId: acc['1010'], amount: aed(258_300), date: ago(38), method: 'cheque', reference: 'CHQ 004512', allocations: [{ docId: marina1.id, amount: aed(258_300) }] });
    await api('POST', '/api/settlements', { kind: 'receipt', partyId: c.hamdan, bankAccountId: acc['1010'], amount: aed(60_000), date: ago(22), method: 'cash', allocations: [{ docId: majlis.id, amount: aed(60_000) }] });

    // purchases and expenses
    const bill = (supplier: string, no: string, date: number, project: string | undefined, lines: unknown[], trn = true) => api('POST', '/api/purchase-docs', { kind: 'BILL', supplierId: supplier, supplierInvoiceNo: no, docDate: ago(date), projectId: project, postNow: true, lines });
    const b1 = await bill(s.timber, 'GT-20418', 52, p.palm, [line('Walnut & oak veneer boards', 38_200, acc['5010'], tax.SR)]);
    await bill(s.marble, 'DMG-1190', 40, p.marina, [line('Calacatta marble slabs', 96_500, acc['5010'], tax.SR)]);
    await bill(s.sub, 'PJC-077', 25, p.palm, [line('Joinery installation labour', 41_000, acc['5020'], tax.SR)]);
    await bill(s.clean, 'ANC-31', 15, undefined, [line('Monthly office & site cleaning', 2_400, acc['6050'], tax['NV-UNREG'])]);
    await bill(s.milan, 'SM-2025-14', 28, p.marina, [line('Concept design services (overseas, reverse charge)', 14_000, acc['6070'], tax.RC)]);
    await api('POST', '/api/settlements', { kind: 'payment', partyId: s.timber, bankAccountId: acc['1010'], amount: aed(20_000), date: ago(30), reference: 'TRF 90112', allocations: [{ docId: b1.id, amount: aed(20_000) }] });
    const exp = (payee: string, date: number, lines: unknown[], project?: string) => api('POST', '/api/purchase-docs', { kind: 'EXPENSE', payee, docDate: ago(date), paidFromAccountId: acc['1010'], projectId: project, postNow: true, lines });
    await exp('DEWA', 18, [line('Office electricity & water', 3_250, acc['6040'], tax.OOS)]);
    await exp('Etisalat', 16, [line('Internet & phones', 1_100, acc['6110'], tax.OOS)]);
    await exp('Dubai Municipality', 33, [line('Trade-licence renewal', 8_800, acc['6900'], tax.OOS)]);

    // vehicle costs
    const cost = (v: string, category: string, amount: number, date: number, taxCode?: string, supplierId?: string) =>
      api('POST', `/api/vehicles/${v}/costs`, { date: ago(date), category, amount: aed(amount), taxCodeId: taxCode, paidFromAccountId: acc['1010'], supplierId, postNow: true });
    await cost(v1, 'fuel', 380, 10, tax.SR, s.enoc);
    await cost(v1, 'fuel', 415, 2, tax.SR, s.enoc);
    await cost(v1, 'salik', 96, 5, tax.SR, s.salik);
    await cost(v1, 'fines', 500, 13);
    await cost(v2, 'fuel', 310, 7, tax.SR, s.enoc);
    await cost(v2, 'maintenance', 1_450, 20, tax['NV-UNREG']);

    // petty cash: an office box with a AED 3,000 float, a few small spends and a count that is AED 5 short
    const pcf = await api('POST', '/api/petty-cash/funds', { accountId: acc['1030'], name: 'Office petty cash', custodian: 'Sara (Office Coordinator)', floatAmount: aed(3_000), perSpendLimit: aed(500), requireReceipt: false });
    await api('POST', `/api/petty-cash/funds/${pcf.id}/topup`, { fromAccountId: acc['1010'], date: ago(21), reference: 'Cheque 000231' });
    const petty = (payee: string, date: number, desc: string, amount: number, account: string, taxCode: string) =>
      api('POST', '/api/purchase-docs', { kind: 'EXPENSE', payee, docDate: ago(date), paidFromAccountId: acc['1030'], postNow: true, lines: [line(desc, amount, acc[account], taxCode)] });
    await petty('Spinneys', 12, 'Pantry and kitchen supplies', 185, '6100', tax['NV-UNREG']);
    await petty('Office Stationery LLC', 9, 'Printer paper and folders', 120, '6100', tax['NV-UNREG']);
    await petty('RTA taxi', 6, 'Taxi to client meeting', 45, '5060', tax['NV-UNREG']);
    await petty('Site hardware shop', 3, 'Screws, tape and gloves for site', 300, '5040', tax['NV-UNREG']);
    // two more people hold cash: the owner gives AED 300 to the admin's box, the admin hands it on, and each person spends from their own box
    const bilAcc = (await api('POST', '/api/accounts', { code: '1031', name: 'Petty Cash - Bilal (site)', type: 'Asset', isBank: true })).id as string;
    const chaAcc = (await api('POST', '/api/accounts', { code: '1032', name: 'Petty Cash - Chandra (driver)', type: 'Asset', isBank: true })).id as string;
    const bilBox = await api('POST', '/api/petty-cash/funds', { accountId: bilAcc, name: 'Petty cash - Bilal', custodian: 'Bilal (Site supervisor)', floatAmount: aed(500), perSpendLimit: aed(200), requireReceipt: false });
    const chaBox = await api('POST', '/api/petty-cash/funds', { accountId: chaAcc, name: 'Petty cash - Chandra', custodian: 'Chandra (Driver)', floatAmount: aed(300), perSpendLimit: aed(150), requireReceipt: false });
    await api('POST', `/api/petty-cash/funds/${pcf.id}/topup`, { ownerAccountId: acc['2400'], amount: aed(300), date: ago(8), reference: 'Cash from the owner' });
    await api('POST', `/api/petty-cash/funds/${pcf.id}/handover`, { toFundId: bilBox.id, amount: aed(200), date: ago(7), note: 'Site purchases this week' });
    await api('POST', `/api/petty-cash/funds/${pcf.id}/handover`, { toFundId: chaBox.id, amount: aed(100), date: ago(7), note: 'Fuel and parking' });
    await api('POST', '/api/purchase-docs', { kind: 'EXPENSE', payee: 'Site hardware shop', docDate: ago(5), paidFromAccountId: bilAcc, postNow: true, lines: [line('Drill bits and tape', 120, acc['5040'], tax['NV-UNREG'])] });
    await api('POST', '/api/purchase-docs', { kind: 'EXPENSE', payee: 'Car park', docDate: ago(4), paidFromAccountId: chaAcc, postNow: true, lines: [line('Parking at client site', 45, acc['5060'], tax['NV-UNREG'])] });
    await api('POST', `/api/petty-cash/funds/${pcf.id}/counts`, { countDate: ago(1), counted: aed(2_345), notes: 'AED 5 short: change not returned from the taxi' });
    await api('POST', '/api/journals', { date: ago(20), narration: 'Loan to Aurum Contracting LLC', reference: 'Intercompany', lines: [{ accountId: acc['1175'], debit: aed(25_000), credit: 0 }, { accountId: acc['1010'], debit: 0, credit: aed(25_000) }] });

    // payroll and depreciation for last month
    const last = new Date(); last.setUTCDate(1); last.setUTCMonth(last.getUTCMonth() - 1);
    const period = last.toISOString().slice(0, 7);
    await api('POST', '/api/payroll/runs', { period, deductions: [{ employeeId: e.joiner, amount: aed(500) }] });
    await api('POST', '/api/vehicles/depreciation', { period });
    console.log('  ✔ Aurum Interiors LLC loaded');
  }

  // ================= Company B: Aurum Contracting =================
  {
    const api = await session(B);
    const { acc, tax } = await lookups(api);
    const cust = (await api('POST', '/api/parties', { kind: 'customer', name: 'Dubai Hills Estate Developments', trn: '100566677700003' })).id as string;
    const supp = (await api('POST', '/api/parties', { kind: 'supplier', name: 'Jebel Ali Steel Supplies', trn: '100677788800003' })).id as string;
    const proj = (await api('POST', '/api/projects', { code: '203', name: 'Dubai Hills Clubhouse — MEP', clientId: cust, contractValue: aed(1_250_000) })).id as string;
    // this company prints the simple one-line invoice and numbers it job / running number / month / year, like an Excel-era invoice book
    const co = await api('GET', '/api/company');
    await api('PUT', '/api/company', { name: co.name, legalName: co.legalName, trn: co.trn, address: co.address, phone: co.phone, email: co.email, bankDetails: co.bankDetails, invoiceFooter: co.invoiceFooter, dualControl: co.dualControl, invoiceStyle: 'simple', paymentMode: `Cheque to ${co.legalName ?? co.name}` });
    await api('PUT', '/api/company/numbering/TAX_INVOICE', { pattern: 'AC/{project}/{seq}/{mm}/{yy}', seqPad: 0, resetYearly: false, nextNumber: 101 });
    await api('POST', '/api/journals', { date: ago(70), narration: 'Capital introduced', lines: [{ accountId: acc['1010'], debit: aed(400_000), credit: 0 }, { accountId: acc['3010'], debit: 0, credit: aed(400_000) }] });
    const inv = await api('POST', '/api/sales-docs', { kind: 'TAX_INVOICE', customerId: cust, projectId: proj, docDate: ago(35), postNow: true, lines: [line('MEP works — certificate 1', 420_000, acc['4010'], tax.SR)] });
    await api('POST', '/api/settlements', { kind: 'receipt', partyId: cust, bankAccountId: acc['1010'], amount: aed(200_000), date: ago(14), allocations: [{ docId: inv.id, amount: aed(200_000) }] });
    await api('POST', '/api/purchase-docs', { kind: 'BILL', supplierId: supp, supplierInvoiceNo: 'JAS-5521', docDate: ago(30), projectId: proj, postNow: true, lines: [line('Conduits, trays and fittings', 118_000, acc['5010'], tax.SR)] });
    // the matching side of the AED 25,000 Aurum Interiors lent to this company (so the combined balance sheet can remove it)
    await api('POST', '/api/journals', { date: ago(20), narration: 'Loan received from Aurum Interiors LLC', reference: 'Intercompany', lines: [{ accountId: acc['1010'], debit: aed(25_000), credit: 0 }, { accountId: acc['2300'], debit: 0, credit: aed(25_000) }] });
    // petty cash: a smaller site box with a AED 1,500 float
    const pcf = await api('POST', '/api/petty-cash/funds', { accountId: acc['1030'], name: 'Site petty cash', custodian: 'Site supervisor', floatAmount: aed(1_500), perSpendLimit: aed(400), requireReceipt: false });
    await api('POST', `/api/petty-cash/funds/${pcf.id}/topup`, { fromAccountId: acc['1010'], date: ago(10) });
    await api('POST', '/api/purchase-docs', { kind: 'EXPENSE', payee: 'Site hardware shop', docDate: ago(4), paidFromAccountId: acc['1030'], postNow: true, lines: [line('Fixings and consumables', 260, acc['5040'], tax['NV-UNREG'])] });
    console.log('  ✔ Aurum Contracting LLC loaded');
  }

  await app.close();
  console.log('\n  Demo data ready. Sign in at the address shown when you run: npm start\n');
  console.log('  Email                    Password (shown once)                   Role');
  console.log('  ' + '-'.repeat(86));
  for (const l of logins) console.log(`  ${l.email.padEnd(24)} ${l.password.padEnd(39)} ${l.role}`);
  console.log('\n  These passwords are random and are not stored anywhere readable. Change them in Settings.\n');
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
