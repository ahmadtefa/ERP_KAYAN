#!/usr/bin/env node
/**
 * The full accounting lifecycle, hand-computed end to end.
 *
 *   node backend/scripts/scenario-accounting-reconciliation.mjs [apiBaseUrl]
 *
 * One company year (2024, a year no other script touches) whose every
 * figure is known before anything runs:
 *
 *   capital in 150,000 · an asset bought for 120,000 (salvage 12,000,
 *   60 months → 1,800 a month), depreciated 3 months, sold for 120,000
 *   (gain 5,400) · a small asset (1,200 / 200 / 10) depreciated to its
 *   salvage floor and no further · buy 10 @ 100, pay 500 of 1,140 ·
 *   sell 4 @ 150, collect 300 of 684 · return 1 to us, 2 to the
 *   supplier · settle both · an unallocated advance of 250 · rent 300.
 *
 * The year closes at a 1,150 loss (revenue 5,850 incl. the disposal
 * gain, expenses 7,000), equity 148,850, cash 148,351 — and every
 * statement must tell that same story: trial balance, ledgers, equity
 * changes against the balance sheet, cash-flow sections against the
 * cash ledger, both subledgers against their control accounts,
 * inventory valuation against the inventory account, the asset
 * register against its ledger accounts. Then the year closes, 2025
 * opens on its balances, the closed year refuses new writing, and a
 * reversal lands in the open present.
 *
 * Runs in CI right after scenario-accounting, whose guarded reset
 * leaves a fresh company — so the fixed-asset and valuation figures
 * are this scenario's own, on real PostgreSQL, nothing mocked.
 */
import ExcelJS from 'exceljs';
import { resolveScenarioDay, runDay, shiftDay } from '../../scripts/lib/scenario-day.mjs';

const API = process.argv[2] ?? process.env.APP_URL ?? 'http://127.0.0.1:3000/api/v1';
const USERNAME = process.env.ADMIN_USERNAME ?? 'admin';
const PASSWORD = process.env.ADMIN_PASSWORD ?? 'Admin@12345';

const results = [];
let token = '';
const stamp = String(Date.now()).slice(-6);
// Line tax is explicit on purpose: a line that carries no rate is charged
// nothing, so a scenario that hand-computes 14% has to state it.
const VAT = '14';
const YEAR_FROM = '2024-01-01';
const YEAR_TO = '2024-12-31';
// The day this scenario writes with. It starts as the run's own and is replaced, once
// the program answers, with the program's company day: a posting is dated by the
// company's own calendar (Africa/Cairo unless the company says otherwise), and on a
// UTC runner the two disagree between 22:00 and 24:00 UTC - which is how a reversal
// dated the company's tomorrow fell outside a window that ended on the runner's today,
// and the trial balance read the mirror without its document.
let today = runDay();

const money = (value) => Number(Number(value ?? 0).toFixed(4));
const near = (a, b, tolerance = 0.005) => Math.abs(money(a) - money(b)) <= tolerance;

function check(name, ok, detail) {
  results.push({ name, ok: Boolean(ok), detail: detail ?? '' });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

let financeToken = '';
let stampF = '';
let financePassword = '';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function api(path, options = {}) {
  const headers = { ...(options.headers ?? {}) };
  if (token && !options.noAuth) headers.Authorization = `Bearer ${token}`;
  // Company-wide totals are returned only to the finance and general manager
  // roles (technical administration is not a financial role, even for a super
  // admin), so report and export reads use the finance manager's session.
  // Writes and every assertion value are unchanged.
  if (financeToken && !options.noAuth && /^\/(reports|exports\/|auth\/download-ticket)/.test(path)) {
    headers.Authorization = `Bearer ${financeToken}`;
  }
  if (options.json !== undefined) headers['Content-Type'] = 'application/json';
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch(`${API}${path}`, {
      method: options.method ?? 'GET',
      headers,
      body: options.json !== undefined ? JSON.stringify(options.json) : options.body,
    });
    if (options.binary) {
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (response.status !== 429 || attempt >= 6) {
        return {
          status: response.status,
          bytes: bytes.length,
          contentType: response.headers.get('content-type') ?? '',
        };
      }
      await sleep(6000);
      continue;
    }
    const contentType = response.headers.get('content-type') ?? '';
    const data = contentType.includes('application/json')
      ? await response.json().catch(() => null)
      : await response.text();
    if (response.status !== 429 || attempt >= 6) {
      return { status: response.status, data };
    }
    // The script before this one deliberately trips the login limiter;
    // wait out whatever window it names instead of failing on it.
    const wait = Number(/(\d+)\s*second/.exec(String(data?.detail ?? ''))?.[1] ?? 5) + 1;
    await sleep(Math.min(wait, 90) * 1000);
  }
}

async function must(label, path, options) {
  const response = await api(path, options);
  if (response.status >= 200 && response.status < 300) return response.data;
  check(label, false, `${response.status} ${JSON.stringify(response.data)?.slice(0, 240)}`);
  return null;
}

async function mustRefuse(label, path, options) {
  const response = await api(path, options);
  check(
    label,
    response.status >= 400 && response.status < 500,
    `status ${response.status} ${JSON.stringify(response.data)?.slice(0, 200)}`,
  );
  return response;
}

let chart = [];
const code = (c) => chart.find((row) => row.code === c)?.id;

async function trialBalance(fromDate, toDate) {
  return (await api(`/reports/trial-balance?from=${fromDate}&to=${toDate}`)).data;
}
const rowOf = (trial, c) => (trial?.rows ?? []).find((r) => r.code === c);
const closingOf = (trial, c) => money(rowOf(trial, c)?.closing ?? 0);
const openingOf = (trial, c) => money(rowOf(trial, c)?.opening ?? 0);
const yearTrial = () => trialBalance(YEAR_FROM, YEAR_TO);

function quantityOf(data, itemId) {
  const rows = Array.isArray(data) ? data : data?.items ?? data?.balances ?? [];
  const row = rows.find((entry) => entry.itemId === itemId || entry.item?.id === itemId);
  return money(row?.quantity ?? 0);
}

async function postManualEntry(label, entryDate, lines) {
  const entry = await must(label, '/accounting/journal-entries', {
    method: 'POST',
    json: { entryDate, description: `${label} ${stamp}`, lines },
  });
  if (!entry) return null;
  await api(`/accounting/journal-entries/${entry.id}/submit`, { method: 'POST' });
  await must(`${label} — approved`, `/accounting/journal-entries/${entry.id}/approve`, { method: 'POST' });
  const posted = await must(`${label} — posted`, `/accounting/journal-entries/${entry.id}/post`, { method: 'POST' });
  return posted ?? entry;
}

async function addAccount(codeValue, name, type, parentCode, cashFlowClass) {
  return must(`add ledger account ${codeValue}`, '/accounting/chart-of-accounts', {
    method: 'POST',
    json: {
      code: codeValue,
      nameEn: `${name} ${stamp}`,
      nameAr: `${name} ${stamp}`,
      type,
      parentId: code(parentCode),
      isPostable: true,
      ...(cashFlowClass ? { cashFlowClass } : {}),
    },
  });
}

async function main() {
  console.log(`Accounting lifecycle scenario against ${API}\n`);

  const login = await api('/auth/login', {
    method: 'POST',
    json: { username: USERNAME, password: PASSWORD },
    noAuth: true,
  });
  token = login.data?.accessToken ?? '';
  check('sign in as the administrator', login.status < 300 && Boolean(token), `status ${login.status}`);
  if (!token) return false;

  // Ask the program for the day it keeps, so every date this scenario writes and every
  // window it reads is on one calendar - the company's, not the runner's.
  const scenario = await resolveScenarioDay(
    async () => (await api('/reports/reconciliation-center')).data?.asOf,
  );
  today = scenario.day;
  console.log(`company day ${today} (${scenario.source === 'program' ? 'from the program' : 'run day, the program did not answer'})\n`);

  const roleList = await api('/admin/roles');
  let financeRole = roleList.data?.items?.find((r) => r.code === 'FINANCE_MANAGER');
  // The preceding disposable accounting scenario exercises reset + initial
  // setup, which recreates base roles only. This scenario owns its reader
  // fixture instead of depending on the seed having run after that reset.
  if (!financeRole) {
    const catalogue = await api('/admin/permissions');
    const codes = (catalogue.data?.items ?? []).map((p) => p.code);
    const createdRole = await api('/admin/roles', {
      method: 'POST',
      json: { code: 'FINANCE_MANAGER', nameEn: 'Scenario finance manager',
        nameAr: 'مدير مالي للاختبار', permissions: codes },
    });
    financeRole = createdRole.status < 300 ? createdRole.data : null;
  }
  check('the finance manager reader fixture exists', Boolean(financeRole?.id), `roles ${roleList.data?.items?.length}`);
  const branchList = await api('/company/branches');
  const branchRows = branchList.data?.items ?? branchList.data ?? [];
  stampF = Date.now().toString(36);
  financePassword = `Finance@${stampF}9x`;
  const financeCreated = financeRole?.id
    ? await api('/admin/users', {
        method: 'POST',
        json: {
          username: `e2e-finance-${stampF}`, fullNameEn: `Finance ${stampF}`, fullNameAr: `مالية ${stampF}`,
          password: financePassword, roleIds: [financeRole.id], branchIds: branchRows.map((b) => b.id),
        },
      })
    : { status: 0 };
  check('create a finance manager user', financeCreated.status < 300, `status ${financeCreated.status}`);
  const financeLogin = await api('/auth/login', {
    method: 'POST', noAuth: true, json: { username: `e2e-finance-${stampF}`, password: financePassword },
  });
  financeToken = financeLogin.data?.accessToken ?? '';
  check('the finance manager can sign in', financeLogin.status === 201 && Boolean(financeToken), `status ${financeLogin.status}`);

  await must('set the VAT rate to 14% for known figures', '/accounting/settings', {
    method: 'PATCH',
    json: { taxRate: '14', allowNegativeStock: false },
  });
  // Read it straight back: this run computes every figure below by hand from
  // a 14% rate, so a patch that did not land has to say so here rather than
  // surface as a dozen unrelated arithmetic differences later.
  const policy = await api('/accounting/settings');
  check(
    'the 14% rate reads back before any figure depends on it',
    policy.status === 200 && Number(policy.data?.taxRate) === 14,
    `status ${policy.status}, tax ${policy.data?.taxRate}`,
  );

  const chartResponse = await api('/accounting/chart-of-accounts');
  chart = chartResponse.data?.items ?? [];
  for (const needed of ['1101', '1103', '1104', '1105', '1201', '1203', '2101', '2103', '3101', '3102', '4101', '4103', '5101', '5103', '5105']) {
    if (!code(needed)) {
      check(`the chart of accounts contains account ${needed}`, false, 'missing: is the database seeded?');
      return false;
    }
  }

  // The IAS 7 classes are the accountant's decision, made per account.
  // Make them now, the way an accountant would on day one.
  for (const [c, cls] of [
    ['4101', 'OPERATING'], ['4103', 'OPERATING'], ['5103', 'OPERATING'],
    ['1103', 'OPERATING'], ['2101', 'OPERATING'], ['3101', 'FINANCING'],
  ]) {
    await must(`classify ${c} as ${cls}`, `/accounting/chart-of-accounts/${code(c)}`, {
      method: 'PATCH',
      json: { cashFlowClass: cls },
    });
  }

  // ── own ledger accounts, so every figure below is this scenario's ──────
  const cashCode = `1101.REC${stamp}`;
  const assetCode = `1201.REC${stamp}`;
  const accumCode = `1203.REC${stamp}`;
  const deprCode = `5105.REC${stamp}`;
  const cashLedger = await addAccount(cashCode, 'Lifecycle cash', 'ASSET', '1101');
  const assetLedger = await addAccount(assetCode, 'Lifecycle plant', 'ASSET', '1201', 'INVESTING');
  const accumLedger = await addAccount(accumCode, 'Lifecycle accumulated depreciation', 'ASSET', '1203', 'INVESTING');
  const deprLedger = await addAccount(deprCode, 'Lifecycle depreciation expense', 'EXPENSE', '5105');
  if (!cashLedger || !assetLedger || !accumLedger || !deprLedger) return false;
  const cashAccount = await must('open a cash box', '/cash/accounts', {
    method: 'POST',
    json: {
      code: `RECBOX-${stamp}`,
      nameEn: `Lifecycle cash box ${stamp}`,
      nameAr: `خزينة دورة الحياة ${stamp}`,
      kind: 'CASH',
      accountId: cashLedger.id,
    },
  });
  if (!cashAccount) return false;

  const period = await must('open the 2024 fiscal year', '/accounting/fiscal-periods', {
    method: 'POST',
    json: {
      code: `REC-${stamp}`,
      nameEn: `Lifecycle year ${stamp}`,
      nameAr: `سنة دورة الحياة ${stamp}`,
      startDate: YEAR_FROM,
      endDate: YEAR_TO,
    },
  });
  if (!period) return false;

  const customer = await must('create a customer', '/parties/customers', {
    method: 'POST',
    json: { code: `REC-C-${stamp}`, nameEn: `Lifecycle customer ${stamp}`, nameAr: `عميل دورة الحياة ${stamp}`, paymentTermDays: 30 },
  });
  const supplier = await must('create a supplier', '/parties/suppliers', {
    method: 'POST',
    json: { code: `REC-S-${stamp}`, nameEn: `Lifecycle supplier ${stamp}`, nameAr: `مورد دورة الحياة ${stamp}`, paymentTermDays: 30 },
  });
  const category = await must('create a category', '/inventory/categories', {
    method: 'POST',
    json: { code: `REC-CAT-${stamp}`, nameEn: `Lifecycle category ${stamp}`, nameAr: `تصنيف ${stamp}` },
  });
  const item = await must('create a stocked item', '/inventory/items', {
    method: 'POST',
    json: {
      code: `REC-I-${stamp}`,
      nameEn: `Lifecycle item ${stamp}`,
      nameAr: `صنف دورة الحياة ${stamp}`,
      unit: 'PCS',
      isStockTracked: true,
      salePrice: '150',
      purchasePrice: '100',
      categoryId: category?.id,
    },
  });
  if (!customer || !supplier || !item) return false;

  // ── 1. balance is not optional; capital opens the year ─────────────────
  await mustRefuse('an unbalanced entry is refused (100 against 90)', '/accounting/journal-entries', {
    method: 'POST',
    json: {
      entryDate: '2024-01-02',
      description: `Unbalanced ${stamp}`,
      lines: [
        { accountId: cashLedger.id, debit: '100' },
        { accountId: code('3101'), credit: '90' },
      ],
    },
  });
  const capital = await postManualEntry('the owner puts in 150,000 of capital', '2024-01-02', [
    { accountId: cashLedger.id, debit: '150000' },
    { accountId: code('3101'), credit: '150000' },
  ]);
  if (!capital) return false;
  await mustRefuse(
    'posting the same entry a second time is refused',
    `/accounting/journal-entries/${capital.id}/post`,
    { method: 'POST' },
  );

  // ── 2. fixed assets: register, activation, depreciation, disposal ──────
  const machine = await must('register the machine as a draft asset', '/fixed-assets', {
    method: 'POST',
    json: {
      code: `FA-M-${stamp}`,
      nameEn: `Lifecycle machine ${stamp}`,
      nameAr: `ماكينة دورة الحياة ${stamp}`,
      category: 'Machinery',
      purchaseDate: '2024-01-01',
      inServiceDate: '2024-01-01',
      supplierId: supplier.id,
      cost: '120000',
      salvageValue: '12000',
      usefulLifeMonths: 60,
      assetAccountId: assetLedger.id,
      accumulatedAccountId: accumLedger.id,
      expenseAccountId: deprLedger.id,
    },
  });
  if (!machine) return false;
  check(
    'a draft asset carries cost and book value but no ledger effect yet',
    machine.status === 'DRAFT' && near(machine.bookValue, 120000) && near(closingOf(await yearTrial(), assetCode), 0),
    `status ${machine.status}, book value ${machine.bookValue}`,
  );
  const activated = await must('activate the machine (posts the acquisition)', `/fixed-assets/${machine.id}/activate`, {
    method: 'POST',
    json: { fundingAccountId: cashLedger.id, date: '2024-01-03' },
  });
  check(
    'activation debited the asset account and credited cash',
    activated?.status === 'ACTIVE' &&
      near(closingOf(await yearTrial(), assetCode), 120000) &&
      near(closingOf(await yearTrial(), cashCode), 30000),
    `asset ${closingOf(await yearTrial(), assetCode)}, cash ${closingOf(await yearTrial(), cashCode)}`,
  );
  await mustRefuse('activating the same asset twice is refused', `/fixed-assets/${machine.id}/activate`, {
    method: 'POST',
    json: { fundingAccountId: cashLedger.id, date: '2024-01-03' },
  });
  await mustRefuse('editing an active asset is refused', `/fixed-assets/${machine.id}`, {
    method: 'PATCH',
    json: { cost: '1' },
  });

  const janRun = await must('run January depreciation', '/fixed-assets/depreciation-runs', {
    method: 'POST',
    json: { period: '2024-01', assetIds: [machine.id] },
  });
  check(
    'straight line: (120,000 − 12,000) / 60 = 1,800 for the month',
    near(janRun?.depreciated?.[0]?.amount, 1800) && near(janRun?.run?.totalAmount, 1800),
    `charged ${janRun?.depreciated?.[0]?.amount}`,
  );
  const cashBeforeRetry = closingOf(await yearTrial(), cashCode);
  await mustRefuse('running January depreciation again is refused', '/fixed-assets/depreciation-runs', {
    method: 'POST',
    json: { period: '2024-01', assetIds: [machine.id] },
  });
  const afterRetry = await api(`/fixed-assets/${machine.id}`);
  check(
    'the refused second run changed nothing',
    near(afterRetry.data?.accumulatedDepreciation, 1800) &&
      near(closingOf(await yearTrial(), accumCode), -1800) &&
      near(closingOf(await yearTrial(), cashCode), cashBeforeRetry),
    `accumulated ${afterRetry.data?.accumulatedDepreciation}, ledger ${closingOf(await yearTrial(), accumCode)}`,
  );
  for (const month of ['2024-02', '2024-03']) {
    await must(`run ${month} depreciation`, '/fixed-assets/depreciation-runs', {
      method: 'POST',
      json: { period: month, assetIds: [machine.id] },
    });
  }

  // A small asset to prove the salvage floor: 100 a month for 10 months.
  const tool = await must('register a small tool', '/fixed-assets', {
    method: 'POST',
    json: {
      code: `FA-T-${stamp}`,
      nameEn: `Lifecycle tool ${stamp}`,
      nameAr: `عدة ${stamp}`,
      purchaseDate: '2024-01-01',
      inServiceDate: '2024-01-01',
      cost: '1200',
      salvageValue: '200',
      usefulLifeMonths: 10,
      assetAccountId: assetLedger.id,
      accumulatedAccountId: accumLedger.id,
      expenseAccountId: deprLedger.id,
    },
  });
  if (!tool) return false;
  await must('activate the tool', `/fixed-assets/${tool.id}/activate`, {
    method: 'POST',
    json: { fundingAccountId: cashLedger.id, date: '2024-01-03' },
  });
  for (const month of ['2024-01', '2024-02', '2024-03', '2024-04', '2024-05', '2024-06', '2024-07', '2024-08', '2024-09', '2024-10']) {
    await must(`depreciate the tool for ${month}`, '/fixed-assets/depreciation-runs', {
      method: 'POST',
      json: { period: month, assetIds: [tool.id] },
    });
  }
  const toolDone = await api(`/fixed-assets/${tool.id}`);
  check(
    'book value stops exactly at salvage and the asset is fully depreciated',
    near(toolDone.data?.bookValue, 200) && toolDone.data?.status === 'FULLY_DEPRECIATED',
    `book value ${toolDone.data?.bookValue}, status ${toolDone.data?.status}`,
  );
  await mustRefuse('an eleventh month has nothing left to charge', '/fixed-assets/depreciation-runs', {
    method: 'POST',
    json: { period: '2024-11', assetIds: [tool.id] },
  });
  const toolAfter = await api(`/fixed-assets/${tool.id}`);
  check(
    'book value never fell below salvage',
    near(toolAfter.data?.bookValue, 200),
    `book value ${toolAfter.data?.bookValue}`,
  );

  // ── 3. trading: buy, part-pay, sell, part-collect, rent ────────────────
  const purchase = await must('buy 10 units at 100 on credit', '/purchases/invoices', {
    method: 'POST',
    json: {
      invoiceDate: '2024-02-01',
      supplierId: supplier.id,
      lines: [{ itemId: item.id, quantity: '10', unitPrice: '100', taxRate: VAT }],
    },
  });
  if (!purchase) return false;
  await must('post the purchase invoice', `/purchases/invoices/${purchase.id}/post`, { method: 'POST' });
  let trial = await yearTrial();
  check(
    'the purchase posted inventory 1,000, VAT 140, payable 1,140',
    near(closingOf(trial, '1104'), 1000) && near(closingOf(trial, '1105'), 140) && near(closingOf(trial, '2101'), -1140),
    `inventory ${closingOf(trial, '1104')}, VAT ${closingOf(trial, '1105')}, payable ${closingOf(trial, '2101')}`,
  );

  const partPay = await must('pay the supplier 500', '/cash/vouchers', {
    method: 'POST',
    json: {
      kind: 'PAYMENT',
      voucherDate: '2024-02-10',
      cashAccountId: cashAccount.id,
      supplierId: supplier.id,
      amount: '500',
      allocations: [{ purchaseInvoiceId: purchase.id, amount: '500' }],
    },
  });
  if (!partPay) return false;
  await must('post the part payment', `/cash/vouchers/${partPay.id}/post`, { method: 'POST' });

  const sale = await must('sell 4 units at 150 on credit', '/sales/invoices', {
    method: 'POST',
    json: {
      invoiceDate: '2024-03-01',
      dueDate: '2024-03-31',
      customerId: customer.id,
      lines: [{ itemId: item.id, quantity: '4', unitPrice: '150', taxRate: VAT }],
    },
  });
  if (!sale) return false;
  await must('post the sales invoice', `/sales/invoices/${sale.id}/post`, { method: 'POST' });
  trial = await yearTrial();
  check(
    'the sale posted revenue 600, VAT 84, COGS 400 and a 684 receivable',
    near(closingOf(trial, '4101'), -600) &&
      near(closingOf(trial, '2103'), -84) &&
      near(closingOf(trial, '5101'), 400) &&
      near(closingOf(trial, '1103'), 684) &&
      near(closingOf(trial, '1104'), 600),
    `revenue ${closingOf(trial, '4101')}, COGS ${closingOf(trial, '5101')}, receivable ${closingOf(trial, '1103')}, inventory ${closingOf(trial, '1104')}`,
  );

  const partReceipt = await must('collect 300 of the 684', '/cash/vouchers', {
    method: 'POST',
    json: {
      kind: 'RECEIPT',
      voucherDate: '2024-03-05',
      cashAccountId: cashAccount.id,
      customerId: customer.id,
      amount: '300',
      allocations: [{ salesInvoiceId: sale.id, amount: '300' }],
    },
  });
  if (!partReceipt) return false;
  await must('post the part collection', `/cash/vouchers/${partReceipt.id}/post`, { method: 'POST' });

  const rent = await postManualEntry('pay the rent', '2024-03-06', [
    { accountId: code('5103'), debit: '300' },
    { accountId: cashLedger.id, credit: '300' },
  ]);
  if (!rent) return false;

  // ── 4. returns both ways; the subledgers must follow ───────────────────
  const saleDetail = await api(`/sales/invoices/${sale.id}`);
  const saleLineId = saleDetail.data?.lines?.[0]?.id;
  const creditNote = await must('credit note for 1 returned unit', '/returns/sales', {
    method: 'POST',
    json: {
      originalInvoiceId: sale.id,
      returnDate: '2024-03-10',
      reason: 'Damaged on delivery',
      lines: [{ originalLineId: saleLineId, quantity: '1' }],
    },
  });
  if (creditNote) {
    await must('post the credit note', `/returns/sales/${creditNote.id}/post`, { method: 'POST' });
  }
  const purchaseDetail = await api(`/purchases/invoices/${purchase.id}`);
  const purchaseLineId = purchaseDetail.data?.lines?.[0]?.id;
  const debitNote = await must('debit note for 2 units back to the supplier', '/returns/purchases', {
    method: 'POST',
    json: {
      originalInvoiceId: purchase.id,
      returnDate: '2024-03-12',
      reason: 'Not the ordered quality',
      lines: [{ originalLineId: purchaseLineId, quantity: '2' }],
    },
  });
  if (debitNote) {
    await must('post the debit note', `/returns/purchases/${debitNote.id}/post`, { method: 'POST' });
  }
  trial = await yearTrial();
  check(
    'returns moved stock and ledgers back: 5 units, inventory 500, COGS 300',
    near(quantityOf((await api(`/inventory/stock?itemId=${item.id}`)).data, item.id), 5) &&
      near(closingOf(trial, '1104'), 500) &&
      near(closingOf(trial, '5101'), 300),
    `inventory ${closingOf(trial, '1104')}, COGS ${closingOf(trial, '5101')}`,
  );
  const custRow = ((await api(`/reports/customer-balances?asOf=${today}`)).data?.rows ?? [])
    .find((r) => r.customerId === customer.id);
  const suppRow = ((await api(`/reports/supplier-balances?asOf=${today}`)).data?.rows ?? [])
    .find((r) => r.supplierId === supplier.id);
  check(
    'the customer subledger subtracts the credit note: 684 − 171 − 300 = 213',
    near(custRow?.balance, 213) && near(closingOf(trial, '1103'), 213),
    `subledger ${custRow?.balance}, control ${closingOf(trial, '1103')}`,
  );
  check(
    'the supplier subledger subtracts the debit note: 1,140 − 228 − 500 = 412',
    near(suppRow?.balance, 412) && near(closingOf(trial, '2101'), -412),
    `subledger ${suppRow?.balance}, control ${closingOf(trial, '2101')}`,
  );

  // ── 5. settle; reconcile; an advance; the control-account guard ────────
  const finalReceipt = await must('collect the remaining 213', '/cash/vouchers', {
    method: 'POST',
    json: {
      kind: 'RECEIPT',
      voucherDate: '2024-04-01',
      cashAccountId: cashAccount.id,
      customerId: customer.id,
      amount: '213',
      allocations: [{ salesInvoiceId: sale.id, amount: '213' }],
    },
  });
  if (!finalReceipt) return false;
  await must('post the final collection', `/cash/vouchers/${finalReceipt.id}/post`, { method: 'POST' });
  const finalPay = await must('pay the remaining 412', '/cash/vouchers', {
    method: 'POST',
    json: {
      kind: 'PAYMENT',
      voucherDate: '2024-04-01',
      cashAccountId: cashAccount.id,
      supplierId: supplier.id,
      amount: '412',
      allocations: [{ purchaseInvoiceId: purchase.id, amount: '412' }],
    },
  });
  if (!finalPay) return false;
  await must('post the final payment', `/cash/vouchers/${finalPay.id}/post`, { method: 'POST' });

  for (const side of ['receivables', 'payables']) {
    const rec = (await api(`/reports/${side}-reconciliation?asOf=${today}`)).data;
    check(
      `${side} reconciliation is exact after settlement`,
      near(rec?.difference, 0) && near(rec?.unexplained, 0) && near(rec?.advances, 0) && rec?.isReconciled === true,
      `control ${rec?.controlBalance}, subledger ${rec?.subledger?.total}, unexplained ${rec?.unexplained}`,
    );
  }

  const advance = await must('take a 250 advance with no invoice', '/cash/vouchers', {
    method: 'POST',
    json: {
      kind: 'RECEIPT',
      voucherDate: '2024-04-02',
      cashAccountId: cashAccount.id,
      customerId: customer.id,
      amount: '250',
      allocations: [],
    },
  });
  if (!advance) return false;
  await must('post the advance', `/cash/vouchers/${advance.id}/post`, { method: 'POST' });
  const recAdvance = (await api(`/reports/receivables-reconciliation?asOf=${today}`)).data;
  check(
    'the advance shows as money held, fully explaining the difference',
    near(recAdvance?.advances, 250) && near(recAdvance?.difference, -250) && near(recAdvance?.unexplained, 0),
    `advances ${recAdvance?.advances}, difference ${recAdvance?.difference}, unexplained ${recAdvance?.unexplained}`,
  );
  await mustRefuse('a manual entry straight onto the receivable control is refused', '/accounting/journal-entries', {
    method: 'POST',
    json: {
      entryDate: '2024-04-03',
      description: `Stray control posting ${stamp}`,
      lines: [
        { accountId: code('1103'), debit: '10' },
        { accountId: code('4101'), credit: '10' },
      ],
    },
  });

  // ── 6. disposal: cost 120,000, accumulated 5,400, sold for 120,000 ─────
  const disposed = await must('sell the machine for 120,000', `/fixed-assets/${machine.id}/dispose`, {
    method: 'POST',
    json: { date: '2024-04-01', proceeds: '120000', proceedsAccountId: cashLedger.id },
  });
  check(
    'disposal gain is proceeds − book value: 120,000 − 114,600 = 5,400',
    near(disposed?.disposal?.gainOrLoss, 5400) &&
      near(disposed?.disposal?.bookValue, 114600) &&
      disposed?.status === 'DISPOSED',
    `gain ${disposed?.disposal?.gainOrLoss}, book value was ${disposed?.disposal?.bookValue}`,
  );
  const register = (await api('/fixed-assets/reports/summary')).data;
  check(
    'the register ties to the ledger after disposal (tool only: 1,200 / 1,000 / 200)',
    near(register?.totals?.cost, 1200) &&
      near(register?.totals?.accumulatedDepreciation, 1000) &&
      near(register?.totals?.bookValue, 200) &&
      (register?.assetAccounts ?? []).every((r) => near(r.difference, 0)) &&
      (register?.accumulatedAccounts ?? []).every((r) => near(r.difference, 0)),
    `cost ${register?.totals?.cost}, accumulated ${register?.totals?.accumulatedDepreciation}, differences ${JSON.stringify([...(register?.assetAccounts ?? []), ...(register?.accumulatedAccounts ?? [])].map((r) => r.difference))}`,
  );

  // ── 7. every statement tells the same story ────────────────────────────
  trial = await yearTrial();
  check('the trial balance balances', near(trial?.totals?.difference, 0), `difference ${trial?.totals?.difference}`);
  check(
    'the trial balance carries the hand-computed closings',
    near(closingOf(trial, cashCode), 148351) &&
      near(closingOf(trial, '1103'), -250) &&
      near(closingOf(trial, '1104'), 500) &&
      near(closingOf(trial, '3101'), -150000) &&
      near(closingOf(trial, '4101'), -600),
    `cash ${closingOf(trial, cashCode)}, AR ${closingOf(trial, '1103')}, inventory ${closingOf(trial, '1104')}, capital ${closingOf(trial, '3101')}`,
  );
  {
    // Heading subtotals must equal the sum of the postable rows beneath
    // them — and exist for headings only, so nothing is counted twice.
    const chartNow = (await api('/accounting/chart-of-accounts')).data?.items ?? [];
    const childrenOf = new Map();
    for (const a of chartNow) {
      if (a.parentId) childrenOf.set(a.parentId, [...(childrenOf.get(a.parentId) ?? []), a]);
    }
    const subtreeClosing = (id, seen = new Set()) => {
      if (seen.has(id)) return 0;
      seen.add(id);
      let sum = money(rowOf(trial, chartNow.find((a) => a.id === id)?.code ?? '')?.closing ?? 0);
      for (const child of childrenOf.get(id) ?? []) sum = money(sum + subtreeClosing(child.id, seen));
      return sum;
    };
    const groups = trial?.groups ?? [];
    const allRight =
      groups.length > 0 &&
      groups.every((g) => near(g.closing, subtreeClosing(g.accountId))) &&
      groups.every((g) => {
        const acc = chartNow.find((a) => a.id === g.accountId);
        return acc && acc.isPostable === false;
      });
    check(
      'trial-balance heading subtotals equal their leaves and cover headings only',
      allRight,
      `${groups.length} subtotal rows, e.g. ${groups[0]?.code} = ${groups[0]?.closing}`,
    );
  }
  for (const [label, c, accountId] of [
    ['cash', cashCode, cashLedger.id],
    ['revenue', '4101', code('4101')],
    ['capital', '3101', code('3101')],
  ]) {
    const ledger = await api(`/reports/account-ledger/${accountId}?from=${YEAR_FROM}&to=${YEAR_TO}`);
    check(
      `the ${label} ledger closing equals its trial-balance closing`,
      ledger.status === 200 && near(ledger.data?.closing, closingOf(trial, c)),
      `ledger ${ledger.data?.closing}, trial balance ${closingOf(trial, c)}`,
    );
  }

  const equity = (await api(`/reports/equity-changes?from=${YEAR_FROM}&to=${YEAR_TO}`)).data;
  const balanceSheet = (await api(`/reports/balance-sheet?asOf=${YEAR_TO}`)).data;
  check(
    'equity: 0 − 1,150 (loss incl. 5,400 gain) + 150,000 = 148,850',
    near(equity?.totals?.resultForPeriod, -1150) &&
      near(equity?.totals?.otherMovements, 150000) &&
      near(equity?.totals?.closing, 148850) &&
      near(equity?.totals?.difference, 0),
    `result ${equity?.totals?.resultForPeriod}, closing ${equity?.totals?.closing}`,
  );
  check(
    'equity closing equals balance-sheet equity; the balance sheet balances',
    near(equity?.totals?.closing, balanceSheet?.totals?.equity) &&
      near(balanceSheet?.totals?.difference, 0) &&
      balanceSheet?.isBalanced === true,
    `statement ${equity?.totals?.closing}, balance sheet ${balanceSheet?.totals?.equity}`,
  );

  const cashFlow = (await api(`/reports/cash-flow?from=${YEAR_FROM}&to=${YEAR_TO}`)).data;
  const sectionNet = (name) =>
    money((cashFlow?.sections ?? []).find((s) => s.cashFlowClass === name)?.net ?? 0);
  check(
    'cash flow: opening 0 + net 148,351 = closing, equal to the cash ledger',
    near(cashFlow?.totals?.opening, 0) &&
      near(cashFlow?.totals?.closing, 148351) &&
      near(cashFlow?.totals?.closing, closingOf(trial, cashCode)),
    `opening ${cashFlow?.totals?.opening}, closing ${cashFlow?.totals?.closing}, ledger ${closingOf(trial, cashCode)}`,
  );
  check(
    'IAS 7 sections: operating 4,951, investing −6,600, financing 150,000, unclassified 0',
    near(sectionNet('operating'), 4951) &&
      near(sectionNet('investing'), -6600) &&
      near(sectionNet('financing'), 150000) &&
      near(sectionNet('unclassified'), 0) &&
      near(
        sectionNet('operating') + sectionNet('investing') + sectionNet('financing') + sectionNet('unclassified'),
        cashFlow?.totals?.net,
      ),
    `operating ${sectionNet('operating')}, investing ${sectionNet('investing')}, financing ${sectionNet('financing')}, unclassified ${sectionNet('unclassified')}`,
  );

  const valuation = (await api('/inventory/reports/valuation')).data;
  check(
    'inventory valuation equals the inventory account (5 units at 100)',
    near(valuation?.totals?.value, 500) && near(valuation?.totals?.difference, 0),
    `valuation ${valuation?.totals?.value}, reported difference ${valuation?.totals?.difference}`,
  );

  // ── 8. the new reports export as real files ────────────────────────────
  // Downloads authenticate with a one-time ticket, the way the browser
  // gets them (see api-check). Server-side PDF needs a browser binary;
  // where the server has none, the printable page is the PDF path, and
  // that is what gets asserted instead of a success that did not happen.
  const ticketed = async (path) => {
    const minted = await api('/auth/download-ticket', { method: 'POST' });
    return `${path}${path.includes('?') ? '&' : '?'}ticket=${encodeURIComponent(minted.data?.ticket ?? '')}`;
  };
  for (const slug of [
    'fixed-assets',
    'depreciation',
    'receivables-reconciliation',
    'payables-reconciliation',
    'cash-flow',
    'equity-changes',
  ]) {
    const file = await api(
      await ticketed(`/exports/${slug}/download?format=xlsx&lang=en&from=${YEAR_FROM}&to=${YEAR_TO}`),
      { binary: true, noAuth: true },
    );
    check(
      `export ${slug} as xlsx produces a real file`,
      file.status === 200 && file.bytes > 200,
      `status ${file.status}, ${file.bytes} bytes, ${file.contentType}`,
    );
  }
  // A file existing is not the same as the file agreeing with the
  // report. The workbooks are opened with ExcelJS — the same library
  // that wrote them, used as a reader — and their sheets, headers,
  // rows and totals are compared with the figures this scenario
  // computed by hand. No zip or XML is parsed by hand here, so what
  // passes is what a person opening the file in Excel would see.
  const readWorkbook = async (path) => {
    const response = await fetch(`${API}${await ticketed(path)}`);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.from(await response.arrayBuffer()));
    const sheet = workbook.worksheets[0];
    const rows = [];
    sheet.eachRow({ includeEmpty: false }, (row) => {
      rows.push(
        row.values
          .slice(1)
          .map((v) => (v && typeof v === 'object' && 'text' in v ? v.text : v)),
      );
    });
    return { name: sheet.name, rows };
  };
  const cellText = (v) => (v === null || v === undefined ? '' : String(v));
  const rowStarting = (rows, first) => rows.find((r) => cellText(r[0]) === first);
  // A total's figure does not sit in a fixed column: the label spans the first
  // two columns and the number goes under the column it totals, which is where a
  // reader of the printed sheet expects it. So the figure is the first number in
  // the row after the label, wherever the writer put it.
  const totalOf = (rows, label) => {
    const row = rowStarting(rows, label);
    if (!row) return Number.NaN;
    for (const cell of row.slice(1)) {
      if (typeof cell === 'number' && Number.isFinite(cell)) return cell;
      if (typeof cell === 'string' && cell.trim() !== '' && Number.isFinite(Number(cell))) {
        return Number(cell);
      }
    }
    return Number.NaN;
  };

  const tbBook = await readWorkbook(
    `/exports/trial-balance/download?format=xlsx&lang=en&from=${YEAR_FROM}&to=${YEAR_TO}`,
  );
  const tbHeader = rowStarting(tbBook.rows, 'Code') ?? [];
  const invRow = rowStarting(tbBook.rows, '1104') ?? [];
  check(
    'the trial-balance workbook: right sheet, headers, period, 1104 at 500, marked subtotals, zero difference',
    tbBook.name === 'Trial balance' &&
      tbHeader.includes('Account') && tbHeader.includes('Closing') &&
      tbBook.rows.some((r) => r.some((cell) => cellText(cell).includes('2024'))) &&
      near(invRow[6], 500) &&
      tbBook.rows.some((r) => cellText(r[1]).includes('(subtotal)')) &&
      tbBook.rows.some((r) => cellText(r[2]).includes('إجمالي فرعي')) &&
      near(totalOf(tbBook.rows, 'Difference (must be zero)'), 0),
    `sheet ${tbBook.name}, 1104 closing ${invRow[6]}, difference ${totalOf(tbBook.rows, 'Difference (must be zero)')}`,
  );

  const faBook = await readWorkbook(
    `/exports/fixed-assets/download?format=xlsx&lang=en&from=${YEAR_FROM}&to=${YEAR_TO}`,
  );
  check(
    'the fixed-assets workbook: register totals are the on-books tool alone (machine disposed)',
    faBook.name === 'Fixed assets register' &&
      faBook.rows.some((r) => cellText(r[0]) === `FA-M-${stamp}`) &&
      near(totalOf(faBook.rows, 'Total cost'), 1200) &&
      near(totalOf(faBook.rows, 'Total accumulated depreciation'), 1000) &&
      near(totalOf(faBook.rows, 'Total book value'), 200),
    `cost ${totalOf(faBook.rows, 'Total cost')}, book ${totalOf(faBook.rows, 'Total book value')}`,
  );

  const cfBook = await readWorkbook(
    `/exports/cash-flow/download?format=xlsx&lang=en&from=${YEAR_FROM}&to=${YEAR_TO}`,
  );
  check(
    'the cash-flow workbook: opening 0 + sections = closing 148,351 (op 4,951 / inv −6,600 / fin 150,000)',
    near(totalOf(cfBook.rows, 'Opening cash'), 0) &&
      near(totalOf(cfBook.rows, 'Net operating'), 4951) &&
      near(totalOf(cfBook.rows, 'Net investing'), -6600) &&
      near(totalOf(cfBook.rows, 'Net financing'), 150000) &&
      near(totalOf(cfBook.rows, 'Closing cash'), 148351) &&
      near(
        totalOf(cfBook.rows, 'Opening cash') + totalOf(cfBook.rows, 'Net'),
        totalOf(cfBook.rows, 'Closing cash'),
      ),
    `net ${totalOf(cfBook.rows, 'Net')}, closing ${totalOf(cfBook.rows, 'Closing cash')}`,
  );

  const ledgerBook = await readWorkbook(
    `/exports/account-ledger/download?format=xlsx&lang=en&from=${YEAR_FROM}&to=${YEAR_TO}&accountId=${cashLedger.id}`,
  );
  const capitalRow = ledgerBook.rows.find((r) => near(r[3], 150000));
  check(
    'the cash ledger workbook: the 150,000 capital debit is there and it closes at 148,351',
    ledgerBook.name.startsWith('Account ledger') &&
      capitalRow !== undefined &&
      near(totalOf(ledgerBook.rows, 'Closing balance'), 148351),
    `sheet ${ledgerBook.name}, closing ${totalOf(ledgerBook.rows, 'Closing balance')}`,
  );

  // CSV: parsed as rows, not sniffed as text. Arabic labels, the same
  // 1104 row with the same figures, and as many data rows as the JSON
  // report has accounts plus its heading groups.
  const parseCsv = (raw) => {
    const out = [];
    let row = [], field = '', quoted = false;
    const text = raw.replace(/^\uFEFF/, '');
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i];
      if (quoted) {
        if (ch === '"' && text[i + 1] === '"') { field += '"'; i += 1; }
        else if (ch === '"') quoted = false;
        else field += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === ',') { row.push(field); field = ''; }
      else if (ch === '\n') { row.push(field.replace(/\r$/, '')); out.push(row); row = []; field = ''; }
      else field += ch;
    }
    if (field !== '' || row.length) { row.push(field); out.push(row); }
    return out;
  };
  const csvUrl = await ticketed(
    `/exports/trial-balance/download?format=csv&lang=ar&from=${YEAR_FROM}&to=${YEAR_TO}`,
  );
  // BOM is asserted on the BYTES: fetch's text() decoding swallows a
  // UTF-8 BOM before the string ever reaches us, which would make a
  // correct file look BOM-less.
  const csvBytes = new Uint8Array(
    await (await fetch(`${API}${csvUrl}`)).arrayBuffer(),
  );
  const hasBom =
    csvBytes[0] === 0xef && csvBytes[1] === 0xbb && csvBytes[2] === 0xbf;
  const csvRaw = new TextDecoder('utf-8').decode(csvBytes);
  const csvRows = parseCsv(csvRaw);
  const csvHeaderAt = csvRows.findIndex((r) => r[0] === 'الكود');
  const csvInv = csvRows.find((r) => r[0] === '1104') ?? [];
  const tbJson = await yearTrial();
  // Data rows run from just after the header to the blank line the
  // writer puts before the totals block.
  const afterHeader = csvRows.slice(csvHeaderAt + 1);
  const blankAt = afterHeader.findIndex((r) => r.every((c) => c === ''));
  const csvDataRows = (blankAt === -1 ? afterHeader : afterHeader.slice(0, blankAt)).length;
  check(
    'the Arabic CSV parses to the same report (BOM, Arabic headers, 1104 at 500, same row count)',
    hasBom &&
      csvHeaderAt >= 0 &&
      near(csvInv[6], 500) &&
      csvDataRows === (tbJson?.rows?.length ?? 0) + (tbJson?.groups?.length ?? 0),
    `header at ${csvHeaderAt}, 1104 closing ${csvInv[6]}, data rows ${csvDataRows} vs ${(tbJson?.rows?.length ?? 0) + (tbJson?.groups?.length ?? 0)}`,
  );

  const capabilities = (await api('/exports/capabilities')).data;
  const pdfOffered = (capabilities?.formats ?? []).includes('pdf');
  for (const slug of ['fixed-assets', 'cash-flow']) {
    if (pdfOffered) {
      const file = await api(
        await ticketed(`/exports/${slug}/pdf?lang=en&from=${YEAR_FROM}&to=${YEAR_TO}`),
        { binary: true, noAuth: true },
      );
      check(
        `export ${slug} as a server-made PDF produces a real file`,
        file.status === 200 && file.bytes > 200 && file.contentType.includes('pdf'),
        `status ${file.status}, ${file.bytes} bytes, ${file.contentType}`,
      );
    } else {
      const page = await api(
        await ticketed(`/exports/${slug}/print?lang=en&from=${YEAR_FROM}&to=${YEAR_TO}`),
        { binary: true, noAuth: true },
      );
      check(
        `export ${slug}: no server browser here, so the printable page (the PDF path) answers`,
        page.status === 200 && page.contentType.includes('html') && page.bytes > 200,
        `status ${page.status}, ${page.bytes} bytes, ${page.contentType}`,
      );
    }
  }

  // ── 9. close the year; the next opens on its balances ──────────────────
  const preview = await api(`/accounting/fiscal-periods/${period.id}/closing-preview`);
  check(
    'the closing preview has no blockers',
    preview.status === 200 && (preview.data?.blockers ?? []).length === 0,
    `blockers ${JSON.stringify(preview.data?.blockers ?? [])}`,
  );
  const closed = await must('close the 2024 year', `/accounting/fiscal-periods/${period.id}/close-year`, {
    method: 'POST',
    json: { reason: `Lifecycle scenario ${stamp}` },
  });
  if (!closed) return false;
  const afterClose = await yearTrial();
  // A closed year keeps its real figures: the trial balance leaves the year-end
  // closing entry out, so revenue and cost still read as they were incurred and
  // the transfer to retained earnings is not counted a second time in it. The
  // transfer itself is proved by the equity statement below and by 2025's
  // opening balance.
  check(
    'a closed year keeps its real figures, and the trial balance still balances',
    !(near(closingOf(afterClose, '4101'), 0) && near(closingOf(afterClose, '5101'), 0)) &&
      near(closingOf(afterClose, '3102'), 0) &&
      near(closingOf(afterClose, cashCode), 148351) &&
      near(afterClose?.totals?.difference, 0),
    `revenue ${closingOf(afterClose, '4101')}, cost ${closingOf(afterClose, '5101')}, retained ${closingOf(afterClose, '3102')}, cash ${closingOf(afterClose, cashCode)}`,
  );
  const equityAfter = (await api(`/reports/equity-changes?from=${YEAR_FROM}&to=${YEAR_TO}`)).data;
  check(
    'the equity statement shows the loss transferred once, closing unchanged',
    near(equityAfter?.result?.transferredToEquity, -1150) &&
      near(equityAfter?.result?.closingUnclosed, 0) &&
      near(equityAfter?.totals?.closing, 148850) &&
      near(equityAfter?.totals?.difference, 0),
    `transferred ${equityAfter?.result?.transferredToEquity}, closing ${equityAfter?.totals?.closing}`,
  );
  const nextYear = await trialBalance('2025-01-01', '2025-01-31');
  check(
    '2025 opens on the 2024 closing balances',
    near(openingOf(nextYear, cashCode), 148351) &&
      near(openingOf(nextYear, '3102'), 1150) &&
      near(openingOf(nextYear, '4101'), 0),
    `cash ${openingOf(nextYear, cashCode)}, retained ${openingOf(nextYear, '3102')}`,
  );

  // ── 10. the closed year is closed — to entries and to depreciation ─────
  // A closed period refuses the entry as soon as it is drafted, not only when posted.
  await mustRefuse('an entry dated inside the closed year is refused', '/accounting/journal-entries', {
    method: 'POST',
    json: {
      entryDate: '2024-05-01',
      description: `Too late ${stamp}`,
      lines: [
        { accountId: cashLedger.id, debit: '10' },
        { accountId: code('4101'), credit: '10' },
      ],
    },
  });
  const lateAsset = await must('register an asset bought inside the closed year', '/fixed-assets', {
    method: 'POST',
    json: {
      code: `FA-L-${stamp}`,
      nameEn: `Late asset ${stamp}`,
      nameAr: `أصل متأخر ${stamp}`,
      purchaseDate: '2024-06-01',
      inServiceDate: '2024-06-01',
      cost: '1000',
      salvageValue: '0',
      usefulLifeMonths: 10,
      assetAccountId: assetLedger.id,
      accumulatedAccountId: accumLedger.id,
      expenseAccountId: deprLedger.id,
    },
  });
  if (lateAsset) {
    await mustRefuse(
      'activating it into the closed year is refused',
      `/fixed-assets/${lateAsset.id}/activate`,
      { method: 'POST', json: { fundingAccountId: cashLedger.id, date: '2024-06-01' } },
    );
  }

  // ── 11. reversal happens in the open present; audit remembers ──────────
  const reversal = await must('reverse the rent entry', `/accounting/journal-entries/${rent.id}/reverse`, {
    method: 'POST',
  });
  const originalAfter = await api(`/accounting/journal-entries/${rent.id}`);
  check(
    'the original is marked reversed and the mirror entry exists',
    Boolean(reversal) && String(originalAfter.data?.status).toUpperCase() === 'REVERSED',
    `original status ${originalAfter.data?.status}`,
  );
  const stillClosed = await yearTrial();
  check(
    'the reversal did not rewrite the closed year',
    near(closingOf(stillClosed, '3102'), 0) &&
      near(closingOf(stillClosed, cashCode), 148351) &&
      near(stillClosed?.totals?.difference, 0),
    `retained ${closingOf(stillClosed, '3102')}, cash ${closingOf(stillClosed, cashCode)}`,
  );

  const auditAssets = await api('/admin/audit-logs?entity=fixed_assets&pageSize=50');
  const auditRows = auditAssets.data?.items ?? auditAssets.data?.rows ?? [];
  const auditRuns = await api('/admin/audit-logs?entity=depreciation_runs&pageSize=50');
  const runRows = auditRuns.data?.items ?? auditRuns.data?.rows ?? [];
  check(
    'the audit trail recorded the asset activation, disposal and depreciation runs',
    auditRows.some((r) => r.action === 'ACTIVATE' && r.entityId === machine.id) &&
      auditRows.some((r) => r.action === 'DISPOSE' && r.entityId === machine.id) &&
      runRows.length >= 3,
    `asset entries ${auditRows.length}, run entries ${runRows.length}`,
  );

  // The customer's payment terms block a new invoice while an older invoice is
  // past due and unpaid (approval needed). The 2024 invoices above are left
  // unpaid on purpose, so from here the customer has no terms: the sections
  // below test accounting, and the term rule has its own real-PG spec.
  await must('the customer moves to no payment terms', `/parties/customers/${customer.id}`, {
    method: 'PATCH',
    json: { paymentTermDays: 0 },
  });

  // ── 12. a discounted sale in the new year (discount before tax) ────────
  // The rate travels on the line, the way the invoice form sends it: a line
  // that names no rate is treated as untaxed, so a caller that wants VAT must
  // say so rather than inherit today's company setting.
  const sale2025 = await must('2025: sell 1 unit at 150 with a 10% document discount', '/sales/invoices', {
    method: 'POST',
    json: {
      invoiceDate: '2025-01-05',
      dueDate: '2025-02-04',
      customerId: customer.id,
      discountType: 'PERCENT',
      discountPercent: '10',
      lines: [{ itemId: item.id, quantity: '1', unitPrice: '150', taxRate: VAT }],
    },
  });
  if (sale2025) {
    await must('post the discounted sale', `/sales/invoices/${sale2025.id}/post`, { method: 'POST' });
    const detail = (await api(`/sales/invoices/${sale2025.id}`)).data;
    check(
      'discount before tax: 150 − 15 = 135 taxable, VAT 18.90, total 153.90, journal linked',
      near(detail?.discountAmount, 15) &&
        near(detail?.taxAmount, 18.9) &&
        near(detail?.totalAmount, 153.9) &&
        Boolean(detail?.journalEntryId),
      `discount ${detail?.discountAmount}, tax ${detail?.taxAmount}, total ${detail?.totalAmount}`,
    );
    const t25 = await trialBalance('2025-01-01', '2025-12-31');
    check(
      'the receivable is the advance −250 plus the discounted total',
      near(closingOf(t25, '1103'), -96.1),
      `receivable ${closingOf(t25, '1103')}`,
    );
    const collect = await must('collect the 153.90', '/cash/vouchers', {
      method: 'POST',
      json: {
        kind: 'RECEIPT',
        voucherDate: '2025-01-06',
        cashAccountId: cashAccount.id,
        customerId: customer.id,
        amount: '153.90',
        allocations: [{ salesInvoiceId: sale2025.id, amount: '153.90' }],
      },
    });
    if (collect) {
      await must('post the collection', `/cash/vouchers/${collect.id}/post`, { method: 'POST' });
    }
    const t25b = await trialBalance('2025-01-01', '2025-12-31');
    check(
      'after collection the receivable is the untouched −250 advance; stock is 4',
      near(closingOf(t25b, '1103'), -250) &&
        near(quantityOf((await api(`/inventory/stock?itemId=${item.id}`)).data, item.id), 4),
      `receivable ${closingOf(t25b, '1103')}`,
    );
  }

  // ── 13. closed year refuses depreciation too; the open year works ──────
  const press = await must('register a press (in service since 2024, capitalised in 2025)', '/fixed-assets', {
    method: 'POST',
    json: {
      code: `FA-P-${stamp}`,
      nameEn: `Lifecycle press ${stamp}`,
      nameAr: `مكبس دورة الحياة ${stamp}`,
      purchaseDate: '2024-01-01',
      inServiceDate: '2024-01-01',
      cost: '1200',
      salvageValue: '0',
      usefulLifeMonths: 12,
      assetAccountId: assetLedger.id,
      accumulatedAccountId: accumLedger.id,
      expenseAccountId: deprLedger.id,
    },
  });
  if (press) {
    await must('activate the press in the open year', `/fixed-assets/${press.id}/activate`, {
      method: 'POST',
      json: { fundingAccountId: cashLedger.id, date: '2025-01-02' },
    });
    await mustRefuse(
      'depreciating June 2024 (inside the closed year) is refused',
      '/fixed-assets/depreciation-runs',
      { method: 'POST', json: { period: '2024-06', assetIds: [press.id] } },
    );
    await must('depreciating January 2025 works', '/fixed-assets/depreciation-runs', {
      method: 'POST',
      json: { period: '2025-01', assetIds: [press.id] },
    });
    const pressAfter = (await api(`/fixed-assets/${press.id}`)).data;
    check(
      'exactly one month was charged — the refused closed-year run left nothing',
      near(pressAfter?.accumulatedDepreciation, 100),
      `accumulated ${pressAfter?.accumulatedDepreciation}`,
    );
    await mustRefuse('deleting an asset that has postings is refused', `/fixed-assets/${press.id}`, {
      method: 'DELETE',
    });
  }

  // ── 14. invalid input leaves no trace ──────────────────────────────────
  const arBefore = closingOf(await trialBalance('2025-01-01', '2025-12-31'), '1103');
  await mustRefuse('a sales invoice with no lines is refused', '/sales/invoices', {
    method: 'POST',
    json: { invoiceDate: '2025-01-10', customerId: customer.id, lines: [] },
  });
  await mustRefuse('a line with zero quantity is refused', '/sales/invoices', {
    method: 'POST',
    json: {
      invoiceDate: '2025-01-10',
      customerId: customer.id,
      lines: [{ itemId: item.id, quantity: '0', unitPrice: '150' }],
    },
  });
  await mustRefuse('a line with a negative quantity is refused', '/sales/invoices', {
    method: 'POST',
    json: {
      invoiceDate: '2025-01-10',
      customerId: customer.id,
      lines: [{ itemId: item.id, quantity: '-1', unitPrice: '150' }],
    },
  });
  await mustRefuse('a voucher with a negative amount is refused', '/cash/vouchers', {
    method: 'POST',
    json: {
      kind: 'RECEIPT',
      voucherDate: '2025-01-10',
      cashAccountId: cashAccount.id,
      customerId: customer.id,
      amount: '-100',
      allocations: [],
    },
  });
  if (sale2025) {
    // Over-allocation is now refused where it is made, not when the voucher is
    // posted: validateAllocations() compares each claim with what the invoice
    // still owes before the draft is stored, so one invoice can never be
    // claimed twice in the same voucher. Over-posting a draft is still refused
    // by post() for vouchers written by older versions; that path is pinned by
    // cash-vouchers.service.spec.ts.
    const over = await mustRefuse(
      'collecting 999 against the settled 153.90 invoice is refused when the voucher is written',
      '/cash/vouchers',
      {
        method: 'POST',
        json: {
          kind: 'RECEIPT',
          voucherDate: '2025-01-10',
          cashAccountId: cashAccount.id,
          customerId: customer.id,
          amount: '999',
          allocations: [{ salesInvoiceId: sale2025.id, amount: '999' }],
        },
      },
    );
    check(
      'and the refusal names the invoice and what it had left',
      /left to pay/i.test(String(over?.data?.detail)),
      String(over?.data?.detail).slice(0, 160),
    );
  }
  const afterInvalid = await trialBalance('2025-01-01', '2025-12-31');
  check(
    'none of the refused input changed the books',
    near(closingOf(afterInvalid, '1103'), arBefore) && near(afterInvalid?.totals?.difference, 0),
    `receivable before ${arBefore}, after ${closingOf(afterInvalid, '1103')}`,
  );

  // ── 15. what was saved can be read back; aging agrees with the ledger ──
  const supplierBack = (await api(`/parties/suppliers/${supplier.id}`)).data;
  const itemBack = (await api(`/inventory/items/${item.id}`)).data;
  check(
    'the supplier and the item read back exactly as saved',
    supplierBack?.code === `REC-S-${stamp}` && itemBack?.code === `REC-I-${stamp}`,
    `supplier ${supplierBack?.code}, item ${itemBack?.code}`,
  );
  const aging = (await api(`/reports/payables-aging?asOf=${today}`)).data;
  const agingParties = aging?.parties ?? aging?.rows ?? [];
  const supplierAging = agingParties.find((row) => row.partyId === supplier.id);
  check(
    'the supplier owes nothing in aging either (settled; the debit note reduced the debt)',
    supplierAging === undefined || near(supplierAging?.total, 0),
    `aging total ${supplierAging?.total ?? 'no open row'}`,
  );

  // ── 16. reversal and double-posting: one central, claimed path ─────────
  const stockNow = async () =>
    quantityOf((await api(`/inventory/stock?itemId=${item.id}`)).data, item.id);
  const saleToReverse = await must('2025: a plain sale of 1 unit at 150', '/sales/invoices', {
    method: 'POST',
    json: {
      invoiceDate: '2025-02-01',
      customerId: customer.id,
      lines: [{ itemId: item.id, quantity: '1', unitPrice: '150', taxRate: VAT }],
    },
  });
  if (saleToReverse) {
    await must('post it', `/sales/invoices/${saleToReverse.id}/post`, { method: 'POST' });
  }
  const raceSale = await must('2025: another draft sale of 1 unit', '/sales/invoices', {
    method: 'POST',
    json: {
      invoiceDate: '2025-02-02',
      customerId: customer.id,
      lines: [{ itemId: item.id, quantity: '1', unitPrice: '150', taxRate: VAT }],
    },
  });
  if (raceSale) {
    const [first, second] = await Promise.all([
      api(`/sales/invoices/${raceSale.id}/post`, { method: 'POST' }),
      api(`/sales/invoices/${raceSale.id}/post`, { method: 'POST' }),
    ]);
    const wins = [first, second].filter((r) => r.status < 300).length;
    check(
      'two simultaneous posts of one invoice produce exactly one posting',
      wins === 1 && near(await stockNow(), 2),
      `statuses ${first.status}/${second.status}, stock ${await stockNow()}`,
    );
    const collectRace = await must('collect the raced invoice in full', '/cash/vouchers', {
      method: 'POST',
      json: {
        kind: 'RECEIPT',
        voucherDate: '2025-02-03',
        cashAccountId: cashAccount.id,
        customerId: customer.id,
        amount: '171',
        allocations: [{ salesInvoiceId: raceSale.id, amount: '171' }],
      },
    });
    if (collectRace) {
      await must('post that collection', `/cash/vouchers/${collectRace.id}/post`, { method: 'POST' });
    }
  }
  if (saleToReverse) {
    await must('reverse the plain sale', `/sales/invoices/${saleToReverse.id}/reverse`, {
      method: 'POST',
    });
    const reversedDetail = (await api(`/sales/invoices/${saleToReverse.id}`)).data;
    // A reversal is dated the day it is made (today), never back into
    // the document's own period — so the window that can see both the
    // 2025 sale and its mirror runs to today, not to 2025's end.
    const t25c = await trialBalance('2025-01-01', today);
    check(
      'the reversal put the unit and the money back (stock 3, receivable −250 again)',
      String(reversedDetail?.status).toUpperCase() === 'REVERSED' &&
        near(await stockNow(), 3) &&
        near(closingOf(t25c, '1103'), -250),
      `status ${reversedDetail?.status}, stock ${await stockNow()}, AR ${closingOf(t25c, '1103')}`,
    );
    await mustRefuse(
      'reversing the same invoice a second time is refused',
      `/sales/invoices/${saleToReverse.id}/reverse`,
      { method: 'POST' },
    );
  }
  const purchaseToReverse = await must('2025: buy 2 units at 100 on credit', '/purchases/invoices', {
    method: 'POST',
    json: {
      invoiceDate: '2025-02-05',
      supplierId: supplier.id,
      lines: [{ itemId: item.id, quantity: '2', unitPrice: '100', taxRate: VAT }],
    },
  });
  if (purchaseToReverse) {
    await must('post the purchase', `/purchases/invoices/${purchaseToReverse.id}/post`, {
      method: 'POST',
    });
    await must('reverse the purchase', `/purchases/invoices/${purchaseToReverse.id}/reverse`, {
      method: 'POST',
    });
    const t25d = await trialBalance('2025-01-01', today);
    check(
      'the purchase reversal returned stock and payable (stock 3, payable 0)',
      near(await stockNow(), 3) && near(closingOf(t25d, '2101'), 0),
      `stock ${await stockNow()}, AP ${closingOf(t25d, '2101')}`,
    );
  }

  // ── 17. the reconciliation centre tells the four stories at once ───────
  const centre = async () => (await api('/reports/reconciliation-center')).data;
  const section = (data, key) => (data?.sections ?? []).find((s) => s.key === key);
  const centreNow = await centre();
  check(
    'the centre: payables, inventory and assets matched; receivables an explained −250',
    section(centreNow, 'payables')?.status === 'matched' &&
      section(centreNow, 'inventory')?.status === 'matched' &&
      near(section(centreNow, 'inventory')?.subledger, 300) &&
      section(centreNow, 'fixedAssets')?.status === 'matched' &&
      section(centreNow, 'receivables')?.status === 'difference' &&
      section(centreNow, 'receivables')?.fullyExplained === true &&
      near(section(centreNow, 'receivables')?.difference, -250) &&
      near(section(centreNow, 'receivables')?.details?.advances, 250),
    `receivables ${JSON.stringify(section(centreNow, 'receivables'))?.slice(0, 160)}`,
  );
  const stray = await postManualEntry('a stray debit straight onto inventory', '2025-02-10', [
    { accountId: code('1104'), debit: '25' },
    { accountId: code('5107'), credit: '25' },
  ]);
  if (stray) {
    const centreStray = await centre();
    check(
      'the centre shows the known 25 inventory difference instead of hiding it',
      section(centreStray, 'inventory')?.status === 'difference' &&
        section(centreStray, 'inventory')?.fullyExplained === false &&
        near(section(centreStray, 'inventory')?.difference, -25),
      `inventory ${JSON.stringify(section(centreStray, 'inventory'))}`,
    );
    await must('reverse the stray debit', `/accounting/journal-entries/${stray.id}/reverse`, {
      method: 'POST',
    });
    const centreFixed = await centre();
    check(
      'and agrees again once the stray posting is reversed',
      section(centreFixed, 'inventory')?.status === 'matched',
      `inventory ${JSON.stringify(section(centreFixed, 'inventory'))}`,
    );
  }

  // ── 18. the closing preview warns without blocking ─────────────────────
  const period2025 = await must('open the 2025 fiscal year', '/accounting/fiscal-periods', {
    method: 'POST',
    json: {
      code: `REC25-${stamp}`,
      nameEn: `Lifecycle 2025 ${stamp}`,
      nameAr: `سنة 2025 ${stamp}`,
      startDate: '2025-01-01',
      endDate: '2025-12-31',
    },
  });
  if (period2025) {
    const preview25 = (
      await api(`/accounting/fiscal-periods/${period2025.id}/closing-preview`)
    ).data;
    check(
      'the 2025 preview warns that the press has no December depreciation',
      Array.isArray(preview25?.warnings) &&
        preview25.warnings.some((w) => String(w).includes('depreciation')),
      `warnings ${JSON.stringify(preview25?.warnings)}`,
    );
  }

  // ── 19. capitalising a purchase line: bounded, inventory-funded ────────
  // This section creates and capitalises new documents, so — the same
  // rule the application asks of its users — a backup of the company is
  // taken first and must be complete before anything below writes.
  const preCapitalisation = (await api('/backup/download')).data;
  check(
    'a full backup was taken before the capitalisation changes',
    Array.isArray(preCapitalisation?.tables?.fixedAsset) &&
      Array.isArray(preCapitalisation?.tables?.purchaseInvoice) &&
      Array.isArray(preCapitalisation?.tables?.stockBalance),
    `tables present: ${Object.keys(preCapitalisation?.tables ?? {}).length}`,
  );
  const machineItem = await must('create a stocked machine item', '/inventory/items', {
    method: 'POST',
    json: {
      code: `REC-MCH-${stamp}`,
      nameEn: `Machine unit ${stamp}`,
      nameAr: `وحدة ماكينة ${stamp}`,
      unit: 'PCS',
      isStockTracked: true,
      salePrice: '600',
      purchasePrice: '600',
    },
  });
  const machinePurchase = await must('buy two machine units at 600', '/purchases/invoices', {
    method: 'POST',
    json: {
      invoiceDate: '2025-03-01',
      supplierId: supplier.id,
      lines: [{ itemId: machineItem.id, quantity: '2', unitPrice: '600' }],
    },
  });
  if (machinePurchase) {
    await must('post the machine purchase', `/purchases/invoices/${machinePurchase.id}/post`, {
      method: 'POST',
    });
    const machineLineId = (await api(`/purchases/invoices/${machinePurchase.id}`)).data?.lines?.[0]?.id;
    const offered = ((await api('/fixed-assets/purchase-lines')).data?.items ?? []).find(
      (l) => l.lineId === machineLineId,
    );
    check(
      'the purchase line is offered for capitalisation with its full remainder',
      offered !== undefined && near(offered.remainingCost, 1200) && near(offered.remainingQuantity, 2),
      `offered ${JSON.stringify(offered)}`,
    );
    const assetBody = {
      nameAr: `ماكينة ${stamp}`,
      purchaseDate: '2025-03-01',
      inServiceDate: '2025-03-01',
      salvageValue: '0',
      usefulLifeMonths: 12,
      assetAccountId: assetLedger.id,
      accumulatedAccountId: accumLedger.id,
      expenseAccountId: deprLedger.id,
      location: 'Plant 7',
    };
    const machineOne = await must('capitalise one unit off the purchase line', '/fixed-assets', {
      method: 'POST',
      json: {
        ...assetBody,
        code: `FA-M1-${stamp}`,
        nameEn: `Machine one ${stamp}`,
        cost: '600',
        purchaseInvoiceLineId: machineLineId,
        purchaseQuantity: '1',
      },
    });
    check(
      'the asset records the invoice, the line and the quantity it took',
      machineOne?.purchaseInvoiceId === machinePurchase.id &&
        machineOne?.purchaseInvoiceLineId === machineLineId &&
        near(machineOne?.purchaseQuantity, 1),
      `asset ${JSON.stringify(machineOne)}`.slice(0, 200),
    );
    await mustRefuse(
      'capitalising more cost than the line still holds is refused',
      '/fixed-assets',
      {
        method: 'POST',
        json: {
          ...assetBody,
          code: `FA-MX-${stamp}`,
          nameEn: `Machine excess ${stamp}`,
          cost: '700',
          purchaseInvoiceLineId: machineLineId,
          purchaseQuantity: '1',
        },
      },
    );
    const machineTwo = await must('capitalise the second unit', '/fixed-assets', {
      method: 'POST',
      json: {
        ...assetBody,
        code: `FA-M2-${stamp}`,
        nameEn: `Machine two ${stamp}`,
        cost: '600',
        purchaseInvoiceLineId: machineLineId,
        purchaseQuantity: '1',
      },
    });
    await mustRefuse(
      'a fully capitalised line cannot be capitalised a third time',
      '/fixed-assets',
      {
        method: 'POST',
        json: {
          ...assetBody,
          code: `FA-M3-${stamp}`,
          nameEn: `Machine three ${stamp}`,
          cost: '1',
          purchaseInvoiceLineId: machineLineId,
          purchaseQuantity: '1',
        },
      },
    );
    check(
      'the exhausted line is no longer offered',
      ((await api('/fixed-assets/purchase-lines')).data?.items ?? []).every(
        (l) => l.lineId !== machineLineId,
      ),
    );
    const machineStock = async () => {
      const data = (await api(`/inventory/stock?itemId=${machineItem.id}`)).data;
      const rows = Array.isArray(data) ? data : data?.items ?? data?.balances ?? [];
      return rows.find((r) => r.itemId === machineItem.id || r.item?.id === machineItem.id);
    };
    await mustRefuse(
      'activating a purchase-linked asset against anything but inventory is refused',
      `/fixed-assets/${machineOne.id}/activate`,
      { method: 'POST', json: { fundingAccountId: code('1103') } },
    );
    await must('activate the first machine against inventory', `/fixed-assets/${machineOne.id}/activate`, {
      method: 'POST',
      json: { fundingAccountId: code('1104') },
    });
    const afterOne = await machineStock();
    check(
      'one unit and exactly the capitalised cost left stock',
      near(afterOne?.quantity, 1) && near(afterOne?.value, 600),
      `stock ${JSON.stringify(afterOne)}`,
    );
    check(
      'inventory still reconciles after the reclassification',
      section(await centre(), 'inventory')?.status === 'matched',
      `inventory ${JSON.stringify(section(await centre(), 'inventory'))}`,
    );
    await must('activate the second machine against inventory', `/fixed-assets/${machineTwo.id}/activate`, {
      method: 'POST',
      json: { fundingAccountId: code('1104') },
    });
    const afterTwo = await machineStock();
    check(
      "the second activation empties the line's stock exactly",
      near(afterTwo?.quantity, 0) && near(afterTwo?.value, 0),
      `stock ${JSON.stringify(afterTwo)}`,
    );
    // A draft purchase must never fund an activation.
    const draftPurchase = await must('a further purchase, left as a draft', '/purchases/invoices', {
      method: 'POST',
      json: {
        invoiceDate: '2025-03-02',
        supplierId: supplier.id,
        lines: [{ itemId: machineItem.id, quantity: '1', unitPrice: '50' }],
      },
    });
    const draftLineId = (await api(`/purchases/invoices/${draftPurchase.id}`)).data?.lines?.[0]?.id;
    const draftFunded = await must('register an asset against the draft line', '/fixed-assets', {
      method: 'POST',
      json: {
        ...assetBody,
        code: `FA-MD-${stamp}`,
        nameEn: `Draft-funded machine ${stamp}`,
        cost: '50',
        purchaseInvoiceLineId: draftLineId,
        purchaseQuantity: '1',
      },
    });
    await mustRefuse(
      'activating against an unposted purchase is refused',
      `/fixed-assets/${draftFunded.id}/activate`,
      { method: 'POST', json: { fundingAccountId: code('1104') } },
    );
    const byLocation = (await api('/fixed-assets?location=plant')).data;
    check(
      'assets filter by location and expose their last depreciation period',
      (byLocation?.items ?? []).some((a) => a.id === machineOne.id) &&
        'lastDepreciationPeriod' in (byLocation?.items?.[0] ?? {}),
      `found ${(byLocation?.items ?? []).map((a) => a.code).join(',')}`,
    );

    // Concurrency and link editing, on a fresh line of three units at 100.
    const racePurchase = await must('buy three more units at 100', '/purchases/invoices', {
      method: 'POST',
      json: {
        invoiceDate: '2025-03-05',
        supplierId: supplier.id,
        lines: [{ itemId: machineItem.id, quantity: '3', unitPrice: '100' }],
      },
    });
    await must('post the race purchase', `/purchases/invoices/${racePurchase.id}/post`, {
      method: 'POST',
    });
    const raceLineId = (await api(`/purchases/invoices/${racePurchase.id}`)).data?.lines?.[0]?.id;
    const raceBody = (codeLabel) => ({
      method: 'POST',
      json: {
        ...assetBody,
        code: codeLabel,
        nameEn: `Race machine ${codeLabel}`,
        cost: '300',
        purchaseInvoiceLineId: raceLineId,
        purchaseQuantity: '3',
      },
    });
    // Two requests at once, each asking for the whole line: the row
    // lock makes exactly one of them see an empty line.
    const attempts = await Promise.all([
      api('/fixed-assets', raceBody(`FA-R1-${stamp}`)),
      api('/fixed-assets', raceBody(`FA-R2-${stamp}`)),
    ]);
    check(
      'two simultaneous capitalisations of one line cannot both succeed',
      attempts.filter((r) => r.status >= 200 && r.status < 300).length === 1 &&
        attempts.filter((r) => r.status >= 400).length === 1,
      `statuses ${attempts.map((r) => r.status).join('/')}`,
    );
    const winner = attempts.find((r) => r.status < 300).data;

    // A draft may change its mind: unlinking frees the line completely.
    const unlinked = await must('unlink the winning draft', `/fixed-assets/${winner.id}`, {
      method: 'PATCH',
      json: {
        purchaseInvoiceLineId: null,
        purchaseInvoiceId: null,
        purchaseQuantity: null,
      },
    });
    check(
      'unlinking a draft clears invoice, line and quantity',
      unlinked?.purchaseInvoiceLineId === null &&
        unlinked?.purchaseInvoiceId === null &&
        (unlinked?.purchaseQuantity ?? null) === null,
      `asset ${JSON.stringify(unlinked)}`.slice(0, 160),
    );
    const second = await must('capitalise the freed line with a new draft', '/fixed-assets', {
      method: 'POST',
      json: {
        ...assetBody,
        code: `FA-R3-${stamp}`,
        nameEn: `Race machine three ${stamp}`,
        cost: '300',
        purchaseInvoiceLineId: raceLineId,
        purchaseQuantity: '3',
      },
    });

    // The unlinked draft is an ordinary cash-funded asset now, and its
    // activation must not touch the three units in stock.
    await must('activate the unlinked draft against cash', `/fixed-assets/${winner.id}/activate`, {
      method: 'POST',
      json: { fundingAccountId: cashLedger.id, date: '2025-03-06' },
    });
    const afterCashActivation = await machineStock();
    check(
      'a cash-funded activation leaves the stock alone (3 units, 300)',
      near(afterCashActivation?.quantity, 3) && near(afterCashActivation?.value, 300),
      `stock ${JSON.stringify(afterCashActivation)}`,
    );
    await mustRefuse(
      'changing the link of an activated asset is refused',
      `/fixed-assets/${winner.id}`,
      { method: 'PATCH', json: { purchaseInvoiceLineId: raceLineId } },
    );

    // The linked draft activates the proper way and empties the stock.
    await must('activate the linked draft against inventory', `/fixed-assets/${second.id}/activate`, {
      method: 'POST',
      json: { fundingAccountId: code('1104') },
    });
    const afterLinkedActivation = await machineStock();
    check(
      'and the linked activation takes exactly its 3 units and 300 out',
      near(afterLinkedActivation?.quantity, 0) && near(afterLinkedActivation?.value, 0) &&
        section(await centre(), 'inventory')?.status === 'matched',
      `stock ${JSON.stringify(afterLinkedActivation)}`,
    );
  }

  // ── 20. cash-flow classification round-trips, and closing hears about it ─
  check(
    'the chart carries the two mapped accounts setup used to miss (3103, 5107)',
    Boolean(code('3103')) && Boolean(code('5107')),
    `3103 ${Boolean(code('3103'))}, 5107 ${Boolean(code('5107'))} (existing-company backfill is proven by check-chart-upgrade.mjs in CI)`,
  );
  const chartNow = (await api('/accounting/chart-of-accounts?includeInactive=true')).data;
  const capitalAccountRow = (chartNow?.items ?? chartNow ?? []).find((a) => a.code === '3101');
  check(
    'the stored classification reads back (capital is financing)',
    String(capitalAccountRow?.cashFlowClass ?? '').toLowerCase() === 'financing',
    `cashFlowClass ${capitalAccountRow?.cashFlowClass}`,
  );
  const cfNow = async () =>
    (await api(`/reports/cash-flow?from=${YEAR_FROM}&to=${YEAR_TO}`)).data;
  const netOf = (cf, name) =>
    money((cf?.sections ?? []).find((s) => s.cashFlowClass === name)?.net ?? 0);

  // Clearing the class never guesses a replacement: the 150,000 of
  // capital moves to "unclassified", the totals do not move at all,
  // and the closing preview for that year names the account.
  await must('clear the capital classification', `/accounting/chart-of-accounts/${code('3101')}`, {
    method: 'PATCH',
    json: { cashFlowClass: null },
  });
  const cfCleared = await cfNow();
  check(
    'cleared means unclassified (150,000), with opening + net = closing intact',
    near(netOf(cfCleared, 'financing'), 0) &&
      near(netOf(cfCleared, 'unclassified'), 150000) &&
      near(cfCleared?.totals?.closing, 148351) &&
      near(
        money(cfCleared?.totals?.opening) + money(cfCleared?.totals?.net),
        money(cfCleared?.totals?.closing),
      ),
    `unclassified ${netOf(cfCleared, 'unclassified')}, closing ${cfCleared?.totals?.closing}`,
  );
  const preview2024 = (
    await api(`/accounting/fiscal-periods/${period.id}/closing-preview`)
  ).data;
  check(
    'the closing preview separates blockers from warnings and names 3101',
    Array.isArray(preview2024?.blockers) &&
      Array.isArray(preview2024?.warnings) &&
      preview2024.warnings.some((w) => String(w).includes('3101')),
    `warnings ${JSON.stringify(preview2024?.warnings)}`,
  );

  // Reclassifying moves the section, proving the report reads the
  // stored value rather than remembering an old answer.
  await must('classify capital as operating', `/accounting/chart-of-accounts/${code('3101')}`, {
    method: 'PATCH',
    json: { cashFlowClass: 'OPERATING' },
  });
  const cfOperating = await cfNow();
  check(
    'the statement follows the stored class (operating 154,951, financing 0)',
    near(netOf(cfOperating, 'operating'), 154951) &&
      near(netOf(cfOperating, 'financing'), 0) &&
      near(cfOperating?.totals?.closing, 148351),
    `operating ${netOf(cfOperating, 'operating')}`,
  );
  await must('restore capital to financing', `/accounting/chart-of-accounts/${code('3101')}`, {
    method: 'PATCH',
    json: { cashFlowClass: 'FINANCING' },
  });
  const cfRestored = await cfNow();
  check(
    'and restoring it restores the hand-computed sections',
    near(netOf(cfRestored, 'operating'), 4951) &&
      near(netOf(cfRestored, 'financing'), 150000) &&
      near(netOf(cfRestored, 'unclassified'), 0),
    `operating ${netOf(cfRestored, 'operating')}, financing ${netOf(cfRestored, 'financing')}`,
  );

  // ── 21. the whole company, backed up and put back ──────────────────────
  const backup = (await api('/backup/download')).data;
  check(
    'the company backup carries the fixed-asset and depreciation tables',
    Array.isArray(backup?.tables?.fixedAsset) &&
      backup.tables.fixedAsset.length >= 4 &&
      Array.isArray(backup?.tables?.assetDepreciation) &&
      backup.tables.assetDepreciation.length >= 14 &&
      Array.isArray(backup?.tables?.account),
    `assets ${backup?.tables?.fixedAsset?.length}, depreciation rows ${backup?.tables?.assetDepreciation?.length}`,
  );
  if (backup?.tables) {
    const form = new FormData();
    form.append(
      'file',
      new Blob([JSON.stringify(backup)], { type: 'application/json' }),
      'kayan-backup.json',
    );
    const restoredResponse = await fetch(`${API}/backup/restore?replace=true`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    });
    check(
      'restoring the backup over the same (isolated CI) company succeeds',
      restoredResponse.status < 300,
      `status ${restoredResponse.status}`,
    );
    // A restore replaces identity tables; sign in afresh before reading.
    const relogin = await api('/auth/login', {
      method: 'POST',
      json: { username: USERNAME, password: PASSWORD },
      noAuth: true,
    });
    if (relogin.data?.accessToken) token = relogin.data.accessToken;
    // The restore ends every session, the finance manager's included.
    const financeRelogin = await api('/auth/login', {
      method: 'POST', noAuth: true, json: { username: `e2e-finance-${stampF}`, password: financePassword },
    });
    financeToken = financeRelogin.data?.accessToken ?? '';
    check('the finance manager signs in again after the restore', Boolean(financeToken), `status ${financeRelogin.status}`);
    const restoredTrial = await yearTrial();
    check(
      'after restore, the books are the same books (2024 cash 148,351, its own figures, and it balances)',
      near(closingOf(restoredTrial, cashCode), 148351) &&
        near(closingOf(restoredTrial, '3102'), 0) &&
        near(restoredTrial?.totals?.difference, 0),
      `cash ${closingOf(restoredTrial, cashCode)}, retained ${closingOf(restoredTrial, '3102')}`,
    );
    const restoredRegister = (await api('/fixed-assets/reports/summary')).data;
    check(
      // Tool 1,200 + press 1,200 + the two machines capitalised in §19
      // at 600 each + the two race assets of §19 at 300 each (one
      // cash-funded after unlinking, one inventory-funded). Accumulated:
      // the tool's full 1,000 depreciable base plus the press's single
      // 100 charge; none of the machines was ever depreciated.
      'after restore, the register still ties to the ledger (tool + press + machines)',
      near(restoredRegister?.totals?.cost, 4200) &&
        near(restoredRegister?.totals?.accumulatedDepreciation, 1100) &&
        (restoredRegister?.assetAccounts ?? []).every((r) => near(r.difference, 0)) &&
        (restoredRegister?.accumulatedAccounts ?? []).every((r) => near(r.difference, 0)),
      `cost ${restoredRegister?.totals?.cost}, accumulated ${restoredRegister?.totals?.accumulatedDepreciation}`,
    );
  }

  const failed = results.filter((row) => !row.ok);
  console.log(
    `\n${results.length - failed.length}/${results.length} checks passed` +
      (failed.length ? `\nFAILED:\n  - ${failed.map((row) => `${row.name} (${row.detail})`).join('\n  - ')}` : ''),
  );
  return failed.length === 0;
}

main()
  .then((ok) => process.exit(ok ? 0 : 1))
  .catch((error) => {
    console.error('\nThe scenario stopped with an unexpected error:');
    console.error(error);
    process.exit(2);
  });
