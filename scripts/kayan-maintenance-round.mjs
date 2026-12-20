#!/usr/bin/env node
/**
 * The maintenance round, over HTTP, against an installed program.
 *
 * This is the proof that the add-on does its accounting on the program a
 * customer would actually run: a workshop buys a spare part, an order takes one
 * out of the store, the customer is invoiced for the part and the visit, and
 * every figure is read back from the program - the invoice's own totals, the
 * stock on the shelf, and the profit and loss account.
 *
 *   KAYAN_API_BASE=http://127.0.0.1:3000/api/v1 KAYAN_USERNAME=... KAYAN_PASSWORD=... \
 *     node scripts/kayan-maintenance-round.mjs
 *
 * The add-on itself is installed and activated by the caller, because activating
 * an add-on needs a key the supplier signs. This script starts from a company
 * with the add-on already enabled.
 *
 * Every figure below is computed here, independently of the program, and every
 * one is asserted: a wrong number fails the round instead of being printed.
 */
import { resolveScenarioDay } from './lib/scenario-day.mjs';

const base = (process.env.KAYAN_API_BASE ?? 'http://127.0.0.1:3000/api/v1').replace(/\/$/, '');
const username = process.env.KAYAN_USERNAME ?? 'admin';
const password = process.env.KAYAN_PASSWORD ?? '';

const TAX = 14;
const failures = [];
const lines = [];

function record(label, value) {
  lines.push(`${label}: ${value}`);
}

function expect(label, actual, wanted) {
  const ok = `${actual}` === `${wanted}`;
  if (!ok) failures.push(`${label}: expected ${wanted}, got ${actual}`);
  record(label, `${actual}${ok ? '' : ` (expected ${wanted})`}`);
}

function money(value) {
  return Number(value ?? 0).toFixed(4);
}

async function call(method, path, { token, body } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  if (!response.ok) {
    const message = parsed && parsed.message ? parsed.message : text;
    throw new Error(`${method} ${path} answered ${response.status}: ${message}`);
  }
  return parsed;
}

function rowsOf(answer) {
  if (Array.isArray(answer)) return answer;
  return answer?.items ?? answer?.data ?? [];
}

async function main() {
  const login = await call('POST', '/auth/login', { body: { username, password } });
  const token = login.accessToken;
  if (!token) throw new Error('login did not return an access token');
  const me = await call('GET', '/auth/me', { token });
  const companyId = me?.user?.companyId;
  if (!companyId) throw new Error('the signed-in administrator has no company');
  record('signed in', `${username} in company ${companyId.slice(0, 8)}…`);

  const plugins = rowsOf(await call('GET', '/plugins', { token }));
  if (!plugins.some((plugin) => `${plugin.id}` === 'maintenance')) {
    throw new Error('the maintenance add-on is not installed on this program');
  }

  const warehouses = rowsOf(await call('GET', '/inventory/warehouses', { token }));
  const warehouse = warehouses.find((row) => row.isDefault) ?? warehouses[0];
  if (!warehouse) throw new Error('the program reports no warehouse');

  const stamp = Date.now().toString().slice(-6);
  const item = await call('POST', '/inventory/items', {
    token,
    body: {
      code: `MNT-${stamp}`,
      nameEn: 'Compressor',
      nameAr: 'كباس ثلاجة',
      unit: 'قطعة',
      isStockTracked: true,
      salePrice: '300',
      purchasePrice: '250',
    },
  });
  const customer = await call('POST', '/parties/customers', {
    token,
    body: { code: `MNT-C-${stamp}`, nameEn: 'Workshop buyer', nameAr: 'عميل الصيانة', creditLimit: '1000000' },
  });
  const supplier = await call('POST', '/parties/suppliers', {
    token,
    body: { code: `MNT-S-${stamp}`, nameEn: 'Parts supplier', nameAr: 'مورد قطع' },
  });
  record('item and parties created', `${item.code} / ${customer.code}`);

  // The day the documents are dated with and the day the report windows are
  // read with are the same one: the program's own calendar day when it answers
  // with one, the run's day otherwise. Two clocks here split at midnight and the
  // scenario's own documents fall outside its own windows.
  const scenario = await resolveScenarioDay(
    () => call('GET', '/reports/reconciliation-center', { token }).then((answer) => answer?.asOf),
  );
  const today = scenario.day;
  const yearStart = scenario.yearStart;
  record('scenario day', `${today} (${scenario.source === 'program' ? 'from the program' : 'run day, the program did not answer'})`);
  const before = await call('GET', `/reports/profit-and-loss?from=${yearStart}&to=${today}`, { token });
  const revenueBefore = Number(before.totals.revenue ?? 0);
  const expensesBefore = Number(before.totals.expenses ?? 0);
  const netBefore = Number(before.totals.netProfit ?? 0);

  // Ten compressors at 250: the shelf now holds what the valuation will price.
  const purchase = await call('POST', '/purchases/invoices', {
    token,
    body: {
      invoiceDate: today,
      supplierId: supplier.id,
      warehouseId: warehouse.id,
      lines: [{ itemId: item.id, quantity: '10', unitPrice: '250', taxRate: '14' }],
    },
  });
  await call('POST', `/purchases/invoices/${purchase.id}/post`, { token });
  record('purchased', '10 × 250');

  async function shelf() {
    const stock = rowsOf(await call('GET', '/inventory/stock', { token }));
    const row = stock.find((entry) => `${entry.itemId}` === `${item.id}`);
    return row ? Number(row.quantity ?? 0) : null;
  }

  const shelfBefore = await shelf();
  if (shelfBefore === null) throw new Error('the shelf balance of the bought item was not readable');
  expect('stock on the shelf before the order', shelfBefore.toFixed(4), '10.0000');

  // ── the maintenance order ────────────────────────────────────────────────
  const order = (await call('POST', '/plugins/maintenance/orders', {
    token,
    body: {
      customerId: customer.id,
      deviceName: 'ثلاجة عرض',
      serial: `SN-${stamp}`,
      fault: 'مش بتبرد',
      technicianName: 'فني الجولة',
      orderDate: today,
      taxRate: TAX,
    },
  })).item;
  record('order', order.number);

  await call('POST', '/plugins/maintenance/orders/parts', {
    token,
    body: { number: order.number, itemId: item.id, quantity: '1', unitPrice: '300' },
  });
  await call('POST', '/plugins/maintenance/orders/service-lines', {
    token,
    body: { number: order.number, kind: 'INSPECTION', description: 'رسوم كشف', amount: '150' },
  });
  await call('POST', '/plugins/maintenance/orders/service-lines', {
    token,
    body: { number: order.number, kind: 'LABOR', description: 'أجرة صيانة', amount: '150' },
  });
  await call('POST', '/plugins/maintenance/orders/service-lines', {
    token,
    body: { number: order.number, kind: 'DISCOUNT', description: 'خصم', amount: '50' },
  });

  const issued = (await call('POST', '/plugins/maintenance/orders/issue-parts', {
    token,
    body: { number: order.number },
  })).item;
  // The part left the shelf at the program's own valuation: 250, not 300.
  expect('parts cost taken from the shelf', money(issued.partsCost), '250.0000');
  expect('the value went to work in progress', issued.reclassStatus, 'posted');
  const shelfAfterIssue = await shelf();
  expect('stock on the shelf after issuing one part', shelfAfterIssue.toFixed(4), '9.0000');

  // ── issuing twice must not move the goods twice ──────────────────────────
  // The first issue succeeded; asking again finds nothing left to issue and
  // refuses, so the shelf cannot lose a second part to a retry.
  let secondIssueRefused = false;
  try {
    await call('POST', '/plugins/maintenance/orders/issue-parts', { token, body: { number: order.number } });
  } catch {
    secondIssueRefused = true;
  }
  expect('a repeated issue is refused', secondIssueRefused, true);
  const shelfAfterSecondIssue = await shelf();
  expect('stock on the shelf after a repeated issue', shelfAfterSecondIssue.toFixed(4), '9.0000');

  // ── the invoice ──────────────────────────────────────────────────────────
  const invoice = (await call('POST', '/plugins/maintenance/orders/invoice', {
    token,
    body: { number: order.number },
  })).item;
  expect('the invoice posted', invoice.status, 'posted');
  // 300 of parts + 150 visit + 150 labour − 50 discount = 550; 14% = 77.
  expect('invoice number', `${invoice.invoiceNumber}`.length > 0, true);
  expect('invoice subtotal', money(invoice.subTotal), '550.0000');
  expect('invoice tax', money(invoice.taxAmount), '77.0000');
  expect('invoice total', money(invoice.totalAmount), '627.0000');
  expect('the work in progress moved to cost', invoice.costJournalStatus, 'posted');

  // ── what the program's own books say ─────────────────────────────────────
  const after = await call('GET', `/reports/profit-and-loss?from=${yearStart}&to=${today}`, { token });
  const revenueDelta = Number(after.totals.revenue ?? 0) - revenueBefore;
  const expensesDelta = Number(after.totals.expenses ?? 0) - expensesBefore;
  const netDelta = Number(after.totals.netProfit ?? 0) - netBefore;
  // The invoice's revenue lands in the program's own profit and loss account,
  // and the parts' cost lands in it as an expense: the add-on's report and the
  // program's books tell one story.
  expect('revenue added to the profit and loss account', money(revenueDelta), '550.0000');
  expect('cost added to the profit and loss account', money(expensesDelta), '250.0000');
  expect('net profit added to the profit and loss account', money(netDelta), '300.0000');

  const report = rowsOf(await call('GET', '/plugins/maintenance/reports/order-profit', { token }));
  const row = report.find((entry) => `${entry.number}` === `${order.number}`);
  if (!row) throw new Error('the order is missing from the profitability report');
  expect('order profit in the report', money(row.profit), '300.0000');
  expect('order parts cost in the report', money(row.partsCost), '250.0000');

  // ── invoicing twice must not raise a second invoice ──────────────────────
  let secondInvoiceRefusal = '';
  try {
    await call('POST', '/plugins/maintenance/orders/invoice', { token, body: { number: order.number } });
  } catch (error) {
    secondInvoiceRefusal = `${error.message}`;
  }
  expect('a repeated invoice is refused', secondInvoiceRefusal.length > 0, true);
  expect('the refusal names the invoice that already exists', secondInvoiceRefusal.includes('فاتورة'), true);
  // The program's own list is the proof that only one invoice exists: the
  // invoice's number appears on exactly one row, whatever shape the row has.
  const listed = rowsOf(await call('GET', '/sales/invoices?page=1&pageSize=200', { token }));
  const carrying = listed.filter((row) => JSON.stringify(row).includes(invoice.invoiceNumber));
  expect('invoices carrying this number', carrying.length, 1);

  const delivered = (await call('POST', '/plugins/maintenance/orders/status', {
    token,
    body: { number: order.number, status: 'DELIVERED' },
  })).item;
  expect('order state after delivery', delivered.status, 'DELIVERED');

  const history = rowsOf(await call('GET', '/plugins/maintenance/devices/history', { token }));
  expect(
    'the device card carries the order',
    history.some((entry) => `${entry.number}` === `${order.number}`),
    true,
  );
}

main()
  .then(() => {
    console.log(lines.join('\n'));
    if (failures.length > 0) {
      console.log(`\nFAILED (${failures.length}):`);
      for (const failure of failures) console.log(`  - ${failure}`);
      process.exit(1);
    }
    console.log('\nthe maintenance round passed: order, parts at cost, invoice, profit and stock all agree');
  })
  .catch((error) => {
    console.log(lines.join('\n'));
    console.error(`\nFAILED: ${error.message}`);
    process.exit(1);
  });
