#!/usr/bin/env node
/**
 * The dairy farm round, over HTTP, against an installed program.
 *
 * This is the proof that «مزرعة الحلاب» does its accounting on the program a
 * customer would actually run. The farm's own day is walked in the order a farm
 * walks it: a head enters the herd, the parlour records the milking, the ration
 * leaves the shelf for the heads that ate it, the milk goes to the plant at what
 * the books say a litre cost, the plant makes cheese out of it, the cheese moves
 * to an outlet and is sold there through a real sales invoice. Every figure is
 * read back from the program - the reception's own cost, the production's cost
 * per kilo, the outlet's profit, the shelf, and the program's profit and loss
 * account - and compared with a number computed here, independently.
 *
 * The company that now holds dairy data is then backed up, changed, and
 * restored, and the farm's rows are read again: the backup carries them, the
 * restore brings them back, and the change made after the backup is gone.
 *
 *   KAYAN_API_BASE=http://127.0.0.1:3000/api/v1 KAYAN_USERNAME=... KAYAN_PASSWORD=... \
 *     node scripts/kayan-installed-dairy-round.mjs
 *
 * The add-on itself is installed and activated by the caller, because activating
 * an add-on needs a key the supplier signs. This script starts from a company
 * with the add-on already enabled.
 */
import { resolveScenarioDay } from './lib/scenario-day.mjs';

const base = (process.env.KAYAN_API_BASE ?? 'http://127.0.0.1:3000/api/v1').replace(/\/$/, '');
const username = process.env.KAYAN_USERNAME ?? 'admin';
const password = process.env.KAYAN_PASSWORD ?? '';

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

/// Four places, half away from zero - the scale the program stores money at.
function fixed(value) {
  const rounded = Math.sign(value) * Math.round(Math.abs(value) * 10_000 + Number.EPSILON) / 10_000;
  return (Object.is(rounded, -0) ? 0 : rounded).toFixed(4);
}

async function call(method, path, { token, body, raw } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body === undefined || body instanceof FormData ? {} : { 'content-type': 'application/json' }),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: body instanceof FormData ? body : JSON.stringify(body) }),
  });
  const text = await response.text();
  if (!response.ok) {
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    const message = parsed && parsed.message ? parsed.message : text;
    throw new Error(`${method} ${path} answered ${response.status}: ${message}`);
  }
  if (raw) return text;
  if (!text) return null;
  return JSON.parse(text);
}

function rowsOf(answer) {
  if (Array.isArray(answer)) return answer;
  return answer?.items ?? answer?.data ?? [];
}

function itemOf(answer) {
  return answer?.item ?? answer;
}

async function login() {
  const answer = await call('POST', '/auth/login', { body: { username, password } });
  if (!answer?.accessToken) throw new Error('login did not return an access token');
  return answer;
}

async function main() {
  const first = await login();
  let token = first.accessToken;
  const me = await call('GET', '/auth/me', { token });
  const companyId = me?.user?.companyId;
  if (!companyId) throw new Error('the signed-in administrator has no company');
  // A warehouse belongs to a branch, and the program asks which one.
  const branchId = me?.user?.branchId;
  if (!branchId) throw new Error('the signed-in administrator has no branch, so no outlet store can be opened');
  record('signed in', `${username} in company ${companyId.slice(0, 8)}…`);

  const plugins = rowsOf(await call('GET', '/plugins', { token }));
  if (!plugins.some((plugin) => `${plugin.id}` === 'dairy')) {
    throw new Error('the dairy add-on is not installed on this program');
  }
  const enabled = rowsOf(await call('GET', '/plugins/screens', { token }));
  if (!enabled.some((screen) => `${screen.pluginId}` === 'dairy')) {
    throw new Error('the dairy add-on is not enabled for this company: its screens are not offered');
  }

  const warehouses = rowsOf(await call('GET', '/inventory/warehouses', { token }));
  const plant = warehouses.find((row) => row.isDefault) ?? warehouses[0];
  if (!plant) throw new Error('the program reports no warehouse');

  const stamp = Date.now().toString().slice(-6);
  const dairy = (method, path, body) => call(method, `/plugins/dairy${path}`, { token, body });

  async function createItem(code, nameAr, purchasePrice, salePrice = '0') {
    return call('POST', '/inventory/items', {
      token,
      body: {
        code: `${code}-${stamp}`,
        nameEn: code,
        nameAr,
        unit: 'كجم',
        isStockTracked: true,
        salePrice,
        purchasePrice,
      },
    });
  }

  const corn = await createItem('CORN', 'ذرة صفراء', '10');
  const clover = await createItem('CLOVER', 'برسيم', '5');
  const salt = await createItem('SALT', 'ملح', '6');
  const medicine = await createItem('MED', 'مضاد حيوي', '150');
  const rawMilk = await createItem('RAWMILK', 'لبن خام', '0');
  const cheese = await createItem('CHEESE', 'جبن قريش', '0', '120');
  record('items created', [corn, clover, salt, medicine, rawMilk, cheese].map((row) => row.code).join(', '));

  // The day the documents are dated with and the day the report windows are
  // read with are the same one: the program's own calendar day when it answers
  // with one, the run's day otherwise.
  const scenario = await resolveScenarioDay(
    () => call('GET', '/reports/reconciliation-center', { token }).then((answer) => answer?.asOf),
  );
  const today = scenario.day;
  const yearStart = scenario.yearStart;
  const month = today.slice(0, 7);
  record('scenario day', `${today} (${scenario.source === 'program' ? 'from the program' : 'run day, the program did not answer'})`);

  // What the shelf cost, so every figure below is a figure the program can
  // stand behind rather than a number typed into a report.
  const supplier = await call('POST', '/parties/suppliers', {
    token,
    body: { code: `DRY-S-${stamp}`, nameEn: 'Farm supplier', nameAr: 'مورد المزرعة' },
  });
  const purchase = await call('POST', '/purchases/invoices', {
    token,
    body: {
      invoiceDate: today,
      supplierId: supplier.id,
      warehouseId: plant.id,
      lines: [
        { itemId: corn.id, quantity: '100', unitPrice: '10', taxRate: '0' },
        { itemId: clover.id, quantity: '100', unitPrice: '5', taxRate: '0' },
        { itemId: salt.id, quantity: '10', unitPrice: '6', taxRate: '0' },
        { itemId: medicine.id, quantity: '1', unitPrice: '150', taxRate: '0' },
      ],
    },
  });
  await call('POST', `/purchases/invoices/${purchase.id}/post`, { token });
  record('bought', '100 kg corn @10, 100 kg clover @5, 10 kg salt @6, 1 medicine @150');

  // The outlet keeps its own shelf: a sale there must come off the outlet's
  // store, not the plant's, and the transfer between the two is the movement
  // the outlet's own report is built from.
  const outletWarehouse = await call('POST', '/inventory/warehouses', {
    token,
    // The outlet sits in the plant's own branch, so a transfer between the two
    // shelves is an ordinary move and not a cross-branch one.
    body: { code: `OUT-${stamp}`, nameEn: 'Outlet store', nameAr: 'مخزن المنفذ', branchId: plant.branchId ?? branchId },
  });

  const customer = await call('POST', '/parties/customers', {
    token,
    body: { code: `DRY-C-${stamp}`, nameEn: 'Outlet buyer', nameAr: 'عميل المنفذ', creditLimit: '1000000' },
  });

  // The books before the round: read so a later reader can see where the
  // company started, not asserted on - the steps move cost between accounts.
  const before = await call('GET', `/reports/profit-and-loss?from=${yearStart}&to=${today}`, { token });
  expect('the company starts the round with a profit and loss account', Number.isFinite(Number(before.totals?.netProfit)), true);

  async function shelfOf(itemId) {
    const stock = rowsOf(await call('GET', '/inventory/stock', { token }));
    const row = stock.find((entry) => `${entry.itemId}` === `${itemId}`);
    return row ? Number(row.quantity ?? 0) : null;
  }

  async function finishedGoodsStore() {
    const stores = rowsOf(await call('GET', '/inventory/warehouses', { token }));
    const chosen = stores.find((row) => row.isDefault) ?? stores[0];
    if (!chosen) throw new Error('the branch has no store to name as the finished-goods store');
    record('finished-goods store named in the farm settings', chosen.code);
    return `${chosen.code}`;
  }

  // ── the plant's settings: which item is the raw milk, and where ----------
  // The plant's finished goods need a store of their own, and the add-on
  // refuses to guess one: the farm names it on the settings screen, and the
  // round names the branch's store the same way before it runs a production.
  const finishedStore = await finishedGoodsStore();
  await dairy('POST', '/settings', {
    rawMilkItemId: rawMilk.id,
    plantWarehouse: plant.code,
    finishedWarehouse: finishedStore,
    costBasis: 'STOCK',
    reportMonth: month,
  });
  const settings = itemOf(await dairy('GET', '/settings'));
  expect('the plant is told which warehouse holds the milk', `${settings.plantWarehouseLabel}`.length > 0, true);

  // ── the herd ─────────────────────────────────────────────────────────────
  for (const tag of ['101', '102']) {
    await dairy('POST', '/animals', {
      tag,
      nameAr: tag === '101' ? 'نجمة' : 'شمس',
      breed: 'فريزيان',
      sex: 'F',
      status: 'MILKING',
      entryDate: '2023-01-01',
    });
  }
  const herd = rowsOf(await dairy('GET', '/animals'));
  expect('the herd holds the two heads that were entered', herd.filter((row) => ['101', '102'].includes(`${row.tag}`)).length, 2);

  // ── the ration, and the day it was eaten ────────────────────────────────
  const rationName = `عليقة الجولة ${stamp}`;
  await dairy('POST', '/rations', { nameAr: rationName });
  await dairy('POST', '/rations/lines', { rationName, itemId: corn.id, qtyPerHead: 6, unit: 'كجم' });
  await dairy('POST', '/rations/lines', { rationName, itemId: clover.id, qtyPerHead: 4, unit: 'كجم' });
  const issue = itemOf(await dairy('POST', '/feed-issues', { rationName, issueDate: today, heads: 2 }));
  // 2 heads × (6 kg corn at 10 + 4 kg clover at 5) = 120 + 40.
  expect('the ration cost what the shelf says it cost', money(issue.totalCost), '160.0000');
  expect('the ration left the shelf on the program’s own document', `${issue.stockDocument}`.length > 0, true);
  expect('corn left the shelf', (await shelfOf(corn.id)).toFixed(4), '88.0000');
  expect('clover left the shelf', (await shelfOf(clover.id)).toFixed(4), '92.0000');

  // ── the milking ─────────────────────────────────────────────────────────
  await dairy('POST', '/milkings', { animalTag: '101', milkDate: today, shift: 'AM', quantityL: 20 });
  await dairy('POST', '/milkings', { animalTag: '102', milkDate: today, shift: 'AM', quantityL: 15 });
  const milkings = rowsOf(await dairy('GET', '/milkings'));
  const todayLitres = milkings
    .filter((row) => `${row.milkDate}`.slice(0, 10) === today)
    .reduce((sum, row) => sum + Number(row.quantityL ?? 0), 0);
  expect('the parlour recorded 35 litres', todayLitres.toFixed(4), '35.0000');

  // ── the milk reaches the plant ──────────────────────────────────────────
  // 35 litres sent, 34 received, one litre lost in the filter and said so.
  // The litre is carried at the price the farm agreed for it (5.0000), so the
  // plant's own cost is a number this round can check to the last place.
  const reception = itemOf(await dairy('POST', '/receptions', {
    receptionDate: today,
    shift: 'DAY',
    quantitySentL: 35,
    quantityReceivedL: 34,
    differenceReason: 'FILTER',
    unitCostStock: 5,
  }));
  expect('the reception carried the milk at 5.0000 a litre', money(reception.unitCostStock), '5.0000');
  expect('the reception’s cost', money(reception.totalCost), '170.0000');
  expect('the litre that did not arrive is on the record', money(reception.differenceL), '1.0000');
  expect('the milk is on the plant’s shelf', (await shelfOf(rawMilk.id)).toFixed(4), '34.0000');

  // ── the plant makes cheese ──────────────────────────────────────────────
  // 34 L at 5.0000 = 170.0000 of milk, 5 kg of salt at 6 = 30.0000, and 100.0000
  // of running cost: 300.0000 over the 30 good kilos, the 2 wasted kilos
  // carried by the good ones.
  const production = itemOf(await dairy('POST', '/productions', {
    productItemId: cheese.id,
    productionDate: today,
    quantity: 30,
    wasteQty: 2,
    milkL: 34,
    otherCost: 100,
    ingredient1ItemId: salt.id,
    ingredient1Qty: 5,
  }));
  expect('the production’s material cost', money(production.materialCost), '200.0000');
  expect('the production’s total cost', money(production.totalCost), '300.0000');
  expect('the kilo of cheese cost', money(production.unitCost), '10.0000');
  expect('the milk left the plant’s shelf', (await shelfOf(rawMilk.id)).toFixed(4), '0.0000');

  // ── the outlet, and the sale that reaches the books ─────────────────────
  const outletName = `منفذ الجولة ${stamp}`;
  await dairy('POST', '/outlets', { nameAr: outletName, customerId: customer.id, warehouse: outletWarehouse.code });
  const transfer = itemOf(await dairy('POST', '/outlet-transfers', {
    outletName,
    itemId: cheese.id,
    quantity: 20,
    transferDate: today,
  }));
  expect('the outlet holds the cheese at what it cost', money(transfer.unitCost), '10.0000');
  expect('the outlet transfer’s value', money(transfer.totalCost), '200.0000');

  // What the sale alone did to the books. The snapshot is taken here and not at
  // the top of the round: the steps before it move stock and reclass cost
  // between accounts, and those movements are the production's, not the sale's.
  const saleBefore = await call('GET', `/reports/profit-and-loss?from=${yearStart}&to=${today}`, { token });
  const saleRevenueBefore = Number(saleBefore.totals.revenue ?? 0);
  const saleExpensesBefore = Number(saleBefore.totals.expenses ?? 0);
  const saleNetBefore = Number(saleBefore.totals.netProfit ?? 0);

  const sale = itemOf(await dairy('POST', '/outlet-sales', {
    outletName,
    itemId: cheese.id,
    quantity: 5,
    unitPrice: 120,
    saleDate: today,
  }));
  expect('the outlet sold 5 kilos for 600', money(sale.totalAmount), '600.0000');
  expect('the sale’s cost of goods', money(sale.costAmount), '50.0000');
  expect('the sale’s profit', money(sale.profit), '550.0000');
  expect('the sale posted a real sales invoice', sale.invoiceStatus, 'posted');
  expect('the invoice has a number of the program’s own', `${sale.invoiceNumber}`.length > 0, true);

  // ── what the program's own books say about this sale ────────────────────
  const after = await call('GET', `/reports/profit-and-loss?from=${yearStart}&to=${today}`, { token });
  expect('revenue added to the profit and loss account by the sale', money(Number(after.totals.revenue ?? 0) - saleRevenueBefore), '600.0000');
  expect('cost added to the profit and loss account by the sale', money(Number(after.totals.expenses ?? 0) - saleExpensesBefore), '50.0000');
  expect('net profit added to the profit and loss account by the sale', money(Number(after.totals.netProfit ?? 0) - saleNetBefore), '550.0000');

  // The cost of what was sold has to reach the books as a posted entry, not
  // only sit in the add-on's own table: that is what makes the profit the
  // accounts show the same profit the outlet report shows. Reading the entry
  // is a check of the proof, so a permission that hides it is reported, not
  // raised.
  try {
    const journal = rowsOf(await call('GET', '/accounting/journal-entries?page=1&pageSize=50', { token }));
    const costEntry = journal.find((row) => `${row.description ?? ''}`.includes(`${sale.invoiceNumber}`));
    if (!costEntry) {
      expect('the sale’s cost entry in the books', 'missing', 'posted');
    } else {
      const lines = (costEntry.lines ?? []).map((line) => `${line.accountCode ?? '?'} ${line.accountNameEn ?? ''} debit ${line.debit} credit ${line.credit}`);
      console.log(`the sale's cost entry in the books: ${costEntry.entryNumber} ${costEntry.status} - ${lines.join(' | ')}`);
      expect('the sale’s cost entry is posted', costEntry.status, 'posted');
    }
  } catch (error) {
    expect('the sale’s cost entry could be read', `${error.message}`, 'read');
  }

  // ── the add-on's own reports ────────────────────────────────────────────
  const cost = rowsOf(await dairy('GET', `/reports/cost?month=${month}`))[0];
  if (!cost) throw new Error('the cost report answered nothing');
  expect('litres in the cost report', money(cost.liters), '35.0000');
  expect('feed cost in the cost report', money(cost.feedCost), '160.0000');
  expect('the litre cost the books carry', money(cost.costPerLiterStock), fixed(160 / 35));

  const perAnimal = rowsOf(await dairy('GET', `/reports/animals?month=${month}`));
  const cow = perAnimal.find((row) => `${row.tag}` === '101');
  if (!cow) throw new Error('the per-animal report is missing the cow that was milked');
  expect('litres from the cow', money(cow.liters), '20.0000');

  const outletReport = rowsOf(await dairy('GET', `/reports/outlets?month=${month}`));
  const outletRow = outletReport.find((row) => `${row.outletName}` === outletName);
  if (!outletRow) throw new Error('the outlet report is missing the outlet that sold');
  expect('the outlet’s profit in its report', money(outletRow.profit), '550.0000');

  // ── the withdrawal rule, on the installed program ───────────────────────
  // A cow under treatment is milked, and the program keeps her milk out of the
  // tank for the whole withdrawal period: the milking is flagged the moment it
  // is recorded, it never counts as milk the plant may receive, and a reception
  // that reaches for it is refused. The first day after the period the same
  // cow's same quantity is accepted - so the difference is the flag, not the
  // arithmetic.
  const shiftDay = (date, days) => {
    const moved = new Date(`${date}T00:00:00Z`);
    moved.setUTCDate(moved.getUTCDate() + days);
    return moved.toISOString().slice(0, 10);
  };
  const treatedTag = '901';
  await dairy('POST', '/animals', {
    tag: treatedTag, nameAr: 'مريضة', breed: 'فريزيان', sex: 'F', status: 'MILKING', entryDate: shiftDay(today, -60),
  });
  const treatedOn = shiftDay(today, -6);
  const withdrawalUntil = shiftDay(today, -1);
  const treatment = itemOf(await dairy('POST', '/health', {
    animalTag: treatedTag,
    kind: 'TREATMENT',
    eventDate: treatedOn,
    product: 'أوكسي تتراسيكلين',
    withdrawalDays: 5,
    itemId: medicine.id,
    otherCost: 0,
  }));
  expect('the treatment set the last day of the withdrawal period', `${treatment.withdrawalUntil}`, withdrawalUntil);
  const milkedUnderWithdrawal = itemOf(await dairy('POST', '/milkings', {
    animalTag: treatedTag, milkDate: shiftDay(today, -5), shift: 'AM', quantityL: 12,
  }));
  expect('milk taken inside the period is flagged at the parlour', `${milkedUnderWithdrawal.antibiotic}`, 'نعم');
  let refusedUnderWithdrawal = '';
  try {
    await dairy('POST', '/receptions', {
      receptionDate: shiftDay(today, -5), shift: 'AM', quantitySentL: 12, quantityReceivedL: 12,
    });
  } catch (error) {
    refusedUnderWithdrawal = `${error.message}`;
  }
  expect(
    'the plant refuses that milk while the period runs',
    /أكبر من اللبن المتاح/.test(refusedUnderWithdrawal),
    true,
  );
  const milkedAfterWithdrawal = itemOf(await dairy('POST', '/milkings', {
    animalTag: treatedTag, milkDate: today, shift: 'PM', quantityL: 12,
  }));
  expect('the same cow’s milk is clean the day after the period', `${milkedAfterWithdrawal.antibiotic}`, 'لا');
  const acceptedAfterWithdrawal = itemOf(await dairy('POST', '/receptions', {
    receptionDate: today, shift: 'PM', quantitySentL: 12, quantityReceivedL: 12,
  }));
  expect(
    'the plant accepts it the day after the period',
    `${acceptedAfterWithdrawal.stockDocument}`.length > 0,
    true,
  );
  record('withdrawal', `${treatedOn} treatment, milk kept out until ${withdrawalUntil}, ${today} accepted on ${acceptedAfterWithdrawal.stockDocument}`);

  // ── the company that now holds dairy data, backed up and restored ────────
  const cheeseBefore = await shelfOf(cheese.id);
  const backupRaw = await call('GET', '/backup/download', { token, raw: true });
  const backup = JSON.parse(backupRaw);
  const animalsTable = backup.rawTables?.['plugin_dairy.animals_all'] ?? [];
  const salesTable = backup.rawTables?.['plugin_dairy.outlet_sales_all'] ?? [];
  const productionTable = backup.rawTables?.['plugin_dairy.productions_all'] ?? [];
  expect('the company archive carries the herd', animalsTable.some((row) => `${row.tag}` === '101'), true);
  expect('the company archive carries the outlet sale', salesTable.length, 1);
  expect('the company archive carries the production', productionTable.length, 1);
  record('company archive', `${animalsTable.length} animals, ${productionTable.length} productions, ${salesTable.length} outlet sales`);

  await dairy('POST', '/animals', { tag: '999', sex: 'F', status: 'HEIFER', entryDate: today });
  const afterChange = rowsOf(await dairy('GET', '/animals'));
  expect('the head entered after the backup is in the herd', afterChange.some((row) => `${row.tag}` === '999'), true);

  const form = new FormData();
  form.append('file', new Blob([backupRaw], { type: 'application/json' }), 'dairy-company-backup.json');
  await call('POST', '/backup/restore?replace=true', { token, body: form });

  const relogin = await call('POST', '/auth/login', {
    body: { username, password, companyCode: backup.companyCode },
  });
  if (!relogin?.accessToken) throw new Error('could not sign in again after the restore');
  token = relogin.accessToken;

  const restoredHerd = rowsOf(await dairy('GET', '/animals'));
  expect('the herd came back with the backup', restoredHerd.some((row) => `${row.tag}` === '101'), true);
  expect('the change made after the backup is gone', restoredHerd.some((row) => `${row.tag}` === '999'), false);
  const restoredSales = rowsOf(await dairy('GET', '/outlet-sales'));
  expect('the outlet sale survived the restore', restoredSales.length, 1);
  const restoredProduction = rowsOf(await dairy('GET', '/productions'));
  expect('the production survived the restore', restoredProduction.length, 1);
  const restoredCheese = await shelfOf(cheese.id);
  expect('the cheese on the shelf came back as it was', `${restoredCheese}`, `${cheeseBefore}`);
  const restoredBackup = JSON.parse(await call('GET', '/backup/download', { token, raw: true }));
  const order = (data) => [...data].sort((x, y) => String(x.id).localeCompare(String(y.id)));
  for (const table of ['plugin_dairy.animals_all', 'plugin_dairy.productions_all', 'plugin_dairy.outlet_sales_all']) {
    const same = JSON.stringify(order(restoredBackup.rawTables?.[table] ?? [])) === JSON.stringify(order(backup.rawTables?.[table] ?? []));
    expect(`${table} round-tripped unchanged`, same, true);
  }
}

main()
  .then(() => {
    console.log(lines.join('\n'));
    if (failures.length > 0) {
      console.log(`\nFAILED (${failures.length}):`);
      for (const failure of failures) console.log(`  - ${failure}`);
      process.exit(1);
    }
    console.log('\nthe dairy round passed: herd, milking, ration, plant, production, outlet sale and restore all agree');
  })
  .catch((error) => {
    console.log(lines.join('\n'));
    console.error(`\nFAILED: ${error.message}`);
    process.exit(1);
  });
