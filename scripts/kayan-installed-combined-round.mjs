#!/usr/bin/env node
// Destructive, synthetic proof for the disposable installed-Setup runner only.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';

import { resolveScenarioDay, runDay } from './lib/scenario-day.mjs';

const api = new URL(process.env.KAYAN_API_BASE ?? 'about:blank');
assert(process.env.KAYAN_DISPOSABLE_INSTALLED_PROOF === '1' && api.protocol === 'http:' && api.hostname === '127.0.0.1', 'Use only the disposable installed proof server');
const username = process.env.KAYAN_USERNAME;
const password = process.env.KAYAN_PASSWORD;
const keyHome = process.env.KAYAN_PROOF_KEY_HOME;
const licenceId = process.env.KAYAN_PROOF_LICENCE;
assert(username && password && keyHome && licenceId, 'Missing disposable proof credentials');
// Set once the program has been asked for its own day; the run day until then.
let today = runDay();
let from = `${today.slice(0, 4)}-01-01`;
const stamp = randomUUID().slice(0, 8).toUpperCase();
const rows = (r) => Array.isArray(r) ? r : (r?.items ?? r?.rows ?? []);
const fixed = (v) => Number(v).toFixed(4);
const sameMoney = (actual, expected, label) => assert.equal(fixed(actual), fixed(expected), label);
const log = (label, data) => console.log(`INSTALLED_PROOF_PASS ${label} ${JSON.stringify(data)}`);

async function call(method, path, token, body, statuses = [200, 201], returnRaw = false) {
  const multipart = body instanceof FormData;
  const res = await fetch(`${api.href.replace(/\/$/, '')}${path}`, {
    method, redirect: 'error', signal: AbortSignal.timeout(160_000),
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body && !multipart ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? (multipart ? body : JSON.stringify(body)) : undefined,
  });
  const raw = await res.text();
  let data;
  try { data = JSON.parse(raw); } catch { data = null; }
  if (!statuses.includes(res.status)) throw new Error(`${method} ${path} HTTP ${res.status}: ${data?.code ?? ''} ${String(data?.detail ?? data?.message ?? '').slice(0, 450)}`);
  return returnRaw ? raw : data;
}
async function fetchBytes(path, token) {
  const res = await fetch(`${api.href.replace(/\/$/, '')}${path}`, {
    redirect: 'error', signal: AbortSignal.timeout(160_000),
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) throw new Error(`GET ${path} HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}
function key(prefix, ...args) {
  const output = execFileSync(process.execPath, [resolve('tools/license-generator/kayan-license.mjs'), 'issue', ...args, '--home', keyHome], { encoding: 'utf8' });
  const line = output.split(/\r?\n/).find((s) => prefix.test(s));
  assert(line, `Test key generator returned no ${args[0]} key`);
  return line.trim();
}

let stage = 'sign-in';
try {
  // The installation can already hold a second company by the time this round
  // runs (the installed proof creates one before it gets here), and then a
  // sign-in has to name the company. The caller passes it when it knows it.
  const companyCodeForLogin = (process.env.KAYAN_COMPANY_CODE ?? '').trim();
  const login = await call('POST', '/auth/login', undefined, {
    username, password, ...(companyCodeForLogin ? { companyCode: companyCodeForLogin } : {}),
  });
  const a = login.accessToken;
  const get = (path) => call('GET', path, a);
  // One day for every document this proof writes and every window it reads:
  // the program's own calendar day. Read before anything is dated, so the
  // documents and the report bounds cannot land on different sides of midnight.
  const scenario = await resolveScenarioDay(() => get('/reports/reconciliation-center').then((answer) => answer?.asOf));
  today = scenario.day;
  from = scenario.from;
  log('scenario_day', { day: today, from, source: scenario.source });
  const post = (path, body) => call('POST', path, a, body);
  const company = await get('/company/profile');
  const companyId = company.id;
  assert(companyId, 'Company profile did not identify the installed company');
  const wh = rows(await get('/inventory/warehouses')).find((w) => w.isDefault);
  assert(wh?.id, 'No default warehouse on the disposable company');
  const newItem = (suffix) => post('/inventory/items', {
    code: `${suffix}-${stamp}`, nameEn: `${suffix} ${stamp}`, nameAr: `اختبار ${suffix} ${stamp}`,
    unit: 'قطعة', isStockTracked: true, salePrice: '10', purchasePrice: '5',
  });
  const party = (kind, suffix) => post(`/parties/${kind}`, { code: `${suffix}-${stamp}`, nameEn: `${suffix} ${stamp}`, nameAr: `اختبار ${suffix} ${stamp}` });
  const invoice = async (kind, body) => {
    const draft = await post(`/${kind}/invoices`, { invoiceDate: today, warehouseId: wh.id, ...body });
    await post(`/${kind}/invoices/${draft.id}/post`);
    return get(`/${kind}/invoices/${draft.id}`);
  };
  const trial = () => get(`/reports/trial-balance?from=${from}&to=${today}`);
  const accountTotals = (lines, code) => lines.filter((l) => (l.accountCode ?? l.code) === lookup(code)?.code).reduce((sum, l) => [sum[0] + Number(l.debit), sum[1] + Number(l.credit)], [0, 0]);
  const valuation = async (item) => {
    const found = rows(await get('/inventory/reports/valuation')).filter((r) => r.itemId === item.id || r.itemCode === item.code);
    return found.reduce((v, r) => [v[0] + Number(r.quantity), v[1] + Number(r.value ?? r.totalValue ?? r.stockValue)], [0, 0]);
  };

  stage = 'cash fixture';
  const accounts = rows(await get('/accounting/chart-of-accounts'));
  const modern = { '1101': '01010101', '1103': '01010201', '1104': '01010301', '1105': '01010401', '2101': '02010101', '2103': '02010301', '3101': '03010101', '4101': '04010101' };
  const lookup = (code) => accounts.find((r) => (r.code === code || r.code === modern[code]) && r.isPostable);
  const account = (code) => {
    const found = lookup(code);
    assert(found?.id, `Missing starter ledger account ${code}`);
    return found.id;
  };
  const cash = rows(await get('/cash/accounts')).find((r) => r.accountId === account('1101')) ?? await post('/cash/accounts', {
    code: `BOX-${stamp}`, nameEn: 'Installed proof cash box', nameAr: 'خزنة الاختبار', kind: 'CASH', accountId: account('1101'),
  });
  // The box is funded through its own door, not with a bare ledger entry: the
  // program's balance guard reads the balance a box actually holds, and a box
  // that an earlier stage of this proof created has none. A receipt voucher
  // both moves the money into the box and posts the same 1,000 to the ledger.
  // A receipt has to say where the money came from: here, the opening balance
  // equity account - the same credit side the bare journal entry used to carry.
  // The box may already be short: the scenarios that ran before this round
  // spend from the same cash account, and a box at -13,250 needs 14,250 before
  // it holds the 1,000 this proof spends from it. So the receipt tops the box up
  // to exactly 1,000 rather than adding a flat 1,000 to whatever was there.
  const balanceOf = async () => {
    const balances = rows(await get('/cash/accounts/balances'));
    return Number((balances.find((b) => (b.id ?? b.cashAccountId) === cash.id) ?? {}).balance ?? 0);
  };
  const balanceBefore = await balanceOf();
  const topUp = Math.max(0, 1000 - balanceBefore);
  let receiptNumber = '';
  if (topUp > 0) {
    const opening = await post('/cash/vouchers', {
      kind: 'RECEIPT',
      voucherDate: today,
      cashAccountId: cash.id,
      amount: fixed(topUp),
      counterAccountId: account('3101'),
      description: 'Installed cash proof opening',
    });
    const postedOpening = await post(`/cash/vouchers/${opening.id}/post`);
    receiptNumber = postedOpening.voucherNumber ?? opening.voucherNumber ?? postedOpening.number ?? opening.number ?? '';
  }
  // The box has to hold the money before anything spends from it: reading the
  // balance back is what tells a zero balance apart from a posting that only
  // looked like it worked.
  const boxBalance = await balanceOf();
  log('cash_fixture', {
    box: cash.code ?? cash.id,
    before: fixed(balanceBefore),
    receipt: receiptNumber,
    topUp: fixed(topUp),
    balance: fixed(boxBalance),
  });
  assert(boxBalance >= 1000, `the cash box holds ${fixed(boxBalance)} after topping it up from ${fixed(balanceBefore)}`);
  // No box may be negative at any point in this round: a negative box means
  // money was paid out of an account nothing was guarding, which is the whole
  // reason the add-ons now require a box before they pay from one.
  const allBoxes = rows(await get('/cash/accounts/balances'));
  const negative = allBoxes.filter((b) => Number(b.balance ?? 0) < 0);
  if (negative.length > 0) {
    throw new Error(
      `a cash box is negative: ${negative.map((b) => `${b.code ?? b.id} ${fixed(b.balance)}`).join(', ')}`,
    );
  }
  const customer = await party('customers', 'BUYER');
  const supplier = await party('suppliers', 'SUP');
  const raw = await newItem('RAW');
  const proveCash = async (kind, counterparty, body, total, otherSides, partyCode, cashDebit, cashCredit) => {
    const before = await trial();
    const doc = await invoice(kind, { ...body, isCash: true, cashAccountId: cash.id });
    assert.equal(doc.status, 'posted');
    sameMoney(doc.paidAmount, total, 'invoice paid in full');
    assert.equal(doc.cashAccountId, cash.id);
    const entry = await get(`/accounting/journal-entries/${doc.journalEntryId}`);
    const expectSides = (code, debit, credit) => {
      const [d, c] = accountTotals(entry.lines, code);
      sameMoney(d, debit, `${code} debit`); sameMoney(c, credit, `${code} credit`);
    };
    expectSides(partyCode, total, total);
    expectSides('1101', cashDebit, cashCredit);
    for (const side of otherSides) expectSides(...side);
    const dr = entry.lines.reduce((n, l) => n + Number(l.debit), 0);
    const cr = entry.lines.reduce((n, l) => n + Number(l.credit), 0);
    sameMoney(dr, cr, 'invoice journal must balance');
    const after = await trial();
    sameMoney(after.totals.difference, 0, 'trial balance after posting');
    for (const [code, debit, credit] of [[partyCode, total, total], ['1101', cashDebit, cashCredit]]) {
      const [bd, bc] = accountTotals(before.rows, code);
      const [ad, ac] = accountTotals(after.rows, code);
      sameMoney(ad - bd, debit, `${code} trial debit delta`);
      sameMoney(ac - bc, credit, `${code} trial credit delta`);
    }
    const statement = await get(`/parties/${counterparty}/statement/${body.customerId ?? body.supplierId}?to=${today}`);
    assert(rows(statement).length > 0, 'Statement must contain posted activity');
    sameMoney(statement.closingBalance, 0, 'party statement closes at zero');
    log(kind === 'sales' ? 'cash_sale' : 'cash_purchase', { invoice: doc.invoiceNumber, journal: entry.entryNumber, paid: fixed(total), debit: fixed(dr), credit: fixed(cr), difference: after.totals.difference, statementClosing: statement.closingBalance });
  };
  stage = 'cash purchase';
  await proveCash('purchases', 'suppliers', { supplierId: supplier.id, lines: [{ itemId: raw.id, quantity: '40', unitPrice: '5', taxRate: '14' }] }, 228, [['1104', 200, 0], ['1105', 28, 0]], '2101', 0, 228);
  stage = 'cash sale';
  await proveCash('sales', 'customers', { customerId: customer.id, lines: [{ itemId: raw.id, quantity: '4', unitPrice: '10', taxRate: '14' }] }, 45.6, [['4101', 0, 40], ['2103', 0, 5.6]], '1103', 45.6, 0);

  stage = 'activate manufacturing and agriculture';
  for (const plugin of ['manufacturing', 'agriculture']) {
    await post(`/plugins/${plugin}/activate`, { companyId, key: key(/^KYNP1\./, 'plugin', '--plugin', plugin, '--company', companyId) });
  }
  const plugin = (name, method, path, body) => call(method, `/plugins/${name}/${path}`, a, body);
  const mfg = (path, body) => plugin('manufacturing', 'POST', path, body);
  const agri = (path, body) => plugin('agriculture', 'POST', path, body);
  stage = 'manufacturing: recipe, raw issue, receipt, scrap and cost';
  const finished = await newItem('FIN');
  await mfg('recipes', { itemId: finished.id, notes: 'Installed proof recipe' });
  await mfg('recipes/lines', { itemId: finished.id, componentItemId: raw.id, qtyPerUnit: '2' });
  const [rawBefore, rawValueBefore] = await valuation(raw);
  const production = (await mfg('productions', { itemId: finished.id, goodQty: '8', wasteQty: '2', productionDate: today })).item;
  assert(production.issueDocument && production.receiptDocument && production.wasteDocument, 'Three posted stock document numbers required');
  const [rawAfter, rawValueAfter] = await valuation(raw);
  const [finishedQty, finishedValue] = await valuation(finished);
  sameMoney(rawBefore - rawAfter, 20, 'raw stock issued');
  sameMoney(rawValueBefore - rawValueAfter, 100, 'raw stock value issued');
  sameMoney(finishedQty, 8, 'finished stock after two scrap');
  sameMoney(finishedValue, 100, 'finished inventory value');
  sameMoney(production.materialCost, 100, 'material cost');
  sameMoney(production.unitCost, 12.5, 'unit cost');
  log('production', { number: production.number, rawOut: 20, good: finishedQty, scrap: 2, value: finishedValue, unitCost: production.unitCost, issue: production.issueDocument, receipt: production.receiptDocument, waste: production.wasteDocument });

  stage = 'agriculture: land, cycle, labour kinds, expense and harvest';
  const crop = await newItem('CROP');
  const landName = `أرض الإثبات ${stamp}`;
  await agri('lands', { nameAr: landName, area: '12.5', areaUnit: 'فدان' });
  const cycle = (await agri('cycles', { landName, cropItemId: crop.id, plantedOn: today })).item;
  // The kind of labour is a fixed list now: زراعة / عزيق / حصاد / أخرى, seeded with the
  // add-on. The expense names one of them and the add-on refuses a line that names none.
  const laborKinds = rows(await plugin('agriculture', 'GET', 'labor-kinds'));
  const kindNames = laborKinds.map((row) => `${row.nameAr ?? row.name ?? ''}`);
  for (const expected of ['زراعة', 'عزيق', 'حصاد', 'أخرى']) {
    assert(kindNames.includes(expected), `The add-on's labour list is missing «${expected}»: ${kindNames.join('، ')}`);
  }
  const picked = 'عزيق';
  const firstExpense = await agri('cycles/expenses', { cycleNumber: cycle.number, kind: 'LABOR', laborKind: picked, description: 'عزيق', amount: '120', expenseDate: today });
  assert.equal(`${firstExpense.item?.laborKind ?? ''}`, picked, 'The expense did not keep the kind it was given');
  // A farm that already had one of the old kinds (ري) keeps it: the add-on still
  // accepts a kind the company already carries, and the expense keeps that kind.
  await plugin('agriculture', 'POST', 'labor-kinds', { nameAr: 'ري', sortOrder: 50 });
  const legacyExpense = await agri('cycles/expenses', { cycleNumber: cycle.number, kind: 'LABOR', laborKind: 'ري', description: 'ري', amount: '30', expenseDate: today });
  assert.equal(`${legacyExpense.item?.laborKind ?? ''}`, 'ري', 'The old kind was not kept on the expense');
  const harvest = (await agri('cycles/harvests', { cycleNumber: cycle.number, quantity: '30', harvestDate: today })).item;
  assert(harvest.stockDocument, 'Harvest did not leave a stock document');
  // 120 of عزيق + 30 of ري over 30 harvested units.
  sameMoney(harvest.unitCost, 5, 'farm expense per harvested unit');
  const [cropQty] = await valuation(crop);
  sameMoney(cropQty, 30, 'crop stock quantity');
  const cycleReport = rows(await plugin('agriculture', 'GET', 'reports/cycles')).find((r) => r.number === cycle.number);
  sameMoney(cycleReport?.totalCost, 150, 'cycle expense total');
  const expenseRows = rows(await plugin('agriculture', 'GET', 'cycles/expenses'))
    .filter((row) => row.cycleNumber === cycle.number && row.kind === 'LABOR');
  assert.deepEqual(expenseRows.map((row) => row.laborKind).sort(), ['ري', 'عزيق'].sort(), 'the two labour expenses did not keep their kinds');
  log('agriculture', { cycle: cycle.number, stockDocument: harvest.stockDocument, cropQty, expense: cycleReport.totalCost, unitCost: harvest.unitCost, labourKinds: kindNames.join('، '), expenseKinds: expenseRows.map((row) => row.laborKind).join('، ') });

  stage = 'company isolation: licensed second company without add-ons';
  const request = await get('/license/request-code');
  await post('/license/company', { key: key(/^KYN[0-9]\./, 'company', '--licence', licenceId, '--request', request.code) });
  const companyBCode = `PROOF-${stamp}`;
  const createdB = await post('/companies', { companyCode: companyBCode, companyNameEn: 'Disposable proof company B', companyNameAr: 'شركة الاختبار الثانية', adminUsername: username, adminPassword: password, seedChartOfAccounts: true });
  assert(createdB.companyId && createdB.companyId !== companyId);
  const b = (await call('POST', '/auth/login', undefined, { username, password, companyCode: companyBCode })).accessToken;
  const screensA = rows(await get('/plugins/screens'));
  const screensB = rows(await call('GET', '/plugins/screens', b));
  for (const id of ['manufacturing', 'agriculture']) {
    assert(screensA.some((r) => r.pluginId === id), `Company A is missing ${id} screens`);
    assert(!screensB.some((r) => r.pluginId === id), `Company B leaked ${id} screens`);
    const denied = await call('GET', `/plugins/${id}/${id === 'manufacturing' ? 'recipes' : 'lands'}`, b, undefined, [403]);
    assert.equal(denied.code, 'PLUGIN_NOT_ENABLED');
  }
  log('company_isolation', { a: companyId, b: createdB.companyId, visibleA: screensA.length, visibleB: screensB.length, blockedRoutes: 2 });

  stage = 'backup and restore company A with add-on data without touching B';
  const marker = await call('POST', '/inventory/items', b, { code: `B-${stamp}`, nameAr: 'صنف الشركة الثانية', nameEn: 'Company B sentinel', unit: 'قطعة', isStockTracked: true });
  await post('/plugins/agriculture/activate', { companyId: createdB.companyId, key: key(/^KYNP1\./, 'plugin', '--plugin', 'agriculture', '--company', createdB.companyId) });
  const bLandName = `أرض الشركة الثانية ${stamp}`;
  await call('POST', '/plugins/agriculture/lands', b, { nameAr: bLandName, area: '2', areaUnit: 'فدان' });
  const landForB = (token) => call('GET', '/plugins/agriculture/lands', token).then((res) => rows(res).find((r) => r.nameAr === bLandName));
  const bLand = await landForB(b);
  assert(bLand, 'Company B needs a real add-on row to guard against cross-company restore');
  const backupRaw = await call('GET', '/backup/download', a, undefined, [200], true);
  const backup = JSON.parse(backupRaw);
  assert.equal(backup.companyId, companyId);
  assert(!backup.rawTables?.['plugin_agriculture.lands_all']?.some((r) => r.name_ar === bLandName), 'Company backup leaked B land');
  const savedLand = backup.rawTables?.['plugin_agriculture.lands_all']?.find((r) => r.name_ar === landName);
  assert(savedLand?.id, 'Company archive omitted its agriculture data');
  assert(backup.rawTables?.['plugin_manufacturing.productions_all']?.length > 0, 'Company archive omitted its production data');
  const extraLand = `بعد النسخة ${stamp}`;
  await agri('lands', { nameAr: extraLand, area: '1', areaUnit: 'فدان' });
  assert(rows(await plugin('agriculture', 'GET', 'lands')).some((r) => r.nameAr === extraLand), 'Post-backup change did not land');
  const upload = (file) => {
    const form = new FormData();
    form.append('file', new Blob([file], { type: 'application/json' }), 'company-proof.json');
    return form;
  };
  // A dotted name does not grant access to an arbitrary schema. Reject both
  // names before replacing any data, even if the row manifest is consistent.
  for (const badName of ['public.lands_all', 'plugin_agriculture.extra.lands_all']) {
    const badFile = { ...backup, rawTables: { ...backup.rawTables, [badName]: [savedLand] } };
    const refusal = await call('POST', '/backup/restore?replace=true', a, upload(JSON.stringify(badFile)), [400]);
    assert.equal(refusal.code, 'BACKUP_FILE_INVALID', `Unexpected handling of ${badName}`);
    assert(rows(await plugin('agriculture', 'GET', 'lands')).some((r) => r.nameAr === extraLand), 'Invalid restore changed company A');
  }
  await call('POST', '/backup/restore?replace=true', a, upload(backupRaw));
  const companyACode = backup.companyCode;
  const aAfter = (await call('POST', '/auth/login', undefined, { username, password, companyCode: companyACode })).accessToken;
  const bAfter = (await call('POST', '/auth/login', undefined, { username, password, companyCode: companyBCode })).accessToken;
  const landAfter = rows(await call('GET', '/plugins/agriculture/lands', aAfter));
  assert(landAfter.some((r) => r.nameAr === landName), 'Saved land not restored');
  const restoredBackup = await call('GET', '/backup/download', aAfter);
  // The table-level values, not only the visible labels, must round-trip.
  // Number series may intentionally be advanced by the restore to avoid reuse.
  for (const table of ['plugin_agriculture.lands_all', 'plugin_agriculture.cycles_all', 'plugin_agriculture.cycle_expenses_all', 'plugin_agriculture.cycle_harvests_all', 'plugin_manufacturing.productions_all']) {
    const order = (data) => [...data].sort((x, y) => String(x.id).localeCompare(String(y.id)));
    assert.deepEqual(order(restoredBackup.rawTables[table]), order(backup.rawTables[table]), `Restore changed ${table}`);
  }
  assert(!landAfter.some((r) => r.nameAr === extraLand), 'Restore did not remove the post-backup change');
  const restoredProduction = rows(await call('GET', '/plugins/manufacturing/productions', aAfter));
  assert(restoredProduction.some((r) => r.number === production.number && fixed(r.unitCost) === '12.5000'), 'Production not restored');
  const unchanged = await call('GET', `/inventory/items/${marker.id}`, bAfter);
  assert.equal(unchanged.id, marker.id); assert.equal(unchanged.code, marker.code); assert.equal(unchanged.nameEn, marker.nameEn);
  assert.deepEqual(await landForB(bAfter), bLand, 'Restoring A changed B add-on data');
  log('backup_restore_isolation', { restoredLand: savedLand.id, restoredProduction: production.number, removedLaterLand: true, unchangedCompanyBItem: marker.id, unchangedCompanyBLand: true, invalidTableNamesRejected: 2 });
  stage = 'a company administrator turns an add-on on for their own company';
  // Company B's administrator is deliberately not a program administrator: the
  // company was created after the first one. This is the person Ahmed is, in
  // his second company, and the screen has to open for them.
  const ownerBefore = rows(await call('GET', '/plugins', aAfter));
  const bPlugins = rows(await call('GET', '/plugins', bAfter));
  assert(bPlugins.length > 0, 'The company administrator sees no installed add-ons');
  for (const plugin of bPlugins) {
    for (const row of plugin.companies ?? []) {
      assert.equal(row.companyId, createdB.companyId, 'The company administrator saw another company’s add-on state');
    }
  }
  const installRefusal = await call('POST', '/plugins/install', bAfter, { packageBase64: 'AAAA' }, [403]);
  assert.equal(installRefusal.code, 'PLUGIN_OWNER_ONLY', 'Installing an add-on was not refused to a company administrator');
  const ownKey = key(/^KYNP1\./, 'plugin', '--plugin', 'manufacturing', '--company', createdB.companyId);
  await call('POST', '/plugins/manufacturing/activate', bAfter, { companyId: createdB.companyId, key: ownKey });
  const afterOwn = rows(await call('GET', '/plugins', bAfter)).find((plugin) => plugin.id === 'manufacturing');
  assert.equal(afterOwn?.companies?.find((row) => row.companyId === createdB.companyId)?.enabled, true,
    'The add-on the company administrator turned on is not enabled for their company');
  const otherKey = key(/^KYNP1\./, 'plugin', '--plugin', 'manufacturing', '--company', companyId);
  const otherRefusal = await call('POST', '/plugins/manufacturing/activate', bAfter, { companyId: companyId, key: otherKey }, [403]);
  assert.equal(otherRefusal.code, 'PLUGIN_OTHER_COMPANY', 'A company administrator was allowed to act on another company');
  // What the first company had before, compared with what it has now: acting on
  // another company must not disturb it, whatever it happens to have switched
  // on at this point in the run.
  const ownerAfter = rows(await call('GET', '/plugins', aAfter));
  const stateFor = (items, company) => items
    .map((plugin) => `${plugin.id}:${plugin.companies?.find((row) => row.companyId === company)?.enabled ?? 'none'}`)
    .sort()
    .join(',');
  assert.equal(stateFor(ownerAfter, companyId), stateFor(ownerBefore, companyId),
    'Acting on the second company changed the first company’s add-ons');
  log('company_admin_addons', {
    companyAdminSaw: bPlugins.length,
    installedForOwnCompany: 'manufacturing',
    installRefused: installRefusal.code,
    otherCompanyRefused: otherRefusal.code,
    firstCompanyUnchanged: stateFor(ownerAfter, companyId),
  });

  stage = 'downloads and a 256-row catalogue inside the installed build';
  // The files a person actually presses a button for, fetched from the
  // installed program's own API, plus a catalogue the size of a real one
  // imported in a single request. This runs against the installed build, not
  // against a test double.
  const downloaded = {};
  for (const kind of ['customers', 'suppliers', 'items']) {
    const file = await fetchBytes(`/import/templates/${kind}`, aAfter);
    assert.equal(file.subarray(0, 2).toString('latin1'), 'PK', `${kind} template is not a spreadsheet`);
    assert(file.length > 4000, `${kind} template is too small: ${file.length} bytes`);
    downloaded[`template_${kind}`] = file.length;
  }
  for (const kind of ['customers', 'suppliers', 'items']) {
    const file = await fetchBytes(`/master-data-backups/${kind}/download`, aAfter);
    assert(file.length > 0 && typeof JSON.parse(file.toString('utf8')) === 'object', `${kind} backup is not JSON`);
    downloaded[`backup_${kind}`] = file.length;
  }
  const companyFile = await fetchBytes('/backup/download', aAfter);
  const companyArchive = JSON.parse(companyFile.toString('utf8'));
  assert.equal(companyArchive.companyId, companyId, 'The company backup belongs to another company');
  downloaded.company_backup = companyFile.length;

  const catalogue = ['Code,Name (English),Name (Arabic),Unit,Sale price,Purchase price,Category code,Barcode,Reorder level'];
  for (let index = 1; index <= 256; index += 1) {
    const n = String(index).padStart(4, '0');
    catalogue.push(`IMP-${stamp}-${n},Imported ${n},مستورد ${n},قطعة,10,7,,,5`);
  }
  const catalogueForm = new FormData();
  catalogueForm.append('file', new Blob([`${catalogue.join('\n')}\n`], { type: 'text/csv' }), 'kayan-items-256.csv');
  const imported = await call('POST', '/import/items?dryRun=false&mode=insert', aAfter, catalogueForm);
  assert.equal(imported.errors?.length ?? 0, 0, `import refused ${imported.errors?.length} row(s): ${JSON.stringify(imported.errors?.slice(0, 3))}`);
  assert.equal(imported.created, 256, `expected 256 imported items, the installed build created ${imported.created}`);
  // The list endpoint pages at 200, so the whole catalogue is counted across
  // its pages rather than trusted from one screenful.
  let listed = 0;
  for (let page = 1; page <= 3; page += 1) {
    const batch = rows(await call('GET', `/inventory/items?q=IMP-${stamp}&pageSize=200&page=${page}`, aAfter));
    listed += batch.length;
    if (batch.length < 200) break;
  }
  assert(listed >= 256, `the installed build lists ${listed} imported items, not 256`);
  // Two things the customer does that the rest of this round did not cover:
  // retrying a draft save must not leave two drafts, and the complete archive
  // the schedule writes has to come back through the program's own restore
  // endpoint - not a company JSON file, and not pg_restore by hand.
  stage = 'a retried draft is not duplicated';
  const idemKey = `installed-proof-${stamp}-draft`;
  const draftBody = {
    invoiceDate: today, warehouseId: wh.id, customerId: customer.id,
    lines: [{ itemId: raw.id, quantity: '1', unitPrice: '10', taxRate: '0' }],
  };
  const sendDraft = async () => {
    const res = await fetch(`${api.href.replace(/\/$/, '')}/sales/invoices`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(160_000),
      headers: { Authorization: `Bearer ${aAfter}`, 'Content-Type': 'application/json', 'Idempotency-Key': idemKey },
      body: JSON.stringify(draftBody),
    });
    const data = await res.json().catch(() => null);
    if (![200, 201].includes(res.status)) throw new Error(`draft save HTTP ${res.status}: ${data?.code ?? ''} ${String(data?.message ?? '').slice(0, 200)}`);
    return data;
  };
  const firstDraft = await sendDraft();
  const retriedDraft = await sendDraft();
  assert.equal(retriedDraft.id, firstDraft.id, 'the retry answered with a different invoice');
  const allSales = rows(await call('GET', '/sales/invoices?pageSize=200', aAfter));
  const draftsWithThatId = allSales.filter((invoice) => invoice.id === firstDraft.id).length;
  assert.equal(draftsWithThatId, 1, `the retry left ${draftsWithThatId} drafts with the same id`);
  log('draft_retry_no_duplicate', { invoiceId: firstDraft.id, number: firstDraft.invoiceNumber ?? firstDraft.number, draftsWithThatId });

  stage = 'the scheduled archive restored through the installed program';
  // The restore stages above replace the session table, so this stage signs in
  // again rather than trusting a token minted before them.
  // Two companies exist by now, so a sign-in has to name the company.
  const scheduleLogin = await call('POST', '/auth/login', undefined, { username, password, companyCode: companyACode });
  const scheduleToken = scheduleLogin.accessToken;
  const scheduledRuns = await call('POST', '/backup/schedule/run', scheduleToken, {});
  assert(Array.isArray(scheduledRuns) && scheduledRuns.length > 0, 'the schedule run answered with nothing');
  const scheduledRun = scheduledRuns[0];
  assert.equal(scheduledRun.status, 'SUCCESS', `the scheduled run ended ${scheduledRun.status}: ${scheduledRun.message ?? ''}`);
  const archiveName = scheduledRun.fileName;
  assert(archiveName && archiveName !== '-', 'the scheduled run recorded no file name');
  // The schedule writes a complete machine backup, and its routes are the
  // complete-backup controller's (backup/complete), not the legacy pg_dump one.
  const archiveCheck = await call('POST', `/backup/complete/${encodeURIComponent(archiveName)}/verify`, scheduleToken, {});
  assert(archiveCheck?.ok === true, 'the archive the schedule wrote did not pass verification');
  // A row the archive cannot hold, so the restore has to take it away again.
  // Written with the same fresh session: the earlier token died with the
  // session table the restore replaced.
  const afterArchive = await call('POST', '/parties/customers', scheduleToken, {
    code: `AFTERBK-${stamp}`, nameEn: `After backup ${stamp}`, nameAr: `بعد النسخة ${stamp}`,
  });
  await call('POST', '/backup/complete/restore', scheduleToken, {
    fileName: archiveName, confirm: true, confirmPhrase: 'RESTORE',
  });
  const relogin = await call('POST', '/auth/login', undefined, { username, password, companyCode: companyACode });
  const restored = relogin.accessToken;
  const restoredCustomers = rows(await call('GET', '/parties/customers?pageSize=200', restored));
  assert(!restoredCustomers.some((row) => row.code === afterArchive.code), 'the restore kept a row the archive never had');
  assert(restoredCustomers.some((row) => row.code === customer.code), 'the restore lost the customer the archive held');
  log('scheduled_archive_restore', {
    archive: archiveName, sizeBytes: scheduledRun.sizeBytes ?? null,
    customersAfterRestore: restoredCustomers.length, removedAfterArchiveRow: afterArchive.code,
    keptCustomer: customer.code,
  });
  log('downloads_and_import', { ...downloaded, importedItems: imported.created, importErrors: 0, totalRows: imported.totalRows, listed });
} catch (error) {
  console.error(`INSTALLED_PROOF_FAIL ${stage}: ${error.message}`);
  process.exitCode = 1;
}
