#!/usr/bin/env node
/**
 * Hand-computed expected numbers (the domestic part, H2-H9, of the 14-transaction sheet), built through
 * the real API and compared figure by figure: document totals, stock, ledger movement per account over
 * exactly these entries, and customer/supplier balances. Synthetic data only. Run only
 * against the disposable PostgreSQL service provisioned by CI (or an equally
 * disposable local database): this creates invoices, stock movements and
 * journal entries and intentionally leaves them in that database.
 *
 *   ADMIN_USERNAME=... ADMIN_PASSWORD=... DATABASE_URL=... \
 *     node backend/scripts/scenario-expected-numbers.mjs [apiBaseUrl]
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

  // A bank ledger account of its own, so the figures belong to this scenario alone.
  const bankLedger = await must('open a bank ledger account', '/accounting/chart-of-accounts', {
    method: 'POST',
    json: { code: `1102.EN${stamp}`, nameEn: `Bank ${stamp}`, nameAr: `بنك ${stamp}`, type: 'ASSET', parentId: accountId('1102'), isPostable: true },
  });
  if (!bankLedger) return;
  const bank = await must('open a bank cash account', '/cash/accounts', {
    method: 'POST',
    json: { code: `EN-BANK-${stamp}`, nameEn: `Bank ${stamp}`, nameAr: `بنك ${stamp}`, kind: 'BANK', accountId: bankLedger.id, currency: 'EGP' },
  });
  const capital = accountId('3101') ?? accountId('3102');
  if (!bank || !capital) { check('capital account exists', false); return; }

  const day = (d) => `2025-${d}`;
  const funding = await must('post the opening capital entry', '/accounting/journal-entries', {
    method: 'POST',
    json: {
      entryDate: day('01-01'), description: `Expected numbers capital ${stamp}`,
      lines: [
        { accountId: bankLedger.id, debit: '500000.0000', credit: '0' },
        { accountId: capital, debit: '0', credit: '500000.0000' },
      ],
    },
  });
  if (!funding?.id) return;
  const fundingPosted = await must('post the capital entry', `/accounting/journal-entries/${funding.id}/post`, { method: 'POST' });
  if (fundingPosted) entries.push(funding.id);

  const supplier = await must('create supplier', '/parties/suppliers', { method: 'POST', json: { code: `EN-S-${stamp}`, nameEn: `Nour ${stamp}`, nameAr: `النور ${stamp}` } });
  const nile = await must('create customer', '/parties/customers', { method: 'POST', json: { code: `EN-C-${stamp}`, nameEn: `Nile ${stamp}`, nameAr: `النيل ${stamp}` } });
  const mkItem = (code, price) => must(`create item ${code}`, '/inventory/items', {
    method: 'POST',
    json: { code: `${code}-${stamp}`, nameEn: `${code} ${stamp}`, nameAr: `${code} ${stamp}`, unit: 'piece', purchasePrice: price, salePrice: price, isStockTracked: true },
  });
  const a100 = await mkItem('A-100', '100.0000');
  const b200 = await mkItem('B-200', '200.0000');
  if (!supplier || !nile || !a100 || !b200) return;

  const purchase = async (label, date, lines, extra = {}) => {
    const draft = await must(`${label}: create`, '/purchases/invoices', { method: 'POST', json: { invoiceDate: day(date), supplierId: supplier.id, lines, ...extra } });
    if (!draft?.id) return null;
    const posted = await must(`${label}: post`, `/purchases/invoices/${draft.id}/post`, { method: 'POST' });
    keep(posted);
    return await must(`${label}: read`, `/purchases/invoices/${draft.id}`);
  };
  const sale = async (label, date, lines, extra = {}) => {
    const draft = await must(`${label}: create`, '/sales/invoices', { method: 'POST', json: { invoiceDate: day(date), customerId: nile.id, lines, ...extra } });
    if (!draft?.id) return null;
    const posted = await must(`${label}: post`, `/sales/invoices/${draft.id}/post`, { method: 'POST' });
    keep(posted);
    return await must(`${label}: read`, `/sales/invoices/${draft.id}`);
  };
  const header = (label, doc, total, tax) => check(`${label} total and tax match the hand-computed figures`,
    Boolean(doc) && near(doc.totalAmount, total) && near(doc.taxAmount, tax),
    `total ${doc?.totalAmount} (expected ${total}), tax ${doc?.taxAmount} (expected ${tax})`);

  // H2..H6 as in the hand-computed sheet.
  const pi1 = await purchase('PI-001', '11-10', [{ itemId: a100.id, quantity: '100', unitPrice: '100', taxRate: '14' }]);
  header('PI-001', pi1, 11400, 1400);
  const si1 = await sale('SI-001', '11-20', [{ itemId: a100.id, quantity: '20', unitPrice: '150', taxRate: '14' }]);
  header('SI-001', si1, 3420, 420);
  const pi2 = await purchase('PI-002', '12-02',
    [{ itemId: a100.id, quantity: '200', unitPrice: '110', taxRate: '14', discountType: 'PERCENT', discountPercent: '5' }],
    { discountType: 'AMOUNT', discountAmount: '1000', landedCostCharges: [{ description: 'Freight', amount: '1500', taxRate: '14' }] });
  header('PI-002 (line 5%, document 1000, freight 1500 with tax)', pi2, 24396, 2996);
  const pi3 = await purchase('PI-003', '12-03', [{ itemId: b200.id, quantity: '40', unitPrice: '200', taxRate: '14' }]);
  header('PI-003', pi3, 9120, 1120);
  const si2 = await sale('SI-002', '12-05',
    [{ itemId: a100.id, quantity: '30', unitPrice: '160', taxRate: '14' }, { itemId: b200.id, quantity: '12', unitPrice: '250', taxRate: '14' }],
    { discountType: 'AMOUNT', discountAmount: '100' });
  header('SI-002 (document discount 100 over two lines)', si2, 8778, 1078);
  if (!pi1 || !pi2 || !pi3 || !si1 || !si2) return;

  // H7: sales return of 5 pieces on SI-001, at the original frozen cost.
  const returnDraft = await must('SR-001: create', '/returns/sales', {
    method: 'POST',
    json: { originalInvoiceId: si1.id, returnDate: day('12-08'), reason: 'expected numbers', lines: [{ originalLineId: si1.lines[0].id, quantity: '5' }] },
  });
  const returnPosted = returnDraft?.id ? await must('SR-001: post', `/returns/sales/${returnDraft.id}/post`, { method: 'POST' }) : null;
  keep(returnPosted);
  header('SR-001 (5 of 20)', returnPosted, 855, 105);
  const a100AfterReturn = await stock(companyId, branchId, a100.id);
  check('A-100 after the return: 255 pieces worth 26750 (the return came back at its original cost 500)',
    near(a100AfterReturn.quantity, 255) && near(a100AfterReturn.value, 26750),
    `quantity ${a100AfterReturn.quantity}, value ${a100AfterReturn.value}`);
  const b200Stock = await stock(companyId, branchId, b200.id);
  check('B-200: 28 rolls worth 5600', near(b200Stock.quantity, 28) && near(b200Stock.value, 5600), `quantity ${b200Stock.quantity}, value ${b200Stock.value}`);

  // H8: receipt 7000 (2565 on SI-001, 3435 on SI-002, 1000 on account). H9: payment 20000 (11400 + 8600).
  const receipt = await must('RC-001: create', '/cash/vouchers', {
    method: 'POST',
    json: {
      kind: 'RECEIPT', voucherDate: day('12-10'), cashAccountId: bank.id, customerId: nile.id, amount: '7000',
      description: `Expected numbers receipt ${stamp}`,
      allocations: [{ salesInvoiceId: si1.id, amount: '2565' }, { salesInvoiceId: si2.id, amount: '3435' }],
    },
  });
  keep(receipt?.id ? await must('RC-001: post', `/cash/vouchers/${receipt.id}/post`, { method: 'POST' }) : null);
  const payment = await must('PV-001: create', '/cash/vouchers', {
    method: 'POST',
    json: {
      kind: 'PAYMENT', voucherDate: day('12-12'), cashAccountId: bank.id, supplierId: supplier.id, amount: '20000',
      description: `Expected numbers payment ${stamp}`,
      allocations: [{ purchaseInvoiceId: pi1.id, amount: '11400' }, { purchaseInvoiceId: pi2.id, amount: '8600' }],
    },
  });
  keep(payment?.id ? await must('PV-001: post', `/cash/vouchers/${payment.id}/post`, { method: 'POST' }) : null);

  // Ledger movement over exactly these entries.
  const t = await totals(entries, bankLedger.code);
  const expectAccount = (code, debit, credit) => {
    const got = t(code);
    check(`account ${code}: debit ${debit}, credit ${credit}`, near(got.debit, debit) && near(got.credit, credit), `got debit ${got.debit}, credit ${got.credit}`);
  };
  expectAccount('BANK', 507000, 20000);
  expectAccount('1103', 12198, 7855);
  expectAccount('1104', 39900, 7550);
  expectAccount('1105', 5516, 0);
  expectAccount('2101', 20000, 44916);
  expectAccount('2103', 105, 1498);
  expectAccount('4101', 0, 10700);
  expectAccount('4102', 750, 0);
  expectAccount('5101', 7550, 500);
  const capitalCode = accounts.find((row) => row.id === capital)?.code;
  expectAccount(capitalCode, 0, 500000);
  const sum = (field) => ['BANK', '1103', '1104', '1105', '2101', '2103', '4101', '4102', '5101', capitalCode].filter(Boolean).reduce((s, c) => s + t(c)[field], 0);
  check('the ledger over these entries balances (debits equal credits)', near(sum('debit'), sum('credit'), 0.0001), `debit ${sum('debit')}, credit ${sum('credit')}`);

  // Subledgers: customer and supplier balances agree with the control accounts (4343 and 24916).
  const customerCard = await must('customer balance card', `/parties/customers/summary/${nile.id}`);
  const supplierCard = await must('supplier balance card', `/parties/suppliers/summary/${supplier.id}`);
  const cardNet = (card) => Number(card?.totals?.netBalance ?? card?.netBalance ?? NaN);
  check('customer card equals the receivable control movement (4343)', near(cardNet(customerCard), 4343), JSON.stringify(customerCard)?.slice(0, 200));
  check('supplier card equals the payable control movement (24916)', near(cardNet(supplierCard), 24916), JSON.stringify(supplierCard)?.slice(0, 200));

  const customerReport = await must('customer balances report', '/reports/customer-balances');
  const supplierReport = await must('supplier balances report', '/reports/supplier-balances');
  const reportRow = (report, id, key) => (report?.rows ?? []).find((r) => r[key] === id);
  check('customer balances report agrees with the card and the ledger (4343)',
    near(reportRow(customerReport, nile.id, 'customerId')?.netBalance, 4343),
    JSON.stringify(reportRow(customerReport, nile.id, 'customerId'))?.slice(0, 220));
  check('supplier balances report agrees with the card and the ledger (24916)',
    near(reportRow(supplierReport, supplier.id, 'supplierId')?.netBalance, 24916),
    JSON.stringify(reportRow(supplierReport, supplier.id, 'supplierId'))?.slice(0, 220));

  // VAT return over the 2025 window for this scenario's documents only is mixed with other data in a shared
  // database, so it is read per day range that nothing else uses: 2025-11-01..2025-12-31.
  const vat = await must('VAT return for the window', `/reports/vat-return?from=2025-11-01&to=2025-12-31`);
  if (vat) {
    check('VAT return: output tax = 1498 - 105 = 1393 and input tax 5516 for this data',
      Number(vat.output?.tax ?? vat.totals?.outputTax) >= 1393 - 0.0001 && Number(vat.input?.tax ?? vat.totals?.inputTax) >= 5516 - 0.0001,
      `output ${vat.output?.tax ?? vat.totals?.outputTax}, input ${vat.input?.tax ?? vat.totals?.inputTax} (other data may add to a shared database); response keys ${Object.keys(vat ?? {}).join(',')}`);
  }


  // ---- Foreign-currency part (H10..H13, H14) -------------------------------------------------------------
  const fxEntries = [];
  const keepFx = (doc) => { if (doc?.journalEntryId) fxEntries.push(doc.journalEntryId); return doc; };
  const usdCurrency = await api('/currencies');
  const hasUsd = (usdCurrency.data?.items ?? usdCurrency.data ?? []).some?.((c) => c.code === 'USD');
  if (!hasUsd) {
    await must('add USD currency', '/currencies', { method: 'POST', json: { code: 'USD', nameEn: 'US dollar', nameAr: 'دولار أمريكي', symbol: '$' } });
  }
  const usdLedger = await must('open a dollar bank ledger account', '/accounting/chart-of-accounts', {
    method: 'POST',
    json: { code: `1106.EN${stamp}`, nameEn: `USD bank ${stamp}`, nameAr: `بنك دولار ${stamp}`, type: 'ASSET', parentId: accountId('1102'), isPostable: true },
  });
  const usdBank = usdLedger ? await must('open a dollar cash account', '/cash/accounts', {
    method: 'POST',
    json: { code: `EN-USD-${stamp}`, nameEn: `USD ${stamp}`, nameAr: `دولار ${stamp}`, kind: 'BANK', accountId: usdLedger.id, currency: 'USD' },
  }) : null;
  const delta = await must('create the dollar supplier', '/parties/suppliers', { method: 'POST', json: { code: `EN-D-${stamp}`, nameEn: `Delta ${stamp}`, nameAr: `دلتا ${stamp}` } });
  const gulf = await must('create the dollar customer', '/parties/customers', { method: 'POST', json: { code: `EN-G-${stamp}`, nameEn: `Gulf ${stamp}`, nameAr: `الخليج ${stamp}` } });
  const c300 = await mkItem('C-300', '97.0000');
  if (usdBank && delta && gulf && c300) {
    const pi4 = await purchase('PI-004 (USD)', '12-15', [{ itemId: c300.id, quantity: '100', unitPrice: '2', taxRate: '14' }], { supplierId: delta.id, currency: 'USD', exchangeRate: '48.50' });
    keepFx(pi4 && { journalEntryId: pi4.journalEntryId });
    header('PI-004 (100 x 2.00 USD at 48.50)', pi4, 11058, 1358);
    const si3 = await sale('SI-003 (USD)', '12-18', [{ itemId: c300.id, quantity: '40', unitPrice: '3.5', taxRate: '14' }], { customerId: gulf.id, currency: 'USD', exchangeRate: '48.80' });
    keepFx(si3 && { journalEntryId: si3.journalEntryId });
    header('SI-003 (40 x 3.50 USD at 48.80)', si3, 7788.48, 956.48);
    if (pi4 && si3) {
      const rc2 = await must('RC-002: create', '/cash/vouchers', {
        method: 'POST',
        json: { kind: 'RECEIPT', voucherDate: day('12-20'), cashAccountId: usdBank.id, customerId: gulf.id, amount: '159.60', exchangeRate: '49.30', description: `Expected numbers USD receipt ${stamp}`, allocations: [{ salesInvoiceId: si3.id, amount: '159.60' }] },
      });
      keepFx(rc2?.id ? await must('RC-002: post', `/cash/vouchers/${rc2.id}/post`, { method: 'POST' }) : null);
      const prDraft = await must('PR-001: create', '/returns/purchases', {
        method: 'POST',
        json: { originalInvoiceId: pi4.id, returnDate: day('12-22'), reason: 'expected numbers', lines: [{ originalLineId: pi4.lines[0].id, quantity: '10' }] },
      });
      const prPosted = prDraft?.id ? await must('PR-001: post', `/returns/purchases/${prDraft.id}/post`, { method: 'POST' }) : null;
      keepFx(prPosted);
      header('PR-001 (10 of 100)', prPosted, 1105.8, 135.8);
      const ft = await totals(fxEntries, usdLedger.code);
      const fxAccount = (code, debit, credit) => {
        const got = ft(code);
        check(`FX part, account ${code}: debit ${debit}, credit ${credit}`, near(got.debit, debit) && near(got.credit, credit), `got debit ${got.debit}, credit ${got.credit}`);
      };
      fxAccount('BANK', 7868.28, 0);
      fxAccount('1103', 7788.48, 7788.48);
      fxAccount('1104', 9700, 4850);
      fxAccount('1105', 1358, 135.8);
      fxAccount('2101', 1105.8, 11058);
      fxAccount('2103', 0, 956.48);
      fxAccount('4101', 0, 6832);
      fxAccount('4103', 0, 79.8);
      fxAccount('5101', 3880, 0);
      const c300Stock = await stock(companyId, branchId, c300.id);
      check('C-300: 50 units worth 4850 after the dollar purchase, sale and return', near(c300Stock.quantity, 50) && near(c300Stock.value, 4850), `quantity ${c300Stock.quantity}, value ${c300Stock.value}`);
      const gulfCard = await must('dollar customer card', `/parties/customers/summary/${gulf.id}`);
      check('dollar customer is settled to zero after the receipt', near(cardNet(gulfCard), 0), JSON.stringify(gulfCard)?.slice(0, 200));
      const deltaCard = await must('dollar supplier card', `/parties/suppliers/summary/${delta.id}`);
      check('dollar supplier owes 11058 - 1105.8 = 9952.2', near(cardNet(deltaCard), 9952.2), JSON.stringify(deltaCard)?.slice(0, 200));
    }
  }

  console.log('\nExpected-numbers scenario results:');
  for (const result of results) console.log(`  ${result.ok ? 'PASS' : 'FAIL'} ${result.name}`);
  if (results.some((result) => !result.ok)) process.exitCode = 1;
}

main()
  .catch((error) => { console.error(error); process.exitCode = 1; })
  .finally(async () => { await pool.end(); });
