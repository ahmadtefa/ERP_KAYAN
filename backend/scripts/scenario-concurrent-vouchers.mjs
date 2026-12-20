#!/usr/bin/env node
/**
 * Concurrency check: two receipts that settle the same two invoices in opposite orders are posted at the
 * same moment, several rounds. Neither may fail with a server error (a lock-order deadlock shows up as a
 * 500), and the invoices must end up exactly settled. Synthetic data only; disposable PostgreSQL only.
 *
 *   ADMIN_USERNAME=... ADMIN_PASSWORD=... DATABASE_URL=... node backend/scripts/scenario-concurrent-vouchers.mjs [apiBaseUrl]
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
  const chart = await api('/accounting/chart-of-accounts');
  const accounts = chart.data?.items ?? [];
  const parent = accounts.find((row) => row.code === '1102')?.id;
  const ledger = await must('open a bank ledger account', '/accounting/chart-of-accounts', {
    method: 'POST', json: { code: `1102.CV${stamp}`, nameEn: `Bank ${stamp}`, nameAr: `بنك ${stamp}`, type: 'ASSET', parentId: parent, isPostable: true },
  });
  if (!ledger) return;
  const bank = await must('open a bank cash account', '/cash/accounts', {
    method: 'POST', json: { code: `CV-BANK-${stamp}`, nameEn: `Bank ${stamp}`, nameAr: `بنك ${stamp}`, kind: 'BANK', accountId: ledger.id, currency: 'EGP' },
  });
  const customer = await must('create customer', '/parties/customers', { method: 'POST', json: { code: `CV-C-${stamp}`, nameEn: `Customer ${stamp}`, nameAr: `عميل ${stamp}` } });
  const item = await must('create item', '/inventory/items', {
    method: 'POST', json: { code: `CV-I-${stamp}`, nameEn: `Item ${stamp}`, nameAr: `صنف ${stamp}`, unit: 'piece', purchasePrice: '1.0000', salePrice: '100.0000', isStockTracked: false },
  });
  if (!bank || !customer || !item) return;

  const invoice = async (label, date) => {
    const draft = await must(`${label}: create`, '/sales/invoices', { method: 'POST', json: { invoiceDate: `2025-${date}`, customerId: customer.id, lines: [{ itemId: item.id, quantity: '1', unitPrice: '100', taxRate: '0' }] } });
    if (!draft?.id) return null;
    await must(`${label}: post`, `/sales/invoices/${draft.id}/post`, { method: 'POST' });
    return draft.id;
  };
  const receipt = async (label, allocations) => {
    const draft = await must(`${label}: create`, '/cash/vouchers', {
      method: 'POST',
      json: { kind: 'RECEIPT', voucherDate: '2025-04-01', cashAccountId: bank.id, customerId: customer.id, amount: '100', description: `Concurrent ${stamp}`, allocations },
    });
    return draft?.id ?? null;
  };

  let serverErrors = 0;
  let bothPosted = 0;
  const rounds = 6;
  for (let round = 1; round <= rounds; round += 1) {
    const x = await invoice(`round ${round} invoice X`, '03-01');
    const y = await invoice(`round ${round} invoice Y`, '03-02');
    if (!x || !y) return;
    const a = await receipt(`round ${round} receipt A`, [{ salesInvoiceId: x, amount: '50' }, { salesInvoiceId: y, amount: '50' }]);
    const b = await receipt(`round ${round} receipt B`, [{ salesInvoiceId: y, amount: '50' }, { salesInvoiceId: x, amount: '50' }]);
    if (!a || !b) return;
    const answers = await Promise.all([a, b].map((id) => api(`/cash/vouchers/${id}/post`, { method: 'POST' })));
    serverErrors += answers.filter((r) => r.status >= 500).length;
    if (answers.every((r) => r.status >= 200 && r.status < 300)) bothPosted += 1;
    else console.log(`round ${round}: ${answers.map((r) => r.status).join(', ')} ${JSON.stringify(answers.map((r) => r.data?.code ?? r.data?.message))}`);
    const cx = await must('read X', `/sales/invoices/${x}`);
    const cy = await must('read Y', `/sales/invoices/${y}`);
    if (answers.every((r) => r.status < 300)) {
      check(`round ${round}: both invoices end up with 100 paid`, near(cx?.paidAmount, 100) && near(cy?.paidAmount, 100), `X ${cx?.paidAmount}, Y ${cy?.paidAmount}`);
    }
  }
  check(`no server error in ${rounds} rounds of opposite-order receipts`, serverErrors === 0, `${serverErrors} server errors`);
  check('both receipts posted in every round', bothPosted === rounds, `${bothPosted} of ${rounds} rounds`);

  console.log('\nConcurrent vouchers scenario results:');
  for (const result of results) console.log(`  ${result.ok ? 'PASS' : 'FAIL'} ${result.name}`);
  if (results.some((result) => !result.ok)) process.exitCode = 1;
}

main()
  .catch((error) => { console.error(error); process.exitCode = 1; })
  .finally(async () => { await pool.end(); });
