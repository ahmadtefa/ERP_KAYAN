#!/usr/bin/env node
/**
 * Tenant isolation through the real HTTP API with two companies: company B signs in and tries to read,
 * change, post, delete and reference company A's records by id, and to find them in lists. Synthetic data only. Run only
 * against the disposable PostgreSQL service provisioned by CI (or an equally
 * disposable local database): this creates invoices, stock movements and
 * journal entries and intentionally leaves them in that database.
 *
 *   ADMIN_USERNAME=... ADMIN_PASSWORD=... DATABASE_URL=... \
 *     node backend/scripts/scenario-tenant-isolation.mjs [apiBaseUrl]
 */
import pg from 'pg';
import { runDay, shiftDay } from '../../scripts/lib/scenario-day.mjs';

const API = process.argv[2] ?? process.env.APP_URL ?? 'http://127.0.0.1:3000/api/v1';
const USERNAME = process.env.ADMIN_USERNAME ?? 'admin';
const PASSWORD = process.env.ADMIN_PASSWORD ?? 'Admin@12345';
const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) throw new Error('DATABASE_URL is required; this scenario must use disposable PostgreSQL.');

const pool = new pg.Pool({ connectionString: DATABASE_URL });
const results = [];
let token = '';
const stamp = String(Date.now()).slice(-7);
const today = runDay();
const near = (value, expected, tolerance = 0.0001) =>
  Math.abs(Number(value ?? 0) - Number(expected)) <= tolerance;

function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function api(path, options = {}) {
  const headers = { ...(options.headers ?? {}) };
  if (token && !options.noAuth) headers.Authorization = `Bearer ${token}`;
  if (options.json !== undefined) headers['Content-Type'] = 'application/json';
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch(`${API}${path}`, {
      method: options.method ?? 'GET',
      headers,
      body: options.json === undefined ? undefined : JSON.stringify(options.json),
    });
    const type = response.headers.get('content-type') ?? '';
    const data = type.includes('application/json')
      ? await response.json().catch(() => null)
      : await response.text();
    if (response.status !== 429 || attempt >= 6) return { status: response.status, data };
    const seconds = Number(/(\d+)\s*second/.exec(String(data?.detail ?? ''))?.[1] ?? 5);
    await sleep(Math.min(seconds + 1, 90) * 1000);
  }
}

async function must(label, path, options = {}) {
  const response = await api(path, options);
  if (response.status >= 200 && response.status < 300) return response.data;
  check(label, false, `${response.status} ${JSON.stringify(response.data)?.slice(0, 240)}`);
  return null;
}

async function sql(query, values = []) {
  const result = await pool.query(query, values);
  return result.rows;
}



const refused = (status) => status >= 400 && status < 500;

async function login(username, password, companyCode) {
  const response = await api('/auth/login', { method: 'POST', noAuth: true, json: { username, password, ...(companyCode ? { companyCode } : {}) } });
  return response.status === 201 || response.status === 200 ? response.data?.accessToken : null;
}

async function main() {
  const tokenA = await login(USERNAME, PASSWORD);
  if (!tokenA) { check('company A administrator can sign in', false); return; }
  token = tokenA;
  const whoA = (await api('/auth/me')).data;
  const userA = whoA?.user ?? whoA ?? {};
  const companyA = userA.companyId;

  // The multi-company switch belongs to the vendor path and no API writes it; this disposable database
  // turns it on so a second company can exist at all.
  await sql(`INSERT INTO installation_flags (key, enabled) VALUES ('multi_company', true)
             ON CONFLICT (key) DO UPDATE SET enabled = true, "updatedAt" = now()`);
  const codeB = `ISO${stamp}`;
  const adminB = `isoadmin${stamp}`;
  const passB = 'CI-only-Isolation-Password-12345';
  const created = await api('/companies', {
    method: 'POST',
    json: { companyCode: codeB, companyNameAr: `شركة ب ${stamp}`, companyNameEn: `Company B ${stamp}`, adminUsername: adminB, adminPassword: passB },
  });
  if (!(created.status >= 200 && created.status < 300)) {
    check('company B can be created for the isolation test', false, `${created.status} ${JSON.stringify(created.data)?.slice(0, 300)}`);
    return;
  }
  const tokenB = await login(adminB, passB, codeB);
  if (!tokenB) { check('company B administrator can sign in with the company code', false); return; }
  const asA = async (path, options = {}) => { token = tokenA; return api(path, options); };
  const asB = async (path, options = {}) => { token = tokenB; return api(path, options); };
  const mustA = async (label, path, options = {}) => {
    const r = await asA(path, options);
    if (r.status >= 200 && r.status < 300) return r.data;
    check(label, false, `${r.status} ${JSON.stringify(r.data)?.slice(0, 240)}`);
    return null;
  };

  // ---- Company A's records --------------------------------------------------------------------
  const customer = await mustA('A: create customer', '/parties/customers', { method: 'POST', json: { code: `ISO-C-${stamp}`, nameEn: `A customer ${stamp}`, nameAr: `عميل أ ${stamp}` } });
  const supplier = await mustA('A: create supplier', '/parties/suppliers', { method: 'POST', json: { code: `ISO-S-${stamp}`, nameEn: `A supplier ${stamp}`, nameAr: `مورد أ ${stamp}` } });
  const item = await mustA('A: create item', '/inventory/items', { method: 'POST', json: { code: `ISO-I-${stamp}`, nameEn: `A item ${stamp}`, nameAr: `صنف أ ${stamp}`, unit: 'piece', purchasePrice: '10', salePrice: '20', isStockTracked: true } });
  const chart = (await asA('/accounting/chart-of-accounts')).data?.items ?? [];
  const parent = chart.find((row) => row.code === '1102');
  const ledger = await mustA('A: create ledger account', '/accounting/chart-of-accounts', { method: 'POST', json: { code: `1102.IS${stamp}`, nameEn: `A bank ${stamp}`, nameAr: `بنك أ ${stamp}`, type: 'ASSET', parentId: parent?.id, isPostable: true } });
  const cashBox = ledger ? await mustA('A: create cash account', '/cash/accounts', { method: 'POST', json: { code: `ISO-CA-${stamp}`, nameEn: `A box ${stamp}`, nameAr: `خزينة أ ${stamp}`, kind: 'BANK', accountId: ledger.id, currency: 'EGP' } }) : null;
  if (!customer || !supplier || !item || !ledger || !cashBox) return;
  // A draft sale needs stock, so A first receives some: a posted purchase of five units.
  const stockBill = await mustA('A: purchase invoice that brings stock in', '/purchases/invoices', { method: 'POST', json: { invoiceDate: today, supplierId: supplier.id, lines: [{ itemId: item.id, quantity: '5', unitPrice: '10', taxRate: '14' }] } });
  if (stockBill) await mustA('A: post the stock purchase', `/purchases/invoices/${stockBill.id}/post`, { method: 'POST', json: {} });
  const invoice = await mustA('A: draft sales invoice', '/sales/invoices', { method: 'POST', json: { invoiceDate: today, customerId: customer.id, lines: [{ itemId: item.id, quantity: '1', unitPrice: '20', taxRate: '14' }] } });
  const bill = await mustA('A: draft purchase invoice', '/purchases/invoices', { method: 'POST', json: { invoiceDate: today, supplierId: supplier.id, lines: [{ itemId: item.id, quantity: '1', unitPrice: '10', taxRate: '14' }] } });
  const capital = chart.find((row) => row.code === '3101') ?? chart.find((row) => row.code === '3102');
  const entry = capital ? await mustA('A: draft journal entry', '/accounting/journal-entries', { method: 'POST', json: { entryDate: today, description: `A entry ${stamp}`, lines: [{ accountId: ledger.id, debit: '5', credit: '0' }, { accountId: capital.id, debit: '0', credit: '5' }] } }) : null;
  const voucher = await mustA('A: draft receipt voucher', '/cash/vouchers', { method: 'POST', json: { kind: 'RECEIPT', voucherDate: today, cashAccountId: cashBox.id, customerId: customer.id, amount: '1', description: `A voucher ${stamp}` } });

  const A = [
    ['customer', `/parties/customers/${customer.id}`, { nameEn: 'HACKED' }],
    ['supplier', `/parties/suppliers/${supplier.id}`, { nameEn: 'HACKED' }],
    ['item', `/inventory/items/${item.id}`, { nameEn: 'HACKED' }],
    ['ledger account', `/accounting/chart-of-accounts/${ledger.id}`, { nameEn: 'HACKED' }],
    ['cash account', `/cash/accounts/${cashBox.id}`, { nameEn: 'HACKED' }],
    ['sales invoice', `/sales/invoices/${invoice?.id}`, null],
    ['purchase invoice', `/purchases/invoices/${bill?.id}`, null],
    ['journal entry', `/accounting/journal-entries/${entry?.id}`, null],
    ['cash voucher', `/cash/vouchers/${voucher?.id}`, null],
  ];

  // ---- Company B tries A's ids ---------------------------------------------------------------
  const notClean = [];
  for (const [label, path, patch] of A) {
    if (path.endsWith('/undefined')) continue;
    const own = await asA(path);
    check(`control: A can read its own ${label}`, own.status === 200, `status ${own.status}`);
    const read = await asB(path);
    check(`B cannot read A's ${label} by id`, refused(read.status), `status ${read.status}`);
    if (patch) {
      const write = await asB(path, { method: 'PATCH', json: patch });
      check(`B cannot change A's ${label}`, refused(write.status), `status ${write.status}`);
    }
  }
  for (const [label, path] of [
    ['sales invoice', `/sales/invoices/${invoice?.id}`], ['purchase invoice', `/purchases/invoices/${bill?.id}`],
    ['journal entry', `/accounting/journal-entries/${entry?.id}`], ['cash voucher', `/cash/vouchers/${voucher?.id}`],
  ]) {
    if (path.endsWith('/undefined')) continue;
    if (label === 'journal entry') {
      const postJe = await asB(`${path}/post`, { method: 'POST' });
      check("B cannot post A's journal entry", refused(postJe.status), `status ${postJe.status}`);
      continue;
    }
    const post = await asB(`${path}/post`, { method: 'POST' });
    check(`B cannot post A's ${label}`, refused(post.status), `status ${post.status}`);
    const del = await asB(path, { method: 'DELETE' });
    check(`B cannot delete A's ${label}`, refused(del.status), `status ${del.status}`);
  }
  const deactivate = await asB(`/parties/customers/${customer.id}/deactivate`, { method: 'POST' });
  check("B cannot deactivate A's customer", refused(deactivate.status), `status ${deactivate.status}`);
  const stmt = await asB(`/parties/customers/${customer.id}/statement`);
  check("B cannot read A's customer statement", refused(stmt.status), `status ${stmt.status}`);

  // Users: A's administrator is not B's to read, change or reset.
  const usersA = (await asA('/admin/users')).data?.items ?? [];
  const aUser = usersA.find((u) => u.username === USERNAME) ?? usersA[0];
  if (aUser) {
    const readUser = await asB(`/admin/users/${aUser.id}`);
    check("B cannot read A's user", refused(readUser.status), `status ${readUser.status}`);
    const patchUser = await asB(`/admin/users/${aUser.id}`, { method: 'PATCH', json: { fullNameEn: 'HACKED' } });
    check("B cannot change A's user", refused(patchUser.status), `status ${patchUser.status}`);
    const reset = await asB(`/admin/users/${aUser.id}/password`, { method: 'POST', json: { newPassword: 'Vx9#Kd2$Lm8@Qw4!Tn6' } });
    check("B cannot reset A's user password", refused(reset.status), `status ${reset.status}`);
    const codeA = (await sql(`SELECT code FROM companies WHERE id = $1`, [companyA]))[0]?.code;
    const stillSignsIn = await login(USERNAME, PASSWORD, codeA);
    check("A's administrator still signs in with the original password", Boolean(stillSignsIn));
  }

  // ---- Lists never show A's rows to B ---------------------------------------------------------
  const lists = [
    ['/parties/customers', customer.id], ['/parties/suppliers', supplier.id], ['/inventory/items', item.id],
    ['/accounting/chart-of-accounts', ledger.id], ['/cash/accounts', cashBox.id], ['/sales/invoices', invoice?.id],
    ['/purchases/invoices', bill?.id], ['/accounting/journal-entries', entry?.id], ['/cash/vouchers', voucher?.id],
    ['/admin/users', aUser?.id],
  ];
  for (const [path, id] of lists) {
    if (!id) continue;
    const list = await asB(`${path}?pageSize=200`);
    const text = JSON.stringify(list.data ?? {});
    check(`B's list ${path} does not contain A's row`, list.status < 500 && !text.includes(id), `status ${list.status}`);
  }
  const search = await asB(`/parties/customers?q=${encodeURIComponent(`A customer ${stamp}`)}`);
  check("B's search does not find A's customer by name", search.status < 500 && !JSON.stringify(search.data ?? {}).includes(customer.id));

  // ---- B cannot build on A's records ----------------------------------------------------------
  const bAccounts = (await asB('/accounting/chart-of-accounts')).data?.items ?? [];
  const bCapital = bAccounts.find((row) => row.code === '3101') ?? bAccounts.find((row) => row.code === '3102');
  const attempts = [
    ['a sales invoice for A\'s customer and item', '/sales/invoices', { invoiceDate: today, customerId: customer.id, lines: [{ itemId: item.id, quantity: '1', unitPrice: '1' }] }],
    ['a purchase invoice for A\'s supplier and item', '/purchases/invoices', { invoiceDate: today, supplierId: supplier.id, lines: [{ itemId: item.id, quantity: '1', unitPrice: '1' }] }],
    ['a cash account on A\'s ledger account', '/cash/accounts', { code: `ISO-X-${stamp}`, nameEn: 'X', nameAr: 'س', kind: 'BANK', accountId: ledger.id, currency: 'EGP' }],
    ['a receipt on A\'s cash account', '/cash/vouchers', { kind: 'RECEIPT', voucherDate: today, cashAccountId: cashBox.id, amount: '1', counterAccountId: bCapital?.id }],
    ['a journal entry on A\'s account', '/accounting/journal-entries', { entryDate: today, description: 'X', lines: [{ accountId: ledger.id, debit: '1', credit: '0' }, { accountId: bCapital?.id, debit: '0', credit: '1' }] }],
  ];
  for (const [label, path, json] of attempts) {
    const response = await asB(path, { method: 'POST', json });
    check(`B cannot create ${label}`, refused(response.status), `status ${response.status}`);
  }

  // ---- A's records are exactly as they were -----------------------------------------------------
  const after = await asA(`/parties/customers/${customer.id}`);
  check("A's customer is unchanged after every attempt", after.status === 200 && after.data?.nameEn === `A customer ${stamp}`, `status ${after.status}`);
  const itemAfter = await asA(`/inventory/items/${item.id}`);
  check("A's item is unchanged", itemAfter.status === 200 && itemAfter.data?.nameEn === `A item ${stamp}`);
  const draftCount = await sql(`SELECT count(*)::int AS n FROM sales_invoices WHERE "companyId" <> $1 AND "customerId" = $2`, [companyA, customer.id]);
  check("no invoice of another company points at A's customer", draftCount[0].n === 0);

  console.log('\nTenant isolation results:');
  for (const result of results) console.log(`  ${result.ok ? 'PASS' : 'FAIL'} ${result.name}`);
  if (results.some((result) => !result.ok)) process.exitCode = 1;
}

main()
  .catch((error) => { console.error(error); process.exitCode = 1; })
  .finally(async () => { await pool.end(); });
