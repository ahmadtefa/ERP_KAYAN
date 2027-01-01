#!/usr/bin/env node
/**
 * The agriculture round, over HTTP, against an installed program.
 *
 * This is the proof that «الزراعة» does its accounting on the program a
 * customer would actually run, and that the four things 1.4.0 added work on
 * that program and not only in a test: supplies leave the store at the store's
 * own cost and come back to it, a season is harvested in instalments each with
 * its own cost while the season is totalled on the whole quantity, the land's
 * rent is spread over the cycles its period covers by days and by planted area,
 * and every crop and season stands beside the others with area, yield, cost,
 * revenue and profit. Every figure is read back from the program and compared
 * with a number computed here, independently.
 *
 * The company that now holds agriculture data is then backed up, changed, and
 * restored, and the farm's rows are read again.
 *
 *   KAYAN_API_BASE=http://127.0.0.1:3000/api/v1 KAYAN_USERNAME=... KAYAN_PASSWORD=... \
 *     node scripts/kayan-installed-agriculture-round.mjs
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

/// A date this many days from the program's own day.
function shiftDay(date, days) {
  const moved = new Date(`${date}T00:00:00Z`);
  moved.setUTCDate(moved.getUTCDate() + days);
  return moved.toISOString().slice(0, 10);
}

async function main() {
  const first = await login();
  let token = first.accessToken;
  const me = await call('GET', '/auth/me', { token });
  const companyId = me?.user?.companyId;
  if (!companyId) throw new Error('the signed-in administrator has no company');
  record('signed in', `${username} in company ${companyId.slice(0, 8)}…`);

  const plugins = rowsOf(await call('GET', '/plugins', { token }));
  if (!plugins.some((plugin) => `${plugin.id}` === 'agriculture')) {
    throw new Error('the agriculture add-on is not installed on this program');
  }
  const screens = rowsOf(await call('GET', '/plugins/screens', { token }));
  if (!screens.some((screen) => `${screen.pluginId}` === 'agriculture')) {
    throw new Error('the agriculture add-on is not enabled for this company: its screens are not offered');
  }

  const warehouses = rowsOf(await call('GET', '/inventory/warehouses', { token }));
  const plant = warehouses.find((row) => row.isDefault) ?? warehouses[0];
  if (!plant) throw new Error('the program reports no warehouse');

  const scenario = await resolveScenarioDay(
    () => call('GET', '/reports/reconciliation-center', { token }).then((answer) => answer?.asOf),
  );
  const today = scenario.day;
  record('scenario day', `${today} (${scenario.source === 'program' ? 'from the program' : 'run day, the program did not answer'})`);

  const stamp = Date.now().toString().slice(-6);
  const farm = (method, path, body) => call(method, `/plugins/agriculture${path}`, { token, body });

  async function createItem(code, nameAr, purchasePrice, salePrice = '0', isStockTracked = true) {
    return call('POST', '/inventory/items', {
      token,
      body: {
        code: `${code}-${stamp}`,
        nameEn: code,
        nameAr,
        unit: 'كجم',
        isStockTracked,
        salePrice,
        purchasePrice,
      },
    });
  }

  // The crop's own sale price is what the season report values the harvest at,
  // so both prices are on the item card before anything is planted.
  const wheat = await createItem('WHEAT', 'قمح', '10', '18');
  const cotton = await createItem('COTTON', 'قطن', '12', '30');
  const fertilizer = await createItem('FERT', 'سماد', '25');
  const service = await createItem('SERVICE', 'خدمة حرث', '0', '0', false);
  record('items created', [wheat, cotton, fertilizer, service].map((row) => row.code).join(', '));

  // The store's own cost: bought at a price the program records, so the value of
  // what leaves the store is the program's figure and not one typed here.
  const supplier = await call('POST', '/parties/suppliers', {
    token,
    body: { code: `AGR-S-${stamp}`, nameEn: 'Farm supplier', nameAr: 'مورد المستلزمات' },
  });
  const purchase = await call('POST', '/purchases/invoices', {
    token,
    body: {
      invoiceDate: today,
      supplierId: supplier.id,
      warehouseId: plant.id,
      lines: [{ itemId: fertilizer.id, quantity: '100', unitPrice: '25', taxRate: '0' }],
    },
  });
  await call('POST', `/purchases/invoices/${purchase.id}/post`, { token });
  record('bought', '100 kg fertiliser at 25');

  async function finishedGoodsStore() {
    const stores = rowsOf(await call('GET', '/inventory/warehouses', { token }));
    const chosen = stores.find((row) => row.isDefault) ?? stores[0];
    if (!chosen) throw new Error('the branch has no store to name as the finished-goods store');
    record('finished-goods store named in the farm settings', chosen.code);
    return `${chosen.code}`;
  }

  async function shelfOf(itemId) {
    const stock = rowsOf(await call('GET', '/inventory/stock', { token }));
    const row = stock.find((entry) => `${entry.itemId}` === `${itemId}`);
    return Number(row?.quantity ?? 0);
  }

  // A harvest is finished goods, and the add-on refuses to guess which store
  // they land in: the farm names that store once, on the add-on's own settings
  // screen. The round does what a shop does there - names its branch's store -
  // and then harvests.
  const finishedStore = await finishedGoodsStore();
  await farm('POST', '/settings', { harvestAtCost: false, finishedWarehouse: finishedStore });

  // A farm pays out of a box, and the program's balance guard reads a box's own
  // balance: an account with no box bound to it is an account nothing guards.
  // So the proof opens one the way a shop does, on the cash account the add-on
  // pays from, before it records anything that costs money.
  {
    const chart = rowsOf(await call('GET', '/accounting/chart-of-accounts', { token }));
    const cashCode = (process.env.KAYAN_PROOF_CASH_CODE ?? '01010101');
    const cashAccount = chart.find((row) => `${row.code}` === cashCode && row.isPostable)
      ?? chart.find((row) => `${row.code}` === '1101' && row.isPostable);
    if (!cashAccount) throw new Error(`the chart has no cash account to bind a box to (looked for ${cashCode})`);
    const boxes = rowsOf(await call('GET', '/cash/accounts', { token }));
    if (!boxes.some((box) => `${box.accountId}` === `${cashAccount.id}`)) {
      await call('POST', '/cash/accounts', {
        token,
        body: {
          code: `BOX-AGRI-${stamp}`,
          nameEn: `Proof cash box ${stamp}`,
          nameAr: `خزنة الإثبات ${stamp}`,
          kind: 'CASH',
          accountId: cashAccount.id,
        },
      });
      record('cash box', `opened on account ${cashAccount.code}`);
    } else {
      record('cash box', `already bound to account ${cashAccount.code}`);
    }
  }

  // A box the proof opens starts empty, and the program refuses to pay a rent
  // out of a box that cannot cover it. So the round puts money in the box the
  // way a shop does - a receipt voucher that posts the same money to the
  // ledger - before it records anything that costs money. Dated at the start of
  // the rent period so it precedes every payment this round makes.
  {
    const cashCode = (process.env.KAYAN_PROOF_CASH_CODE ?? '01010101');
    const balances = rowsOf(await call('GET', '/cash/accounts/balances', { token }));
    const box = rowsOf(await call('GET', '/cash/accounts', { token }))
      .find((row) => `${row.code}`.startsWith('BOX-AGRI-'))
      ?? rowsOf(await call('GET', '/cash/accounts', { token }))[0];
    const boxBalance = Number(
      (balances.find((b) => (b.id ?? b.cashAccountId) === box?.id) ?? {}).balance ?? 0,
    );
    const wanted = 20000;
    if (!box?.id) throw new Error('the proof has no cash box to fund');
    if (boxBalance < wanted) {
      const chart = rowsOf(await call('GET', '/accounting/chart-of-accounts', { token }));
      // The money has to come in from the owners' side, never from an expense:
      // a receipt against a cost account would invent a profit. Capital first,
      // then retained earnings, then opening balance, then any equity account
      // the chart offers.
      const postable = (row) => row.isPostable !== false;
      const code = (row) => `${row.code}`;
      const opening =
        chart.find((row) => code(row) === '03010101' && postable(row)) ??   // capital, this chart's own code
        chart.find((row) => code(row) === '3101' && postable(row)) ??       // capital, the older numbering
        chart.find((row) => code(row) === '03010201' && postable(row)) ??   // retained earnings
        chart.find((row) => code(row) === '0301' && postable(row)) ??
        chart.find((row) => `${row.type}` === 'EQUITY' && postable(row)) ??
        chart.find((row) => code(row).startsWith('03') && postable(row));
      if (!opening) {
        const equityCodes = chart.filter((row) => `${row.type}` === 'EQUITY').map(code).slice(0, 12);
        throw new Error(
          `the chart has no equity account to receive the opening money from (equity accounts offered: ${equityCodes.join(', ') || 'none'}; ${chart.length} accounts in the chart)`,
        );
      }
      const receipt = await call('POST', '/cash/vouchers', {
        token,
        body: {
          kind: 'RECEIPT',
          voucherDate: shiftDay(today, -60),
          cashAccountId: box.id,
          amount: money(wanted - boxBalance),
          counterAccountId: opening.id,
          description: 'Installed proof opening for the agriculture round',
        },
      });
      const posted = await call('POST', `/cash/vouchers/${receipt.id}/post`, { token });
      record(
        'cash box funded',
        `${box.code ?? box.id} from ${money(boxBalance)} to ${money(wanted)} with ${posted.voucherNumber ?? receipt.voucherNumber ?? receipt.id}`,
      );
    } else {
      record('cash box funded', `${box.code ?? box.id} already holds ${money(boxBalance)}`);
    }
  }

  // ── the land, and a cycle on part of it ──────────────────────────────────
  const landName = `أرض الإثبات ${stamp}`;
  await farm('POST', '/lands', { nameAr: landName, area: '10', areaUnit: 'فدان' });
  const plantedOn = shiftDay(today, -30);
  const expectedHarvestOn = shiftDay(today, 29);
  const cycle = itemOf(await farm('POST', '/cycles', {
    landName,
    cropItemId: wheat.id,
    plantedOn,
    expectedHarvestOn,
    plantedArea: '5',
    plantedAreaUnit: 'فدان',
  }));
  const cycleNumber = cycle.number;
  if (!cycleNumber) throw new Error('the cycle was not given a number');
  record('cycle opened', `${cycleNumber} on ${landName}, planted ${plantedOn} over 5 of 10 feddans`);

  // ── the rent: spread over the cycle's days and its planted part ──────────
  // 12,000 for 120 days, half the land planted for 60 of them:
  // 12,000 x 60/120 x 5/10 = 3,000.
  const rentFrom = shiftDay(today, -60);
  const rentTo = shiftDay(today, 59);
  const rent = itemOf(await farm('POST', '/lands/rents', {
    landName,
    amount: '12000',
    periodFrom: rentFrom,
    periodTo: rentTo,
  }));
  expect('the rent reached the one cycle in its period', `${rent.cyclesCount}`, '1');
  const afterRent = rowsOf(await farm('GET', '/reports/cycles')).find((row) => `${row.number}` === `${cycleNumber}`);
  expect('the cycle carries its share of the rent', money(afterRent?.totalCost), '3000.0000');

  // ── supplies out of the store, and back to it ────────────────────────────
  // A service cannot leave the store, and the add-on says so in its own words.
  let serviceRefusal = '';
  try {
    await farm('POST', '/cycles/supplies', { cycleNumber, itemId: service.id, quantity: '1', movedOn: today });
  } catch (error) {
    serviceRefusal = `${error.message}`;
  }
  expect('a service is refused from the store', /صنف مخزون/.test(serviceRefusal), true);

  const issued = itemOf(await farm('POST', '/cycles/supplies', {
    cycleNumber,
    itemId: fertilizer.id,
    quantity: '40',
    movedOn: shiftDay(today, -20),
  }));
  expect('the supplies left the store at the store’s own cost', money(issued.unitCost), '25.0000');
  expect('the supplies cost the cycle', money(issued.cost), '1000.0000');
  const back = itemOf(await farm('POST', '/cycles/supplies/returns', {
    cycleNumber,
    itemId: fertilizer.id,
    quantity: '10',
    movedOn: shiftDay(today, -19),
  }));
  expect('what came back came back at the cost it left with', money(back.cost), '250.0000');
  expect('the store holds what it kept', (await shelfOf(fertilizer.id)).toFixed(4), '70.0000');

  // ── the season, harvested in two instalments ─────────────────────────────
  // Each instalment carries only its own crew and machine: 600+300 and 900+450.
  await farm('POST', '/cycles/harvests', {
    cycleNumber, quantity: '200', harvestDate: shiftDay(today, -10), harvestLabor: '600', harvestEquipment: '300',
  });
  await farm('POST', '/cycles/harvests', {
    cycleNumber, quantity: '300', harvestDate: shiftDay(today, -3), harvestLabor: '900', harvestEquipment: '450',
  });
  const harvests = rowsOf(await farm('GET', '/cycles/harvests')).filter((row) => `${row.cycleNumber}` === `${cycleNumber}`);
  expect('the season has two instalments', `${harvests.length}`, '2');
  const byDate = [...harvests].sort((left, right) => `${left.harvestDate}`.localeCompare(`${right.harvestDate}`));
  expect('the first instalment cost only its own crew and machine', money(byDate[0]?.instalmentCost), '900.0000');
  expect('the second instalment cost only its own crew and machine', money(byDate[1]?.instalmentCost), '1350.0000');
  expect('every instalment shows the season’s whole quantity', `${byDate[0]?.cycleHarvestedQty}`, '500.0000');
  expect('every instalment shows the season’s cost per unit', money(byDate[0]?.cycleUnitCost), '12.0000');

  // ── the cycle's own totals ───────────────────────────────────────────────
  // rent 3,000 + supplies 1,000 - 250 back + harvest 2,250 = 6,000 over 500.
  const cycleRow = rowsOf(await farm('GET', '/reports/cycles')).find((row) => `${row.number}` === `${cycleNumber}`);
  if (!cycleRow) throw new Error('the cycle report is missing the cycle');
  expect('the cycle’s total cost', money(cycleRow.totalCost), '6000.0000');
  expect('the cycle’s supplies cost, net of the return', money(cycleRow.suppliesCost), '750.0000');
  expect('the cycle’s harvested quantity', money(cycleRow.harvestedQty), '500.0000');
  expect('the cycle’s cost per harvested unit', money(cycleRow.unitCost), '12.0000');

  // ── every crop and season side by side ───────────────────────────────────
  const seasons = rowsOf(await farm('GET', '/reports/seasons'));
  const seasonYear = `${plantedOn.slice(0, 4)}`;
  const wheatRow = seasons.find((row) => `${row.cropName}` === 'قمح' && `${row.season}` === seasonYear);
  if (!wheatRow) throw new Error('the season report is missing this season’s wheat');
  // 1.4.2 renamed the per-area columns to say "per unit" and added the unit
  // beside them, because the farm can ask for hectares: this company never
  // opened the settings, so its unit is the feddan it has always been.
  expect('the season’s unit is the feddan', `${wheatRow.areaUnitLabel}`, 'فدان');
  expect('the season’s planted area', money(wheatRow.area), '5.0000');
  expect('the season’s harvested quantity', money(wheatRow.harvestedQty), '500.0000');
  expect('the season’s yield per unit', money(wheatRow.yieldPerUnit), '100.0000');
  expect('the season’s total cost', money(wheatRow.totalCost), '6000.0000');
  expect('the season’s cost per unit', money(wheatRow.costPerUnit), '1200.0000');
  expect('the crop’s own sale price values the harvest', money(wheatRow.salePrice), '18.0000');
  expect('the season’s revenue at that price', money(wheatRow.revenue), '9000.0000');
  expect('the season’s profit', money(wheatRow.profit), '3000.0000');

  // ── the company that now holds agriculture data, backed up and restored ──
  const backupRaw = await call('GET', '/backup/download', { token, raw: true });
  const backup = JSON.parse(backupRaw);
  const tables = backup.rawTables ?? {};
  const landTable = tables['plugin_agriculture.lands_all'] ?? tables['plugin_agriculture.lands'] ?? [];
  const cycleTable = tables['plugin_agriculture.cycles_all'] ?? tables['plugin_agriculture.cycles'] ?? [];
  const supplyTable = tables['plugin_agriculture.cycle_supplies_all'] ?? tables['plugin_agriculture.cycle_supplies'] ?? [];
  expect('the company archive carries the land', landTable.some((row) => `${row.name_ar ?? row.nameAr ?? ''}` === landName), true);
  expect('the company archive carries the cycle', cycleTable.some((row) => `${row.number}` === `${cycleNumber}`), true);
  expect('the company archive carries the supplies', supplyTable.length > 0, true);
  record('company archive', `${landTable.length} lands, ${cycleTable.length} cycles, ${supplyTable.length} supply lines`);

  await farm('POST', '/lands', { nameAr: `${landName} بعد النسخة`, area: '1', areaUnit: 'فدان' });
  const landsAfterChange = rowsOf(await farm('GET', '/lands'));
  expect('the land entered after the backup is there', landsAfterChange.some((row) => `${row.nameAr}` === `${landName} بعد النسخة`), true);

  const form = new FormData();
  form.append('file', new Blob([backupRaw], { type: 'application/json' }), 'agriculture-company-backup.json');
  await call('POST', '/backup/restore?replace=true', { token, body: form });

  const relogin = await call('POST', '/auth/login', {
    body: { username, password, companyCode: backup.companyCode },
  });
  if (!relogin?.accessToken) throw new Error('could not sign in again after the restore');
  token = relogin.accessToken;

  const restoredLands = rowsOf(await farm('GET', '/lands'));
  expect('the land came back with the backup', restoredLands.some((row) => `${row.nameAr}` === landName), true);
  expect('the land entered after the backup is gone', restoredLands.some((row) => `${row.nameAr}` === `${landName} بعد النسخة`), false);
  const restoredCycle = rowsOf(await farm('GET', '/reports/cycles')).find((row) => `${row.number}` === `${cycleNumber}`);
  expect('the cycle came back with its cost', money(restoredCycle?.totalCost), '6000.0000');
  const restoredHarvests = rowsOf(await farm('GET', '/cycles/harvests')).filter((row) => `${row.cycleNumber}` === `${cycleNumber}`);
  expect('both instalments came back', `${restoredHarvests.length}`, '2');
  const restoredSupplies = rowsOf(await farm('GET', '/cycles/supplies')).filter((row) => `${row.cycleNumber}` === `${cycleNumber}`);
  expect('the supplies line came back net of the return', money(restoredSupplies[0]?.cost), '750.0000');
  const restoredBackup = JSON.parse(await call('GET', '/backup/download', { token, raw: true }));
  const order = (data) => [...data].sort((x, y) => String(x.id).localeCompare(String(y.id)));
  for (const table of ['plugin_agriculture.lands_all', 'plugin_agriculture.cycles_all']) {
    if (!(tables[table] && restoredBackup.rawTables?.[table])) continue;
    const same = JSON.stringify(order(restoredBackup.rawTables[table])) === JSON.stringify(order(tables[table]));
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
    console.log('\nthe agriculture round passed: land, rent, supplies, harvest instalments, seasons and restore all agree');
  })
  .catch((error) => {
    console.log(lines.join('\n'));
    console.error(`\nFAILED: ${error.message}`);
    process.exit(1);
  });
