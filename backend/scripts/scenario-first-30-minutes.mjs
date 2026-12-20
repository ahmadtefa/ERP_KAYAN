#!/usr/bin/env node
/**
 * The first-30-minutes sequence, with hand-computed figures, through the real API: two purchases of one
 * item (100 at 200 and 100 at 220, 14% tax), a sale of 10 at 300, the receipt for it, then stock, ledger
 * movement per account and the party cards. Weighted average cost must come out at 210, so the sale costs
 * 2,100 and leaves 190 pieces worth 39,900. Synthetic data only; disposable PostgreSQL only.
 *
 *   ADMIN_USERNAME=... ADMIN_PASSWORD=... DATABASE_URL=... node backend/scripts/scenario-first-30-minutes.mjs [apiBaseUrl]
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


async function stock(companyId, branchId, itemId) {
  const rows = await sql(
    `SELECT quantity::text, value::text FROM stock_balances
      WHERE "companyId" = $1::uuid AND "branchId" = $2::uuid AND "itemId" = $3::uuid`,
    [companyId, branchId, itemId],
  );
  return rows[0] ?? { quantity: '0', value: '0' };
}

/// Debit and credit per account code over exactly the journal entries this scenario made.
const money = (v) => Number(v ?? 0);

async function totals(entryIds, bankCode) {
  const rows = await sql(
    `SELECT a.code, SUM(l.debit)::text AS debit, SUM(l.credit)::text AS credit
       FROM journal_lines l JOIN accounts a ON a.id = l."accountId"
      WHERE l."journalEntryId" = ANY($1::uuid[]) GROUP BY a.code`,
    [entryIds],
  );
  const map = new Map(rows.map((r) => [r.code === bankCode ? 'BANK' : r.code, r]));
  return (code) => ({ debit: money(map.get(code)?.debit), credit: money(map.get(code)?.credit) });
}

async function main() {
  const session = await must('scenario administrator can sign in', '/auth/login', {
    method: 'POST', noAuth: true, json: { username: USERNAME, password: PASSWORD },
  });
  if (!session?.accessToken) return;
  token = session.accessToken;
  const who = await must('read the current company and branch', '/auth/me');
  const user = who?.user ?? who ?? {};
  const companyId = user.companyId;
  const branchId = user.branchId;
  if (!companyId || !branchId) { check('principal has a company and branch', false); return; }

  const chart = await api('/accounting/chart-of-accounts');
  const accounts = chart.data?.items ?? [];
  const accountId = (code) => accounts.find((row) => row.code === code)?.id;
  const entries = [];
  const keep = (doc) => { if (doc?.journalEntryId) entries.push(doc.journalEntryId); return doc; };

  const bankLedger = await must('open a bank ledger account', '/accounting/chart-of-accounts', {
    method: 'POST',
    json: { code: `1102.FM${stamp}`, nameEn: `Bank ${stamp}`, nameAr: `بنك ${stamp}`, type: 'ASSET', parentId: accountId('1102'), isPostable: true },
  });
  if (!bankLedger) return;
  const bank = await must('open a bank cash account', '/cash/accounts', {
    method: 'POST',
    json: { code: `FM-BANK-${stamp}`, nameEn: `Bank ${stamp}`, nameAr: `بنك ${stamp}`, kind: 'BANK', accountId: bankLedger.id, currency: 'EGP' },
  });
  const supplier = await must('create supplier', '/parties/suppliers', { method: 'POST', json: { code: `FM-S-${stamp}`, nameEn: `Supplier ${stamp}`, nameAr: `مورد ${stamp}` } });
  const customer = await must('create customer', '/parties/customers', { method: 'POST', json: { code: `FM-C-${stamp}`, nameEn: `Customer ${stamp}`, nameAr: `عميل ${stamp}` } });
  const item = await must('create item', '/inventory/items', {
    method: 'POST',
    json: { code: `FM-I-${stamp}`, nameEn: `Item ${stamp}`, nameAr: `صنف ${stamp}`, unit: 'piece', purchasePrice: '200.0000', salePrice: '300.0000', isStockTracked: true },
  });
  if (!bank || !supplier || !customer || !item) return;

  const day = (d) => `2025-${d}`;
  const purchase = async (label, date, unitPrice) => {
    const draft = await must(`${label}: create`, '/purchases/invoices', { method: 'POST', json: { invoiceDate: day(date), supplierId: supplier.id, lines: [{ itemId: item.id, quantity: '100', unitPrice, taxRate: '14' }] } });
    if (!draft?.id) return null;
    keep(await must(`${label}: post`, `/purchases/invoices/${draft.id}/post`, { method: 'POST' }));
    return await must(`${label}: read`, `/purchases/invoices/${draft.id}`);
  };
  const header = (label, doc, total, tax) => check(`${label} total and tax match the hand-computed figures`,
    Boolean(doc) && near(doc.totalAmount, total) && near(doc.taxAmount, tax), `total ${doc?.totalAmount} (expected ${total}), tax ${doc?.taxAmount} (expected ${tax})`);

  const pi1 = await purchase('PI-1 (100 x 200)', '03-01', '200');
  header('PI-1', pi1, 22800, 2800);
  const pi2 = await purchase('PI-2 (100 x 220)', '03-02', '220');
  header('PI-2', pi2, 25080, 3080);
  if (!pi1 || !pi2) return;
  const afterPurchases = await stock(companyId, branchId, item.id);
  check('stock after the purchases: 200 pieces worth 42000 (average cost 210)',
    near(afterPurchases.quantity, 200) && near(afterPurchases.value, 42000), `quantity ${afterPurchases.quantity}, value ${afterPurchases.value}`);

  const draft = await must('SI-1: create', '/sales/invoices', { method: 'POST', json: { invoiceDate: day('03-03'), customerId: customer.id, lines: [{ itemId: item.id, quantity: '10', unitPrice: '300', taxRate: '14' }] } });
  if (!draft?.id) return;
  keep(await must('SI-1: post', `/sales/invoices/${draft.id}/post`, { method: 'POST' }));
  const si = await must('SI-1: read', `/sales/invoices/${draft.id}`);
  header('SI-1 (10 x 300)', si, 3420, 420);
  const afterSale = await stock(companyId, branchId, item.id);
  check('stock after the sale: 190 pieces worth 39900 (cost of the sale 2100)',
    near(afterSale.quantity, 190) && near(afterSale.value, 39900), `quantity ${afterSale.quantity}, value ${afterSale.value}`);

  const receipt = await must('RC-1: create', '/cash/vouchers', {
    method: 'POST',
    json: { kind: 'RECEIPT', voucherDate: day('03-04'), cashAccountId: bank.id, customerId: customer.id, amount: '3420', description: `First 30 minutes receipt ${stamp}`, allocations: [{ salesInvoiceId: si.id, amount: '3420' }] },
  });
  keep(receipt?.id ? await must('RC-1: post', `/cash/vouchers/${receipt.id}/post`, { method: 'POST' }) : null);

  const t = await totals(entries, bankLedger.code);
  const expectAccount = (code, debit, credit) => {
    const got = t(code);
    check(`account ${code}: debit ${debit}, credit ${credit}`, near(got.debit, debit) && near(got.credit, credit), `got debit ${got.debit}, credit ${got.credit}`);
  };
  expectAccount('BANK', 3420, 0);
  expectAccount('1103', 3420, 3420);
  expectAccount('1104', 42000, 2100);
  expectAccount('1105', 5880, 0);
  expectAccount('2101', 0, 47880);
  expectAccount('2103', 0, 420);
  expectAccount('4101', 0, 3000);
  expectAccount('5101', 2100, 0);
  const codes = ['BANK', '1103', '1104', '1105', '2101', '2103', '4101', '5101'];
  const sum = (field) => codes.reduce((s, c) => s + t(c)[field], 0);
  check('the ledger over these entries balances (debits equal credits)', near(sum('debit'), sum('credit')), `debit ${sum('debit')}, credit ${sum('credit')}`);
  check('gross profit of the sale is 3000 - 2100 = 900', near(t('4101').credit - t('5101').debit, 900));

  const cardNet = (card) => Number(card?.totals?.netBalance ?? card?.netBalance ?? NaN);
  const customerCard = await must('customer balance card', `/parties/customers/summary/${customer.id}`);
  const supplierCard = await must('supplier balance card', `/parties/suppliers/summary/${supplier.id}`);
  check('customer is settled to zero after the receipt', near(cardNet(customerCard), 0), JSON.stringify(customerCard)?.slice(0, 200));
  check('supplier balance equals both purchases (47880)', near(cardNet(supplierCard), 47880), JSON.stringify(supplierCard)?.slice(0, 200));
  const after = await must('SI-1: read after the receipt', `/sales/invoices/${si.id}`);
  check('the sale shows 3420 paid and nothing remaining', near(after?.paidAmount, 3420), `paid ${after?.paidAmount}`);

  console.log('\nFirst-30-minutes scenario results:');
  for (const result of results) console.log(`  ${result.ok ? 'PASS' : 'FAIL'} ${result.name}`);
  if (results.some((result) => !result.ok)) process.exitCode = 1;
}

main()
  .catch((error) => { console.error(error); process.exitCode = 1; })
  .finally(async () => { await pool.end(); });
