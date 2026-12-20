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

import { resolveScenarioDay, runDay } from './lib/scenario-day.mjs';

const base = (process.env.KAYAN_API_BASE ?? 'http://127.0.0.1:3000/api/v1').replace(/\/$/, '');
const username = process.env.KAYAN_USERNAME ?? '';
const password = process.env.KAYAN_PASSWORD ?? '';
// The day every document is dated with is the company's own calendar day, not the UTC day: on a clock that is behind
// the shop's zone (a UTC CI runner, a PC left on UTC) the UTC day is still yesterday after local midnight, and a
// reversal dated today then falls outside an as-of of yesterday. The day and every window bound beside it come from
// one place - ./lib/scenario-day.mjs - and are filled from the program itself once the scenario is signed in, so the
// documents and the windows can never sit on different sides of midnight.
let today = runDay();
let yearStart = `${today.slice(0, 4)}-01-01`;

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

  // Ask the program for the day it is keeping: /reports/reconciliation-center answers with the company's own
  // calendar day when it is not given one. Every date this scenario writes and every report it reads uses that day.
  const scenario = await resolveScenarioDay(
    () => call('GET', '/reports/reconciliation-center', { token }).then((answer) => answer?.asOf),
  );
  today = scenario.day;
  yearStart = scenario.yearStart;
  record('company day', `${today} (${scenario.source === 'program' ? 'from the program' : 'run day, the program did not answer'})`);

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

  // ---- settling one firm against itself -------------------------------------------------
  // A firm the shop both sells to and buys from: after these documents it owes 50,000 more
  // than it did and we owe it 30,000 more than we did, and 30,000 is settled. Whatever the
  // books already held stays in the sum, so the check is on what this scenario adds.
  const pairBefore = await call('GET', `/parties/offsets/preview?customerId=${customer.id}&supplierId=${supplier.id}`, { token });
  const customerBefore = money(pairBefore.customerOpen);
  const supplierBefore = money(pairBefore.supplierOpen);

  const supplier2 = await call('POST', '/parties/suppliers', {
    token,
    body: { code: `SCN-S2-${stamp}`, nameEn: 'Stock supplier', nameAr: 'مورد المخزون' },
  });
  const stockItem = await call('POST', '/inventory/items', {
    token,
    body: { code: `SCN-SK-${stamp}`, nameEn: 'Settlement stock', nameAr: 'صنف المقاصة', unit: 'قطعة', isStockTracked: true, salePrice: '50', purchasePrice: '50' },
  });
  for (const [party, quantity] of [[supplier2.id, '1000'], [supplier.id, '600']]) {
    const invoice = await call('POST', '/purchases/invoices', {
      token,
      body: { invoiceDate: today, supplierId: party, warehouseId: warehouse.id, lines: [{ itemId: stockItem.id, quantity, unitPrice: '50', taxRate: '0' }] },
    });
    await call('POST', `/purchases/invoices/${invoice.id}/post`, { token });
  }
  const bigSale = await call('POST', '/sales/invoices', {
    token,
    body: { invoiceDate: today, customerId: customer.id, warehouseId: warehouse.id, lines: [{ itemId: stockItem.id, quantity: '1000', unitPrice: '50', taxRate: '0' }] },
  });
  await call('POST', `/sales/invoices/${bigSale.id}/post`, { token });

  const expectedCustomer = customerBefore + 50000;
  const expectedSupplier = supplierBefore + 30000;
  const expectedSettleable = Math.min(expectedCustomer, expectedSupplier);
  const pair = await call('GET', `/parties/offsets/preview?customerId=${customer.id}&supplierId=${supplier.id}`, { token });
  record('settlement: customer open / supplier open / available', `${fixed(pair.customerOpen)} / ${fixed(pair.supplierOpen)} / ${fixed(pair.settleable)}`);
  check(fixed(pair.customerOpen) === fixed(expectedCustomer), `the customer should owe ${fixed(expectedCustomer)}, the server says ${pair.customerOpen}`);
  check(fixed(pair.supplierOpen) === fixed(expectedSupplier), `we should owe the supplier ${fixed(expectedSupplier)}, the server says ${pair.supplierOpen}`);
  check(fixed(pair.settleable) === fixed(expectedSettleable), `the available amount should be ${fixed(expectedSettleable)}, the server says ${pair.settleable}`);
  check(Array.isArray(pair.customerDocuments) && pair.customerDocuments.length > 0, 'the preview did not list the open customer documents');
  check(Array.isArray(pair.supplierDocuments) && pair.supplierDocuments.length > 0, 'the preview did not list the open supplier documents');

  const recBefore = await call('GET', `/reports/receivables-reconciliation?asOf=${today}`, { token });
  const offsetReference = `REF-${stamp}`;
  const offsetNotes = 'مقاصة اختبار الجولة';
  const offset = await call('POST', '/parties/offsets', {
    token,
    body: {
      customerId: customer.id,
      supplierId: supplier.id,
      offsetDate: today,
      amount: '30000',
      reference: offsetReference,
      notes: offsetNotes,
    },
  });
  await call('POST', `/parties/offsets/${offset.id}/post`, { token });
  record('settlement posted', `${offset.offsetNumber} 30,000`);
  record('settlement reference / note', `${offsetReference} / ${offsetNotes}`);

  // The list the screen reads after posting: the document has to be on it, with the
  // reference the shop typed. An empty list here is what a person sees as "no
  // settlements yet" right after the program said it posted one.
  const offsetsList = await call('GET', '/parties/offsets', { token });
  const listedOffset = (offsetsList.items ?? []).find((row) => row.id === offset.id);
  record('settlement appears in the list after posting', listedOffset ? `${listedOffset.offsetNumber} ${listedOffset.status} ${listedOffset.reference ?? ''}` : 'missing');
  check(listedOffset !== undefined, 'the posted settlement is missing from GET /parties/offsets');
  check(listedOffset !== undefined && listedOffset.status === 'posted', `the listed settlement is ${listedOffset?.status}, not posted`);
  check(listedOffset !== undefined && listedOffset.reference === offsetReference, 'the listed settlement lost the reference that was typed');
  check(listedOffset !== undefined && listedOffset.offsetDate === today, `the listed settlement is dated ${listedOffset?.offsetDate}, not ${today}`);

  const statement = await call('GET', `/parties/customers/statement/${customer.id}?to=${today}`, { token });
  const offsetLine = (statement.rows ?? []).find((row) => row.type === 'PARTY_OFFSET');
  record('settlement line on the customer statement', offsetLine ? `${offsetLine.number} credit ${offsetLine.credit}` : 'missing');
  check(offsetLine !== undefined, 'the settlement does not appear on the customer statement');
  check(offsetLine !== undefined && fixed(offsetLine.credit) === '30000.0000', `the statement line should credit 30,000, it says ${offsetLine?.credit}`);
  record('customer statement closing balance', statement.closingBalance);
  check(
    fixed(statement.closingBalance) === fixed(expectedCustomer - 30000),
    `the statement should close at ${fixed(expectedCustomer - 30000)}, it closes at ${statement.closingBalance}`,
  );

  const supplierStatement = await call('GET', `/parties/suppliers/statement/${supplier.id}?to=${today}`, { token });
  record('supplier statement closing balance', supplierStatement.closingBalance);
  check(
    fixed(supplierStatement.closingBalance) === fixed(-(expectedSupplier - 30000)),
    `the supplier statement should close at ${fixed(-(expectedSupplier - 30000))}, it closes at ${supplierStatement.closingBalance}`,
  );

  // The statement carries the reference the shop wrote, not only the number the program
  // made up: the page has to name the paper the settlement was typed from.
  record('settlement reference on the customer statement', offsetLine?.description ?? 'missing');
  check(
    typeof offsetLine?.description === 'string' && offsetLine.description.includes(offsetReference),
    `the statement line should carry the reference ${offsetReference}, it says ${offsetLine?.description}`,
  );

  // A cancelled settlement: the list has to show it cancelled and the statement has to
  // carry the mirror, both read back from the server right after the call.
  const second = await call('POST', '/parties/offsets', {
    token,
    body: {
      customerId: customer.id,
      supplierId: supplier.id,
      offsetDate: today,
      amount: '1000',
      reference: `CANCEL-${stamp}`,
      notes: 'مقاصة هتتلغي',
    },
  });
  await call('POST', `/parties/offsets/${second.id}/post`, { token });
  await call('POST', `/parties/offsets/${second.id}/reverse`, { token, body: { reason: 'اختبار الإلغاء' } });
  const afterCancelList = await call('GET', '/parties/offsets', { token });
  const cancelled = (afterCancelList.items ?? []).find((row) => row.id === second.id);
  record('cancelled settlement in the list', cancelled ? `${cancelled.offsetNumber} ${cancelled.status}` : 'missing');
  check(cancelled !== undefined && cancelled.status === 'reversed', `the cancelled settlement is ${cancelled?.status ?? 'missing'} in the list`);
  const statementAfterCancel = await call('GET', `/parties/customers/statement/${customer.id}?to=${today}`, { token });
  const mirrorLine = (statementAfterCancel.rows ?? []).find((row) => row.type === 'PARTY_OFFSET_REVERSAL');
  record('cancellation line on the customer statement', mirrorLine ? `${mirrorLine.number} debit ${mirrorLine.debit}` : 'missing');
  check(mirrorLine !== undefined, 'the cancelled settlement left no mirror line on the statement');
  const summaryNow = await call('GET', `/parties/customers/summary/${customer.id}`, { token });
  record('customer card: settled / paid', `${summaryNow.totals.settled} / ${summaryNow.totals.paid}`);
  check(fixed(summaryNow.totals.settled) === '30000.0000', `the customer card should show 30000 settled (the cancelled one nets out), it shows ${summaryNow.totals.settled}`);
  const pt = statementAfterCancel.totals ?? {};
  record('statement period totals: invoiced / paid / settled / closing', `${pt.invoiced} / ${pt.paid} / ${pt.settled} / ${pt.closingBalance}`);
  check(fixed(pt.settled) === '30000.0000', `the statement should show 30000 settled, it shows ${pt.settled}`);
  check(fixed(pt.closingBalance) === fixed(statementAfterCancel.closingBalance), 'the statement totals disagree with the closing balance');
  record('customer statement closing balance after the cancellation', statementAfterCancel.closingBalance);
  check(
    fixed(statementAfterCancel.closingBalance) === fixed(expectedCustomer - 30000),
    `the cancellation should put the balance back to ${fixed(expectedCustomer - 30000)}, it is ${statementAfterCancel.closingBalance}`,
  );

  // A settlement is not an advance: the receivables reconciliation shows it as its own
  // line and leaves «advances held» exactly where it was.
  const recAfter = await call('GET', `/reports/receivables-reconciliation?asOf=${today}`, { token });
  const payAfter = await call('GET', `/reports/payables-reconciliation?asOf=${today}`, { token });
  record('receivables reconciliation: advances before / after / settlements', `${recBefore.advances} / ${recAfter.advances} / ${recAfter.settlements}`);
  check(fixed(recAfter.advances) === fixed(recBefore.advances), `a settlement moved «advances held» from ${recBefore.advances} to ${recAfter.advances}`);
  check(fixed(money(recAfter.settlements) - money(recBefore.settlements)) === '30000.0000', `the settlements line should grow by 30000, it went from ${recBefore.settlements} to ${recAfter.settlements}`);
  check(fixed(recAfter.unexplained) === '0.0000', `receivables unexplained should stay zero, it is ${recAfter.unexplained}`);
  record('payables reconciliation: advances / settlements', `${payAfter.advances} / ${payAfter.settlements}`);
  check(fixed(payAfter.unexplained) === '0.0000', `payables unexplained should stay zero, it is ${payAfter.unexplained}`);

  const afterTrial = await call('GET', `/reports/trial-balance?from=${yearStart}&to=${today}`, { token });
  record('trial balance after the settlement: difference', afterTrial.totals.difference);
  check(fixed(afterTrial.totals.difference) === '0.0000', `the trial balance stopped balancing after the settlement: ${afterTrial.totals.difference}`);

  const center = await call('GET', `/reports/reconciliation-center?asOf=${today}`, { token });
  for (const section of center.sections ?? []) {
    // A section can be unmatched while its difference reads 0.0000: the stock
    // section also compares the balance with the movements that built it. Print
    // that second figure and the reason, so a failure names what moved apart.
    const gap = section.details?.movementGap ?? '';
    record(`reconciliation ${section.key}`, `${section.status} difference ${section.difference ?? ''} movementGap ${gap}`.trim());
    check(
      section.status === 'matched',
      `reconciliation ${section.key} reports ${section.status} (difference ${section.difference}, movementGap ${gap})` +
        (section.reason ? ` — ${section.reason}` : ''),
    );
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
