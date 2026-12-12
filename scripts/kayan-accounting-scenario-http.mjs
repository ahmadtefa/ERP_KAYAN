#!/usr/bin/env node
/**
 * The full accounting scenario, driven over HTTP against a running KAYAN/Almarwa server.
 *
 * The sibling spec (backend/src/acceptance/full-accounting-scenario.postgres.spec.ts) calls the
 * production services directly. This script does the same work through the API the installed
 * program serves, so the numbers can be checked on the installed copy and not only in the test
 * process: it buys goods, sells some, cancels that sale, sells again, then reads the trial
 * balance, the profit and loss, the balance sheet, the stock valuation and the reconciliation
 * centre.
 *
 * What is asserted:
 *   - the figures the app reports are internally consistent (debits = credits, assets =
 *     liabilities + equity, ledger inventory = stock valuation, reconciliation all matched);
 *   - the stock after the four documents is the quantity and value worked out by hand
 *     (buy 100 at 50, sell 40, cancel, sell 30 -> 70 on hand worth 3,500);
 *   - revenue in the ledger is the revenue on the posted sales invoice.
 *
 * Usage:
 *   KAYAN_API_BASE=http://127.0.0.1:3000/api/v1 KAYAN_USERNAME=... KAYAN_PASSWORD=... \
 *     node scripts/kayan-accounting-scenario-http.mjs
 *
 * Exit code 0 means every check passed; anything else is a failure with the reason printed.
 */

const base = (process.env.KAYAN_API_BASE ?? 'http://127.0.0.1:3000/api/v1').replace(/\/$/, '');
const username = process.env.KAYAN_USERNAME ?? '';
const password = process.env.KAYAN_PASSWORD ?? '';
const today = new Date().toISOString().slice(0, 10);
const yearStart = `${today.slice(0, 4)}-01-01`;

const failures = [];
const figures = {};

function record(label, value) {
  figures[label] = value;
  console.log(`  ${label.padEnd(42)} ${value}`);
}

function check(condition, message) {
  if (condition) return;
  failures.push(message);
  console.log(`  FAIL: ${message}`);
}

const money = (value) => Number(String(value ?? '0').replace(/,/g, ''));
const fixed = (value) => (Math.round(money(value) * 10000) / 10000).toFixed(4);

async function call(method, path, { token, body, expect = [200, 201] } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  if (!expect.includes(response.status)) {
    const detail = typeof parsed === 'string' ? parsed : JSON.stringify(parsed);
    throw new Error(`${method} ${path} answered ${response.status}: ${String(detail).slice(0, 600)}`);
  }
  return parsed;
}

async function main() {
  if (!username || !password) {
    throw new Error('KAYAN_USERNAME and KAYAN_PASSWORD are required');
  }

  const login = await call('POST', '/auth/login', { body: { username, password } });
  const token = login.accessToken;
  if (!token) throw new Error('login did not return an access token');
  record('logged in as', username);

  const warehouses = await call('GET', '/inventory/warehouses', { token });
  const warehouseList = Array.isArray(warehouses) ? warehouses : (warehouses.items ?? warehouses.data ?? []);
  const warehouse = warehouseList.find((row) => row.isDefault) ?? warehouseList[0];
  if (!warehouse) throw new Error('the server reports no warehouse to receive goods');
  record('warehouse', `${warehouse.code ?? ''} ${warehouse.nameAr ?? warehouse.nameEn ?? ''}`.trim());

  const stamp = Date.now().toString().slice(-6);
  const item = await call('POST', '/inventory/items', {
    token,
    body: {
      code: `SCN-${stamp}`,
      nameEn: 'Scenario item',
      nameAr: 'صنف الجولة',
      unit: 'قطعة',
      isStockTracked: true,
      salePrice: '80',
      purchasePrice: '50',
    },
  });
  const itemId = item.id;
  record('item created', `${item.code} (${itemId.slice(0, 8)}…)`);

  const customer = await call('POST', '/parties/customers', {
    token,
    body: { code: `SCN-C-${stamp}`, nameEn: 'Scenario buyer', nameAr: 'عميل الجولة', creditLimit: '1000000' },
  });
  const supplier = await call('POST', '/parties/suppliers', {
    token,
    body: { code: `SCN-S-${stamp}`, nameEn: 'Scenario supplier', nameAr: 'مورد الجولة' },
  });
  record('parties created', 'customer + supplier');

  // The books may already hold other work (this script is also run against a shop that has
  // been used), so revenue is checked as the change this scenario makes, not as a total.
  const before = await call('GET', `/reports/profit-and-loss?from=${yearStart}&to=${today}`, { token });
  const revenueBefore = money(before.totals.revenue);

  const purchase = await call('POST', '/purchases/invoices', {
    token,
    body: {
      invoiceDate: today,
      supplierId: supplier.id,
      warehouseId: warehouse.id,
      lines: [{ itemId, quantity: '100', unitPrice: '50', taxRate: '14' }],
    },
  });
  await call('POST', `/purchases/invoices/${purchase.id}/post`, { token });
  record('purchase posted', `${purchase.invoiceNumber ?? purchase.id.slice(0, 8)} 100 × 50`);

  // What the goods cost is the purchase invoice's own net, so the stock check holds whether or
  // not the company's prices are configured as tax-inclusive.
  const purchasePosted = await call('GET', `/purchases/invoices/${purchase.id}`, { token });
  const unitCost = money(purchasePosted.subTotal) / 100;
  record('purchase net / cost per unit', `${fixed(purchasePosted.subTotal)} / ${fixed(unitCost)}`);

  const firstSale = await call('POST', '/sales/invoices', {
    token,
    body: {
      invoiceDate: today,
      customerId: customer.id,
      warehouseId: warehouse.id,
      lines: [{ itemId, quantity: '40', unitPrice: '80', taxRate: '14' }],
    },
  });
  await call('POST', `/sales/invoices/${firstSale.id}/post`, { token });
  record('sale posted', `${firstSale.invoiceNumber ?? firstSale.id.slice(0, 8)} 40 × 80`);

  await call('POST', `/sales/invoices/${firstSale.id}/reverse`, { token });
  record('sale cancelled', firstSale.invoiceNumber ?? firstSale.id.slice(0, 8));

  const secondSale = await call('POST', '/sales/invoices', {
    token,
    body: {
      invoiceDate: today,
      customerId: customer.id,
      warehouseId: warehouse.id,
      lines: [{ itemId, quantity: '30', unitPrice: '80', taxRate: '14' }],
    },
  });
  await call('POST', `/sales/invoices/${secondSale.id}/post`, { token });
  const posted = await call('GET', `/sales/invoices/${secondSale.id}`, { token });
  record('second sale posted', `${secondSale.invoiceNumber ?? secondSale.id.slice(0, 8)} 30 × 80`);
  record('second sale net / tax / total', `${fixed(posted.subTotal)} / ${fixed(posted.taxAmount)} / ${fixed(posted.totalAmount)}`);

  const trial = await call('GET', `/reports/trial-balance?from=${yearStart}&to=${today}`, { token });
  record('trial balance debit', trial.totals.debit);
  record('trial balance credit', trial.totals.credit);
  record('trial balance difference', trial.totals.difference);
  check(fixed(trial.totals.difference) === '0.0000', `trial balance does not balance: difference ${trial.totals.difference}`);
  check(fixed(trial.totals.debit) === fixed(trial.totals.credit), 'trial balance debits and credits differ');

  const pnl = await call('GET', `/reports/profit-and-loss?from=${yearStart}&to=${today}`, { token });
  record('profit and loss: revenue', pnl.totals.revenue);
  record('profit and loss: expenses', pnl.totals.expenses);
  record('profit and loss: net', pnl.totals.netProfit);
  const revenueAdded = Math.round((money(pnl.totals.revenue) - revenueBefore) * 10000) / 10000;
  record('revenue this scenario added', revenueAdded.toFixed(4));
  check(
    revenueAdded.toFixed(4) === fixed(posted.subTotal),
    `the scenario added ${revenueAdded.toFixed(4)} of revenue but its posted invoice is ${fixed(posted.subTotal)}: the cancelled sale should add nothing and the second sale all of it`,
  );

  const sheet = await call('GET', `/reports/balance-sheet?asOf=${today}`, { token });
  record('balance sheet: assets', sheet.totals.assets);
  record('balance sheet: liabilities', sheet.totals.liabilities);
  record('balance sheet: equity', sheet.totals.equity);
  record('balance sheet: difference', sheet.totals.difference);
  check(sheet.isBalanced === true, `balance sheet does not balance: difference ${sheet.totals.difference}`);

  const valuation = await call('GET', '/inventory/reports/valuation', { token });
  const rows = Array.isArray(valuation) ? valuation : (valuation.rows ?? valuation.items ?? []);
  const mine = rows.filter((row) => row.itemId === itemId || row.itemCode === item.code);
  const quantity = mine.reduce((sum, row) => sum + money(row.quantity), 0);
  const value = mine.reduce((sum, row) => sum + money(row.value ?? row.totalValue ?? row.stockValue), 0);
  record('stock on hand (quantity)', quantity.toFixed(4));
  record('stock on hand (value)', value.toFixed(4));
  const expectedValue = Math.round(70 * unitCost * 10000) / 10000;
  record('stock value expected (70 × cost)', expectedValue.toFixed(4));
  check(quantity.toFixed(4) === '70.0000', `stock should be 70 after buying 100 and selling 30, found ${quantity}`);
  check(value.toFixed(4) === expectedValue.toFixed(4), `stock value should be ${expectedValue.toFixed(4)} at the purchase cost, found ${value}`);

  const center = await call('GET', `/reports/reconciliation-center?asOf=${today}`, { token });
  for (const section of center.sections ?? []) {
    record(`reconciliation ${section.key}`, `${section.status} ${section.difference ?? ''}`.trim());
    check(section.status === 'matched', `reconciliation ${section.key} reports ${section.status} (difference ${section.difference})`);
  }

  console.log('\n  figures:');
  console.log(JSON.stringify(figures, null, 2));

  if (failures.length) {
    console.log(`\n  ${failures.length} check(s) failed:`);
    for (const failure of failures) console.log(`   - ${failure}`);
    process.exitCode = 1;
    return;
  }
  console.log('\n  every check passed.');
}

main().catch((error) => {
  console.error(`\n  the scenario could not finish: ${error.message}`);
  process.exitCode = 1;
});
