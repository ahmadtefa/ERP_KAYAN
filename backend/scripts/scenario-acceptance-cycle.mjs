#!/usr/bin/env node
/**
 * The mandatory acceptance cycle of the delivery checklist, step 5, through the
 * real API, with every figure the checklist states compared to the piaster:
 *
 *   opening stock 100 x 50.00 = 5000.00, capital 25000.00 (20000.00 cash)
 *   purchase 100 x 60.00 + 14% -> 6000.00 + 840.00 = 6840.00, average cost 55.00
 *   sale 40 x 75.00 + 14%      -> 3000.00 + 420.00 = 3420.00, cost 2200.00
 *   sales return 10 x 75.00    ->  750.00 + 105.00 =  855.00, cost  550.00
 *   stock 170.000 worth 9350.00, customer balance 2565.00, supplier 6840.00
 *   trial balance 34405.00 debit = 34405.00 credit
 *
 * Synthetic data only, disposable PostgreSQL only. Exit status 0 only when
 * every check passed.
 *
 *   ADMIN_USERNAME=... ADMIN_PASSWORD=... DATABASE_URL=... \
 *     node backend/scripts/scenario-acceptance-cycle.mjs [apiBaseUrl]
 */
import pg from 'pg';
import { scenarioToday } from './lib/scenario-date.mjs';

const API = process.argv[2] ?? process.env.APP_URL ?? 'http://127.0.0.1:3000/api/v1';
const USERNAME = process.env.ADMIN_USERNAME ?? 'admin';
const PASSWORD = process.env.ADMIN_PASSWORD ?? 'Admin@12345';
const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) throw new Error('DATABASE_URL is required; this scenario must use disposable PostgreSQL.');

const pool = new pg.Pool({ connectionString: DATABASE_URL });
const results = [];
let token = '';
const stamp = String(Date.now()).slice(-7);
// The day the scenario books "today" on. It is told the day rather than
// reading the clock: a run that crosses midnight changes its own numbers.
const today = scenarioToday();
const near = (value, expected, tolerance = 0.0001) =>
  Math.abs(Number(value ?? 0) - Number(expected)) <= tolerance;
const money = (v) => Number(v ?? 0);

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

const sql = async (query, values = []) => (await pool.query(query, values)).rows;

async function stock(companyId, branchId, itemId) {
  const rows = await sql(
    `SELECT quantity::text, value::text FROM stock_balances
      WHERE "companyId" = $1::uuid AND "branchId" = $2::uuid AND "itemId" = $3::uuid`,
    [companyId, branchId, itemId],
  );
  return rows[0] ?? { quantity: '0', value: '0' };
}

/**
 * Debit and credit per account code over exactly the entries this cycle made:
 * the ones whose source document this script created, plus the opening entry
 * it is named after. Read from the books rather than from the responses, so a
 * document that posts more than one entry (a sale posts revenue and cost) is
 * counted whole.
 */
async function totals(companyId, sourceIds, stamp) {
  const rows = await sql(
    `SELECT a.code, SUM(l.debit)::text AS debit, SUM(l.credit)::text AS credit
       FROM journal_lines l
       JOIN accounts a ON a.id = l."accountId"
       JOIN journal_entries e ON e.id = l."journalEntryId"
      WHERE e."companyId" = $1::uuid
        AND (e."sourceId" = ANY($2::uuid[]) OR e.description ILIKE $3)
      GROUP BY a.code`,
    [companyId, sourceIds, `%${stamp}%`],
  );
  const map = new Map(rows.map((row) => [row.code, row]));
  return (code) => ({ debit: money(map.get(code)?.debit), credit: money(map.get(code)?.credit) });
}

async function main() {
  const session = await must('the acceptance administrator can sign in', '/auth/login', {
    method: 'POST', noAuth: true, json: { username: USERNAME, password: PASSWORD },
  });
  if (!session?.accessToken) return;
  token = session.accessToken;
  const who = await must('read the current company and branch', '/auth/me');
  const user = who?.user ?? who ?? {};
  const companyId = user.companyId;
  const branchId = user.branchId;
  if (!companyId || !branchId) { check('the acceptance principal has a company and a branch', false); return; }

  const chart = await api('/accounting/chart-of-accounts');
  const accounts = chart.data?.items ?? [];
  const accountId = (code) => accounts.find((row) => row.code === code)?.id;
  // The documents this cycle posts, so its entries can be read back from the books.
  const sources = [];
  const keep = (doc) => { if (doc?.id) sources.push(doc.id); return doc; };

  // 5.1 and 5.2: the synthetic customer, supplier and item, with the item's
  // opening position of 100 boxes at 50.00.
  const customer = await must('create the acceptance customer', '/parties/customers', {
    method: 'POST', json: { code: `AC-C-${stamp}`, nameEn: `Acceptance customer ${stamp}`, nameAr: `عميل اختبار المروه ${stamp}` },
  });
  const supplier = await must('create the acceptance supplier', '/parties/suppliers', {
    method: 'POST', json: { code: `AC-S-${stamp}`, nameEn: `Acceptance supplier ${stamp}`, nameAr: `مورد اختبار المروه ${stamp}` },
  });
  const item = await must('create the acceptance item (sale 75.00, purchase 50.00)', '/inventory/items', {
    method: 'POST',
    json: {
      code: `AC-I-${stamp}`, nameEn: `Tea ${stamp}`, nameAr: `شاي ${stamp}`, unit: 'box',
      purchasePrice: '50.0000', salePrice: '75.0000', isStockTracked: true,
    },
  });
  if (!customer || !supplier || !item) return;
  check('the item starts with no stock and no movement',
    near((await stock(companyId, branchId, item.id)).quantity, 0));

  // The opening position the checklist fixes: 20000.00 cash, 100 boxes at
  // 50.00 = 5000.00 of stock, 25000.00 of capital.
  const opening = await must('create the opening balances (cash 20000, stock 5000, capital 25000)',
    '/accounting/opening-balances', {
      method: 'POST',
      json: {
        asOfDate: today,
        description: `Acceptance opening ${stamp}`,
        lines: [
          { accountId: accountId('1101'), debit: '20000', description: 'Cash in hand' },
          { accountId: accountId('1104'), debit: '5000', itemId: item.id, quantity: '100', unitCost: '50', description: 'Opening stock' },
          { accountId: accountId('3103'), credit: '25000', description: 'Opening capital' },
        ],
      },
    });
  if (!opening?.id) return;
  keep(await must('post the opening balances', `/accounting/opening-balances/${opening.id}/post`, { method: 'POST' }));
  const afterOpening = await stock(companyId, branchId, item.id);
  check('5.2 opening stock: 100.000 boxes worth 5000.00 at 50.00 each',
    near(afterOpening.quantity, 100) && near(afterOpening.value, 5000),
    `quantity ${afterOpening.quantity}, value ${afterOpening.value}`);

  // 5.3: the purchase invoice, 100 boxes at 60.00 plus 14%.
  const purchaseDraft = await must('5.3 create the purchase invoice (100 x 60.00)', '/purchases/invoices', {
    method: 'POST',
    json: { invoiceDate: today, supplierId: supplier.id, lines: [{ itemId: item.id, quantity: '100', unitPrice: '60', taxRate: '14' }] },
  });
  if (!purchaseDraft?.id) return;
  keep(await must('5.3 post the purchase invoice', `/purchases/invoices/${purchaseDraft.id}/post`, { method: 'POST' }));
  const purchase = await must('5.3 read the posted purchase invoice', `/purchases/invoices/${purchaseDraft.id}`);
  check('5.3 purchase: 6000.00 + 840.00 tax = 6840.00',
    near(purchase?.subTotal, 6000) && near(purchase?.taxAmount, 840) && near(purchase?.totalAmount, 6840),
    `subTotal ${purchase?.subTotal}, tax ${purchase?.taxAmount}, total ${purchase?.totalAmount}`);
  const afterPurchase = await stock(companyId, branchId, item.id);
  check('5.3 stock after the purchase: 200.000 boxes worth 11000.00, average cost 55.00',
    near(afterPurchase.quantity, 200) && near(afterPurchase.value, 11000) &&
      near(money(afterPurchase.value) / money(afterPurchase.quantity), 55),
    `quantity ${afterPurchase.quantity}, value ${afterPurchase.value}`);
  const supplierCard = await must('5.3 supplier balance card', `/parties/suppliers/summary/${supplier.id}`);
  const cardNet = (card) => Number(card?.totals?.netBalance ?? card?.netBalance ?? NaN);
  check('5.3 supplier balance is 6840.00 credit', near(cardNet(supplierCard), 6840), `net ${cardNet(supplierCard)}`);

  // 5.4: the sale, 40 boxes at 75.00 plus 14%.
  const saleDraft = await must('5.4 create the sales invoice (40 x 75.00)', '/sales/invoices', {
    method: 'POST',
    json: { invoiceDate: today, customerId: customer.id, lines: [{ itemId: item.id, quantity: '40', unitPrice: '75', taxRate: '14' }] },
  });
  if (!saleDraft?.id) return;
  keep(await must('5.4 post the sales invoice', `/sales/invoices/${saleDraft.id}/post`, { method: 'POST' }));
  const sale = await must('5.4 read the posted sales invoice', `/sales/invoices/${saleDraft.id}`);
  check('5.4 sale: 3000.00 + 420.00 tax = 3420.00',
    near(sale?.subTotal, 3000) && near(sale?.taxAmount, 420) && near(sale?.totalAmount, 3420),
    `subTotal ${sale?.subTotal}, tax ${sale?.taxAmount}, total ${sale?.totalAmount}`);
  const afterSale = await stock(companyId, branchId, item.id);
  check('5.4 stock after the sale: 160.000 boxes worth 8800.00, cost of the sale 2200.00',
    near(afterSale.quantity, 160) && near(afterSale.value, 8800),
    `quantity ${afterSale.quantity}, value ${afterSale.value}`);

  // 5.6: the sales return, 10 boxes at 75.00, costed at the original invoice's 55.00.
  const saleLine = (sale?.lines ?? [])[0];
  const returnDraft = await must('5.6 create the sales return (10 x 75.00)', '/returns/sales', {
    method: 'POST',
    json: { originalInvoiceId: sale.id, returnDate: today, reason: `Acceptance return ${stamp}`, lines: [{ originalLineId: saleLine?.id, quantity: '10.0000' }] },
  });
  if (!returnDraft?.id) return;
  keep(await must('5.6 post the sales return', `/returns/sales/${returnDraft.id}/post`, { method: 'POST' }));
  const salesReturn = await must('5.6 read the posted sales return', `/returns/sales/${returnDraft.id}`);
  check('5.6 return: 750.00 + 105.00 tax = 855.00',
    near(salesReturn?.subTotal, 750) && near(salesReturn?.taxAmount, 105) && near(salesReturn?.totalAmount, 855),
    `subTotal ${salesReturn?.subTotal}, tax ${salesReturn?.taxAmount}, total ${salesReturn?.totalAmount}`);
  const afterReturn = await stock(companyId, branchId, item.id);
  check('5.6 stock after the return: 170.000 boxes worth 9350.00 (cost of the return 550.00)',
    near(afterReturn.quantity, 170) && near(afterReturn.value, 9350),
    `quantity ${afterReturn.quantity}, value ${afterReturn.value}`);
  const customerCard = await must('5.6 customer balance card', `/parties/customers/summary/${customer.id}`);
  check('5.6 customer balance is 3420.00 - 855.00 = 2565.00 debit', near(cardNet(customerCard), 2565), `net ${cardNet(customerCard)}`);

  // 5.7: every entry of the cycle, and the trial balance it produces.
  const t = await totals(companyId, sources, stamp);
  const expectAccount = (code, debit, credit, label) => {
    const got = t(code);
    check(`5.7 account ${code} ${label}: debit ${debit}, credit ${credit}`,
      near(got.debit, debit) && near(got.credit, credit), `got debit ${got.debit}, credit ${got.credit}`);
  };
  expectAccount('1101', 20000, 0, 'cash');
  expectAccount('1104', 11550, 2200, 'inventory');
  expectAccount('1103', 3420, 855, 'customers');
  expectAccount('1105', 840, 0, 'purchase VAT');
  expectAccount('2101', 0, 6840, 'suppliers');
  expectAccount('2103', 105, 420, 'sales VAT');
  expectAccount('3103', 0, 25000, 'capital');
  // The chart keeps the return in its own contra-revenue account, so revenue
  // stays at the 3000.00 sold and 4102 carries the 750.00 given back. Netted,
  // that is the checklist's 2250.00 of revenue.
  expectAccount('4101', 0, 3000, 'sales revenue');
  expectAccount('4102', 750, 0, 'sales returns');
  expectAccount('5101', 2200, 550, 'cost of sales');

  const net = (code) => t(code).debit - t(code).credit;
  const revenue = net('4101') + net('4102');
  const costOfSales = net('5101');
  check('5.7 net revenue is 3000.00 - 750.00 = 2250.00', near(-revenue, 2250), `net ${(-revenue).toFixed(2)}`);
  check('5.7 net cost of sales is 2200.00 - 550.00 = 1650.00', near(costOfSales, 1650), `net ${costOfSales.toFixed(2)}`);

  const trial = [
    ['1101 cash', net('1101')],
    ['1104 inventory', net('1104')],
    ['1103 customers', net('1103')],
    ['1105 purchase VAT', net('1105')],
    ['4102 sales returns', net('4102')],
    ['5101 cost of sales', net('5101')],
    ['3103 capital', net('3103')],
    ['2101 suppliers', net('2101')],
    ['2103 sales VAT', net('2103')],
    ['4101 sales revenue', net('4101')],
  ];
  const debitTotal = trial.filter(([, value]) => value > 0).reduce((sum, [, value]) => sum + value, 0);
  const creditTotal = trial.filter(([, value]) => value < 0).reduce((sum, [, value]) => sum + Math.abs(value), 0);
  console.log('\n5.7 trial balance of the acceptance cycle:');
  for (const [name, value] of trial) {
    const side = value >= 0 ? 'debit ' : 'credit';
    console.log(`  ${name.padEnd(24)} ${side} ${Math.abs(value).toFixed(2)}`);
  }
  console.log(`  ${'total'.padEnd(24)} debit ${debitTotal.toFixed(2)} / credit ${creditTotal.toFixed(2)}`);
  // The checklist nets the return against revenue and states 34405.00 on each
  // side; the program shows the 750.00 on its own contra-revenue line, which
  // moves the same 750.00 to both sides. Both presentations must agree.
  const nettedDebit = debitTotal - net('4102');
  const nettedCredit = creditTotal - net('4102');
  check('5.7 the trial balance of the cycle balances to a zero difference',
    near(debitTotal, creditTotal), `debit ${debitTotal.toFixed(2)}, credit ${creditTotal.toFixed(2)}`);
  check('5.7 netted the way the checklist states it, the trial balance is 34405.00 on each side',
    near(nettedDebit, 34405) && near(nettedCredit, 34405),
    `debit ${nettedDebit.toFixed(2)}, credit ${nettedCredit.toFixed(2)}`);
  check('5.8 gross profit of the cycle is 2250.00 - 1650.00 = 600.00',
    near(-revenue - costOfSales, 600),
    `revenue ${(-revenue).toFixed(2)}, cost ${costOfSales.toFixed(2)}`);

  // 5.8: the same figures as the reports show them.
  const stockReport = await api(`/inventory/stock?itemId=${item.id}`);
  const stockRows = Array.isArray(stockReport.data) ? stockReport.data : stockReport.data?.items ?? [];
  const stockRow = stockRows.find((row) => row.itemId === item.id) ?? stockRows[0];
  check('5.8 the stock report shows 170.000 worth 9350.00',
    near(stockRow?.quantity, 170) && near(stockRow?.value, 9350),
    `quantity ${stockRow?.quantity}, value ${stockRow?.value}`);
  const companyTrial = await api(`/reports/trial-balance?from=${today}&to=${today}`);
  const trialRows = companyTrial.data?.rows ?? companyTrial.data?.items ?? [];
  const trialDebit = trialRows.reduce((sum, row) => sum + money(row.debit ?? row.closingDebit), 0);
  const trialCredit = trialRows.reduce((sum, row) => sum + money(row.credit ?? row.closingCredit), 0);
  console.log(`\n5.8 the company trial balance for ${today}: ${trialRows.length} accounts, debit ${trialDebit.toFixed(2)}, credit ${trialCredit.toFixed(2)}`);
  check('5.8 the company trial balance balances to zero difference',
    companyTrial.status === 200 && trialRows.length > 0 && near(trialDebit, trialCredit),
    `status ${companyTrial.status}, debit ${trialDebit.toFixed(2)}, credit ${trialCredit.toFixed(2)}`);

  // 5.9: the documents of the cycle, each with its own number and prefix.
  const documents = [
    ['purchase invoice', purchase?.invoiceNumber],
    ['sales invoice', sale?.invoiceNumber],
    ['sales return', salesReturn?.invoiceNumber],
  ];
  check('5.9 the purchase, the sale and the return each carry a number',
    documents.every(([, number]) => Boolean(number)), JSON.stringify(documents));
  check('5.9 the documents carry the prefixes of their kinds',
    String(purchase?.invoiceNumber ?? '').startsWith('PI') &&
      String(sale?.invoiceNumber ?? '').startsWith('SI') &&
      String(salesReturn?.invoiceNumber ?? '').startsWith('SR'),
    JSON.stringify(documents));

  console.log('\nAcceptance cycle results:');
  for (const result of results) console.log(`  ${result.ok ? 'PASS' : 'FAIL'} ${result.name}`);
  const failed = results.filter((result) => !result.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  if (failed > 0) process.exitCode = 1;
}

main()
  .catch((error) => { console.error(error); process.exitCode = 1; })
  .finally(async () => { await pool.end(); });
