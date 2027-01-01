#!/usr/bin/env node
/**
 * The advanced-manufacturing round, over HTTP, against an installed program.
 *
 * This is the proof that the add-on keeps its own books on the program a
 * customer would actually run: a workshop buys two components, a production
 * order takes part of them out of the store, receives the finished goods under
 * a lot that names the order, closes with an actual cost, and the goods are
 * sold. Every figure is read back from the program - the shelf, the lot card,
 * the order's own cost, the profit and loss account and the trial balance.
 *
 *   KAYAN_API_BASE=http://127.0.0.1:3000/api/v1 KAYAN_USERNAME=... KAYAN_PASSWORD=... \
 *     node scripts/kayan-manufacturing-pro-round.mjs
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
  // Reports answer under different names: a list under items, a table under
  // rows. Reading only one of them made an empty report look like a balance.
  return answer?.items ?? answer?.data ?? answer?.rows ?? answer?.lines ?? [];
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
  if (!plugins.some((plugin) => `${plugin.id}` === 'manufacturing-pro')) {
    throw new Error('the advanced-manufacturing add-on is not installed on this program');
  }
  const active = plugins.find((plugin) => `${plugin.id}` === 'manufacturing-pro');
  expect('the advanced-manufacturing add-on is on for this company', active.enabled !== false, true);

  const warehouses = rowsOf(await call('GET', '/inventory/warehouses', { token }));
  const warehouse = warehouses.find((row) => row.isDefault) ?? warehouses[0];
  if (!warehouse) throw new Error('the program reports no warehouse');

  const stamp = Date.now().toString().slice(-6);
  const componentA = await call('POST', '/inventory/items', {
    token,
    body: {
      code: `MPA-${stamp}`,
      nameEn: 'Steel sheet',
      nameAr: 'لوح صاج',
      unit: 'قطعة',
      isStockTracked: true,
      purchasePrice: '100',
    },
  });
  const componentB = await call('POST', '/inventory/items', {
    token,
    body: {
      code: `MPB-${stamp}`,
      nameEn: 'Bolt set',
      nameAr: 'طقم مسامير',
      unit: 'قطعة',
      isStockTracked: true,
      purchasePrice: '50',
    },
  });
  // The finished item is tracked by lot, so receiving it must go through a lot
  // that names the order - the reason the core grew its lot source fields.
  const created = await call('POST', '/inventory/items', {
    token,
    body: {
      code: `MPF-${stamp}`,
      nameEn: 'Machine frame',
      nameAr: 'هيكل ماكينة',
      unit: 'قطعة',
      isStockTracked: true,
      requiresBatch: true,
      salePrice: '300',
      purchasePrice: '200',
    },
  });
  const finished = created.item ?? created;
  // The lot path below only runs for an item the program tracks by batch. The
  // card is where a shop turns that on, so the round turns it on the same way a
  // person does - on the create call the card sends - and then reads the flag
  // back from the program instead of trusting what it asked for.
  const tracked = await call('GET', `/inventory/items/${finished.id}`, { token });
  const trackedByBatch = (tracked.item ?? tracked).requiresBatch === true;
  record('the finished item is tracked by lot', trackedByBatch);
  if (!trackedByBatch) throw new Error('the finished item could not be made lot-tracked, so the lot path cannot be proved');
  const customer = await call('POST', '/parties/customers', {
    token,
    body: { code: `MP-C-${stamp}`, nameEn: 'Frame buyer', nameAr: 'عميل الهياكل', creditLimit: '1000000' },
  });
  const supplier = await call('POST', '/parties/suppliers', {
    token,
    body: { code: `MP-S-${stamp}`, nameEn: 'Raw material supplier', nameAr: 'مورد خامات' },
  });
  record('items and parties created', `${finished.code} / ${customer.code}`);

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

  // Ten of each component: 100 and 50 apiece, which is what the order will take.
  const purchase = await call('POST', '/purchases/invoices', {
    token,
    body: {
      invoiceDate: today,
      supplierId: supplier.id,
      warehouseId: warehouse.id,
      lines: [
        { itemId: componentA.id, quantity: '10', unitPrice: '100', taxRate: `${TAX}` },
        { itemId: componentB.id, quantity: '10', unitPrice: '50', taxRate: `${TAX}` },
      ],
    },
  });
  await call('POST', `/purchases/invoices/${purchase.id}/post`, { token });
  record('purchased', '10 × 100 + 10 × 50');

  async function shelf(itemId) {
    const stock = rowsOf(await call('GET', '/inventory/stock', { token }));
    const row = stock.find((entry) => `${entry.itemId}` === `${itemId}`);
    return row ? Number(row.quantity ?? 0) : null;
  }

  const aBefore = await shelf(componentA.id);
  const bBefore = await shelf(componentB.id);
  if (aBefore === null || bBefore === null) throw new Error('the shelf balance of a bought component was not readable');
  expect('component A on the shelf', aBefore.toFixed(4), '10.0000');
  expect('component B on the shelf', bBefore.toFixed(4), '10.0000');

  // ── the recipe: one frame is one sheet and two bolt sets ─────────────────
  await call('POST', '/plugins/manufacturing-pro/boms', {
    token,
    body: { code: `BOM-${stamp}`, itemId: finished.id, outputQty: '1' },
  });
  await call('POST', '/plugins/manufacturing-pro/boms/lines', {
    token,
    body: { bomCode: `BOM-${stamp}`, componentItemId: componentA.id, qtyPerUnit: '1', scrapPercent: '0' },
  });
  await call('POST', '/plugins/manufacturing-pro/boms/lines', {
    token,
    body: { bomCode: `BOM-${stamp}`, componentItemId: componentB.id, qtyPerUnit: '2', scrapPercent: '0' },
  });
  record('recipe', `BOM-${stamp}: 1 × A + 2 × B → 1 frame`);

  // ── the production order ─────────────────────────────────────────────────
  const order = (await call('POST', '/plugins/manufacturing-pro/orders', {
    token,
    body: {
      bomCode: `BOM-${stamp}`,
      plannedQty: '4',
      plannedStart: today,
      plannedEnd: today,
      warehouseCode: warehouse.code,
    },
  })).item;
  record('production order', order.number);
  expect('order planned quantity', money(order.plannedQty), '4.0000');

  const started = (await call('POST', '/plugins/manufacturing-pro/orders/start', {
    token,
    body: { number: order.number },
  })).item;
  expect('order state after start', started.status, 'RUNNING');

  const components = rowsOf(await call('GET', `/plugins/manufacturing-pro/orders/components?number=${order.number}`, { token }));
  const requiredA = components.find((row) => `${row.itemId}` === `${componentA.id}`);
  const requiredB = components.find((row) => `${row.itemId}` === `${componentB.id}`);
  if (!requiredA || !requiredB) throw new Error('the order does not list both components');
  expect('component A required by the order', money(requiredA.required), '4.0000');
  expect('component B required by the order', money(requiredB.required), '8.0000');

  // ── a partial issue, then the rest ───────────────────────────────────────
  const firstIssue = (await call('POST', '/plugins/manufacturing-pro/orders/issue', {
    token,
    body: { number: order.number, itemId: componentA.id, quantity: '1', issueDate: today },
  })).item;
  record('first partial issue', JSON.stringify(firstIssue).slice(0, 160));
  expect('component A on the shelf after a partial issue', (await shelf(componentA.id)).toFixed(4), '9.0000');

  await call('POST', '/plugins/manufacturing-pro/orders/issue', {
    token,
    body: { number: order.number, itemId: componentA.id, quantity: '3', issueDate: today },
  });
  await call('POST', '/plugins/manufacturing-pro/orders/issue', {
    token,
    body: { number: order.number, itemId: componentB.id, quantity: '8', issueDate: today },
  });
  expect('component A on the shelf after issuing all of it', (await shelf(componentA.id)).toFixed(4), '6.0000');
  expect('component B on the shelf after issuing all of it', (await shelf(componentB.id)).toFixed(4), '2.0000');

  // ── the workshop's finished-goods store ──────────────────────────────────
  // The receipt needs to know which store the finished frames land in, and the
  // add-on refuses to guess: the workshop names it once on the settings screen.
  // The round names the branch's store the same way, before it receives.
  await call('POST', '/plugins/manufacturing-pro/settings', {
    token,
    body: { finishedWarehouse: warehouse.code },
  });
  record('finished-goods store named in the workshop settings', warehouse.code);

  // ── receiving the goods under a lot that names the order ─────────────────
  const receipt = (await call('POST', '/plugins/manufacturing-pro/orders/receipt', {
    token,
    body: { number: order.number, goodQty: '4', scrapQty: '0', receivedOn: today },
  })).item;
  expect('received good quantity', money(receipt.goodQty), '4.0000');
  expect('the receipt made a lot', `${receipt.lotNumber ?? ''}`.length > 0, true);
  // 4 × 100 + 8 × 50 = 800 over four frames: 200 each, which is the shelf's cost.
  expect('unit cost of a received frame', money(receipt.unitCost), '200.0000');
  expect('frames on the shelf', (await shelf(finished.id)).toFixed(4), '4.0000');

  if (trackedByBatch) {
    const batches = rowsOf(await call('GET', `/inventory/batches?itemId=${finished.id}&pageSize=50`, { token }));
    const lot = batches.find((row) => `${row.batchNumber ?? row.number}` === `${receipt.lotNumber}`);
    if (!lot) throw new Error(`the lot ${receipt.lotNumber} is missing from the program's own lot list`);
    expect('the lot card names the production order', `${lot.sourceNumber}`, `${order.number}`);
    expect('the lot card says where it came from', `${lot.sourceType ?? lot.source}`, 'PRODUCTION_ORDER');
  } else {
    record('the lot card is not exercised here', 'the program has no screen or route that turns batch tracking on for an item, so this round cannot create a lot-tracked finished item');
  }

  // ── closing the order: the actual cost is what the components cost ───────
  const closed = (await call('POST', '/plugins/manufacturing-pro/orders/close', {
    token,
    body: { number: order.number },
  })).item;
  expect('order state after close', closed.status, 'CLOSED');
  expect('actual cost of the order', money(closed.actualCost), '800.0000');

  const costRows = rowsOf(await call('GET', '/plugins/manufacturing-pro/reports/item-cost', { token }));
  const costRow = costRows.find((row) => `${row.itemId ?? row.itemCode}` === `${finished.id}` || `${row.itemCode}` === `${finished.code}`);
  if (costRow) {
    record('item cost report row', JSON.stringify(costRow).slice(0, 200));
    expect('item cost report actual unit cost', money(costRow.actualUnitCost ?? costRow.actual), '200.0000');
  }

  // ── selling the frames ───────────────────────────────────────────────────
  const sale = await call('POST', '/sales/invoices', {
    token,
    body: {
      invoiceDate: today,
      customerId: customer.id,
      warehouseId: warehouse.id,
      lines: [{ itemId: finished.id, quantity: '4', unitPrice: '300', taxRate: `${TAX}` }],
    },
  });
  await call('POST', `/sales/invoices/${sale.id}/post`, { token });
  const posted = await call('GET', `/sales/invoices/${sale.id}`, { token });
  const invoice = posted.item ?? posted;
  if (invoice.subTotal === undefined && invoice.subtotal === undefined && invoice.totalAmount === undefined) {
    record('the invoice could not be read back', JSON.stringify(invoice).slice(0, 200));
  }
  expect('invoice subtotal', money(invoice.subTotal ?? invoice.subtotal), '1200.0000');
  expect('invoice tax', money(invoice.taxAmount ?? invoice.tax), '168.0000');
  expect('invoice total', money(invoice.totalAmount ?? invoice.total), '1368.0000');
  expect('frames on the shelf after the sale', (await shelf(finished.id)).toFixed(4), '0.0000');

  // ── what the program's own books say ─────────────────────────────────────
  const after = await call('GET', `/reports/profit-and-loss?from=${yearStart}&to=${today}`, { token });
  const revenueDelta = Number(after.totals.revenue ?? 0) - revenueBefore;
  const expensesDelta = Number(after.totals.expenses ?? 0) - expensesBefore;
  const netDelta = Number(after.totals.netProfit ?? 0) - netBefore;
  expect('revenue added to the profit and loss account', money(revenueDelta), '1200.0000');
  // The frames left the shelf at 200 each, so the sale's cost is 800.
  expect('cost added to the profit and loss account', money(expensesDelta), '800.0000');
  expect('net profit added to the profit and loss account', money(netDelta), '400.0000');

  const trial = await call('GET', `/reports/trial-balance?from=${yearStart}&to=${today}`, { token });
  const rows = rowsOf(trial);
  const debit = rows.reduce((total, row) => total + Number(row.debit ?? row.totalDebit ?? row.closingDebit ?? 0), 0);
  const credit = rows.reduce((total, row) => total + Number(row.credit ?? row.totalCredit ?? row.closingCredit ?? 0), 0);
  record('trial balance', `${rows.length} rows, ${money(debit)} / ${money(credit)}`);
  // An empty trial balance balances at zero and proves nothing: the rows have to
  // be there, and the two sides have to be the same number.
  expect('the trial balance has rows', rows.length > 0, true);
  expect('the trial balance is not all zero', debit > 0, true);
  expect('the trial balance balances', money(debit), money(credit));

  // ── an order left running, so the requirement report has rows to show ────
  // The screenshot of «الاحتياج مقابل المتاح» is taken after this round, and a
  // report with nothing open says «لا توجد بيانات» - which proves nothing. This
  // order stays running with one component issued, so the report has a real row.
  const openOrder = (await call('POST', '/plugins/manufacturing-pro/orders', {
    token,
    body: { bomCode: `BOM-${stamp}`, plannedQty: '2', plannedStart: today, plannedEnd: today, warehouseCode: warehouse.code },
  })).item;
  await call('POST', '/plugins/manufacturing-pro/orders/start', { token, body: { number: openOrder.number } });
  await call('POST', '/plugins/manufacturing-pro/orders/issue', {
    token,
    body: { number: openOrder.number, itemId: componentA.id, quantity: '1', issueDate: today },
  });
  const mrpRows = rowsOf(await call('GET', '/plugins/manufacturing-pro/reports/mrp', { token }));
  // The report adds up what the open orders still need per component, against the
  // shelf - it does not carry an order number, so the row is found by the component
  // it is about: its item id when the row has one, its name when it does not.
  const rowForB = mrpRows.find((row) => (row.itemId ? `${row.itemId}` === `${componentB.id}` : row.itemName === componentB.name));
  record('the requirement report', `${mrpRows.length} rows while ${openOrder.number} is open`);
  record('the requirement report row for component B', JSON.stringify(rowForB ?? null).slice(0, 240));
  expect('the requirement report has rows while an order is open', mrpRows.length > 0, true);
  expect('the requirement report names a component of the open order', Boolean(rowForB), true);
  if (rowForB) {
    record('requirement against available for component B', `${rowForB.required} / ${rowForB.available ?? rowForB.availableQty ?? '—'}`);
    expect('the requirement report shows what is still needed', Number(rowForB.required) > 0, true);
    // the row's own arithmetic: shortage is what is still needed minus what the shelf holds, never below zero
    const available = Number(rowForB.available ?? rowForB.availableQty ?? 0);
    expect('the requirement report shortage is required minus available',
      money(Number(rowForB.shortage ?? 0)), money(Math.max(Number(rowForB.required) - available, 0)));
  }

  const period = rowsOf(await call('GET', '/plugins/manufacturing-pro/reports/period', { token }));
  const periodRow = period.find((row) => `${row.number ?? row.orderNumber ?? row.month}`.includes(`${order.number}`)) ?? period[0];
  if (periodRow) record('period report row', JSON.stringify(periodRow).slice(0, 240));

}

main()
  .then(() => {
    console.log(lines.join('\n'));
    if (failures.length > 0) {
      console.log(`\nFAILED (${failures.length}):`);
      for (const failure of failures) console.log(`  - ${failure}`);
      process.exit(1);
    }
    console.log('\nthe advanced-manufacturing round passed: order, partial issue, lot, actual cost, invoice and books all agree');
  })
  .catch((error) => {
    console.log(lines.join('\n'));
    console.error(`\nFAILED: ${error.message}`);
    process.exit(1);
  });
