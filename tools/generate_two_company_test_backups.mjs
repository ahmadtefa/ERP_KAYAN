/**
 * Generates TWO disposable company-restore JSON files for multi-company
 * restore acceptance testing (restoring into two companies in one database).
 *
 * Conforms to the BackupFile interface in backend/src/modules/backup/backup.service.ts:
 * - format: "kayan-backup", version: 1
 * - companyCode: "DEMO" so each file is accepted by any company
 * - every id is a fresh random UUID per file, and the script asserts the two
 *   files share no id, which is what the restore conflict check requires
 * - every company-scope model table is present (empty arrays where the file
 *   carries no rows) and every hand-written raw table is listed empty, so a
 *   restore is never refused with BACKUP_MISSING_TABLES on a company that
 *   already holds data
 * - balanced journal entries (totalDebit === totalCredit)
 * - login after restore: admin / Admin@12345 (same verified Argon2 hash the
 *   packaged demo backup uses)
 *
 * Output: backend/src/modules/backup/fixtures/company-restore-test-1.json and
 * company-restore-test-2.json. The PostgreSQL backup/restore spec restores
 * exactly these two files into two active companies in sequence.
 */

import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';

const require = createRequire(new URL('../backend/package.json', import.meta.url));
const argon2 = require('argon2');

const here = dirname(fileURLToPath(import.meta.url));
const rootDir = join(here, '..');

// The same verified hash the packaged demo generator ships (Admin@12345).
const PASSWORD_HASH = '$argon2id$v=19$m=65536,t=3,p=4$+74on6554NwUppnFg5r85w$10AECDDGGLlb3m1D2/eA+LiIQVn3AH9kvXc2jJ/ZDZ0';

// Every company-scope model table from TABLES in backup.service.ts. A company
// whose live data sits in a table missing from the file makes the restore
// refuse with BACKUP_MISSING_TABLES, so the file lists them all.
const ALL_MODEL_TABLES = [
  'branch', 'role', 'rolePermission', 'user', 'userPermission', 'userRole',
  'userBranch', 'userProfilePhoto', 'fiscalPeriod', 'account', 'costCenter',
  'notificationSetting', 'approvalPolicy', 'approvalLevel', 'approvalDecision',
  'budget', 'companySetting', 'printPriceSetting', 'quotationTermTemplate',
  'quotationColumnTemplate', 'priceList', 'itemCategory', 'customer',
  'supplier', 'item', 'itemImage', 'itemUnit', 'warehouse', 'storageLocation',
  'itemWarehouseSetting', 'itemBatch', 'warehouseStockBalance',
  'itemCostHistory', 'userWarehouseAccess', 'stockTakeSession',
  'stockTakeLine', 'notification', 'priceListItem', 'stockBalance',
  'stockMovement', 'journalEntry', 'journalLine', 'journalLineAllocation',
  'salesOrder', 'salesOrderLine', 'orderCreationRequest', 'purchaseOrder',
  'purchaseOrderLine', 'salesInvoice', 'salesInvoiceLine', 'purchaseInvoice',
  'purchaseInvoiceLine', 'stockTransfer', 'stockTransferLine',
  'stockTransferAction', 'stockDocument', 'stockDocumentLine',
  'stockDocumentCreationRequest', 'quotation', 'quotationTable',
  'quotationLine', 'quotationEvent', 'openingBalance', 'openingBalanceLine',
  'cashAccount', 'bankReconciliation', 'cashVoucher', 'cashTransfer',
  'cashVoucherAllocation', 'fixedAsset', 'depreciationRun',
  'assetDepreciation', 'documentSequence', 'auditLog',
];

// Hand-written (no Prisma model) tables discovered by backup-raw-tables.ts.
// Listed empty so the restore covers them on a company that already holds rows.
const ALL_RAW_TABLES = [
  'cheque_events', 'cheques', 'commission_entries', 'commission_payouts',
  'contract_claims', 'contract_retention_releases', 'contract_variations',
  'contracts', 'currencies', 'exchange_rates', 'hr_attendance_summaries',
  'hr_employee_loans', 'hr_employees', 'hr_eos_accrual_lines',
  'hr_eos_accruals', 'hr_eos_payouts', 'hr_eos_settings',
  'hr_loan_deductions', 'hr_salary_structure_items', 'hr_salary_structures',
  'installment_plans', 'installments', 'payroll_accounts',
  'payroll_run_lines', 'payroll_runs', 'payroll_settings',
  'purchase_invoice_fx', 'quotation_backgrounds', 'quotation_design_templates',
  'return_fx', 'sales_invoice_credit_approvals', 'sales_invoice_fx',
  'sales_invoice_term_approvals', 'sales_reps', 'serial_events',
  'serial_units', 'stock_voucher_edit_requests', 'voucher_allocation_fx',
  'voucher_exchange_rates', 'withholding_rates',
];

const now = new Date('2026-12-01T12:00:00.000Z').toISOString();

/**
 * Builds one disposable company file. `variant` is 'A' or 'B' and shapes the
 * visible names, codes and amounts; every id is a fresh random UUID.
 */
export function buildCompanyTestFile(variant) {
  const companyId = randomUUID();
  const branchHqId = randomUUID();
  const branchSecondId = randomUUID();
  const roleAdminId = randomUUID();
  const roleAcctId = randomUUID();
  const userAdminId = randomUUID();
  const userAcctId = randomUUID();
  const fiscalPeriodId = randomUUID();
  const acc = Object.fromEntries([
    'assets', 'currAssets', 'cash', 'bank', 'ar', 'inventory', 'vatIn',
    'nonCurrAssets', 'equipment', 'liabilities', 'ap', 'vatOut', 'equity',
    'capital', 'retained', 'revenue', 'sales', 'expenses', 'cogs',
    'salaries', 'rent',
  ].map((name) => [name, randomUUID()]));
  const customerIds = [randomUUID(), randomUUID(), randomUUID()];
  const supplierIds = [randomUUID(), randomUUID(), randomUUID()];
  const itemIds = [randomUUID(), randomUUID(), randomUUID()];
  const journal1Id = randomUUID();
  const journal2Id = randomUUID();
  const salesInvoiceId = randomUUID();
  const purchaseInvoiceId = randomUUID();

  const isA = variant === 'A';
  const companyNameAr = isA ? 'شركة اختبار الاستعادة أ' : 'شركة اختبار الاستعادة ب';
  const companyNameEn = isA ? 'Restore Test Company A' : 'Restore Test Company B';
  const partySuffix = isA ? 'أ' : 'ب';

  // One sale per variant, fully consistent: invoice lines, journal posting,
  // stock movement and balances all tell the same balanced story.
  const sale = isA
    ? { itemIndex: 0, qty: '5.0000', unitPrice: '9500.0000', unitCost: '7500.0000' }
    : { itemIndex: 2, qty: '3.0000', unitPrice: '14500.0000', unitCost: '11000.0000' };
  const purchase = isA
    ? { itemIndex: 0, qty: '30.0000', unitCost: '7500.0000' }
    : { itemIndex: 2, qty: '10.0000', unitCost: '11000.0000' };
  const money = (n) => n.toFixed(4);
  const saleSub = Number(sale.qty) * Number(sale.unitPrice);
  const saleTax = saleSub * 0.14;
  const saleTotal = saleSub + saleTax;
  const saleCogs = Number(sale.qty) * Number(sale.unitCost);
  const purchSub = Number(purchase.qty) * Number(purchase.unitCost);
  const purchTax = purchSub * 0.14;
  const purchTotal = purchSub + purchTax;

  const branches = [
    { id: branchHqId, companyId, code: 'MAIN', nameEn: 'Head Office', nameAr: 'المركز الرئيسي', isActive: true, kind: 'HEADQUARTERS', parentBranchId: null, createdAt: now, updatedAt: now },
    { id: branchSecondId, companyId, code: 'BR2', nameEn: 'Second Branch', nameAr: 'الفرع الثاني', isActive: true, kind: 'BRANCH', parentBranchId: branchHqId, createdAt: now, updatedAt: now },
  ];

  const roles = [
    { id: roleAdminId, companyId, code: 'ADMIN', nameEn: 'System Administrator', nameAr: 'مدير النظام', isSystem: false, createdAt: now, updatedAt: now },
    { id: roleAcctId, companyId, code: 'ACCOUNTANT', nameEn: 'Chief Accountant', nameAr: 'كبير المحاسبين', isSystem: false, createdAt: now, updatedAt: now },
  ];

  const rolePermissions = [
    // Permission ids are installation-local; the stable code beside each id
    // lets the restore remap it on the target installation.
    { roleId: roleAdminId, permissionId: '00000000-0000-4000-8000-000000000001', permissionCode: 'accounting.accounts.read' },
    { roleId: roleAdminId, permissionId: '00000000-0000-4000-8000-000000000002', permissionCode: 'accounting.accounts.create' },
    { roleId: roleAcctId, permissionId: '00000000-0000-4000-8000-000000000001', permissionCode: 'accounting.accounts.read' },
  ];

  const users = [
    { id: userAdminId, companyId, username: 'admin', email: 'admin@kayan-erp.local', fullNameEn: 'System Administrator', fullNameAr: 'مدير النظام المالي', passwordHash: PASSWORD_HASH, isActive: true, isSuperAdmin: true, failedLoginCount: 0, createdAt: now, updatedAt: now },
    { id: userAcctId, companyId, username: 'accountant', email: 'accountant@kayan-erp.local', fullNameEn: 'Chief Accountant', fullNameAr: 'محاسب عام', passwordHash: PASSWORD_HASH, isActive: true, isSuperAdmin: false, failedLoginCount: 0, createdAt: now, updatedAt: now },
  ];

  const userRoles = [
    { userId: userAdminId, roleId: roleAdminId, companyId, branchId: null },
    { userId: userAcctId, roleId: roleAcctId, companyId, branchId: null },
  ];

  const userBranches = [
    { userId: userAdminId, branchId: branchHqId },
    { userId: userAdminId, branchId: branchSecondId },
    { userId: userAcctId, branchId: branchHqId },
  ];

  const fiscalPeriods = [
    { id: fiscalPeriodId, companyId, code: 'FY2026', nameEn: 'Fiscal Year 2026', nameAr: 'السنة المالية 2026', startDate: '2026-01-01T00:00:00.000Z', endDate: '2026-12-31T23:59:59.000Z', status: 'OPEN', createdAt: now, updatedAt: now },
  ];

  const account = (id, code, nameEn, nameAr, type, parentId, isPostable) => ({
    id, companyId, code, nameEn, nameAr, type, parentId, isPostable, isActive: true, currency: 'EGP', createdAt: now, updatedAt: now,
  });
  const accounts = [
    account(acc.assets, '1', 'Assets', 'الأصول', 'ASSET', null, false),
    account(acc.currAssets, '11', 'Current Assets', 'الأصول المتداولة', 'ASSET', acc.assets, false),
    account(acc.cash, '1101', 'Cash on Hand', 'النقدية بالصندوق', 'ASSET', acc.currAssets, true),
    account(acc.bank, '1102', 'Bank Account - CIB', 'البنك التجاري الدولي', 'ASSET', acc.currAssets, true),
    account(acc.ar, '1103', 'Accounts Receivable', 'العملاء (المدينون)', 'ASSET', acc.currAssets, true),
    account(acc.inventory, '1104', 'Merchandise Inventory', 'مخزون بضاعة بغرض البيع', 'ASSET', acc.currAssets, true),
    account(acc.vatIn, '1105', 'VAT Receivable (Input Tax)', 'ضريبة القيمة المضافة - مدخلات', 'ASSET', acc.currAssets, true),
    account(acc.nonCurrAssets, '12', 'Non-Current Assets', 'الأصول غير المتداولة', 'ASSET', acc.assets, false),
    account(acc.equipment, '1201', 'Equipment & Computers', 'أجهزة ومعدات حاسوب', 'ASSET', acc.nonCurrAssets, true),
    account(acc.liabilities, '2', 'Liabilities', 'الالتزامات', 'LIABILITY', null, false),
    account(acc.ap, '2101', 'Accounts Payable', 'الموردون (الدائنون)', 'LIABILITY', acc.liabilities, true),
    account(acc.vatOut, '2103', 'VAT Payable (Output Tax)', 'ضريبة القيمة المضافة - مخرجات', 'LIABILITY', acc.liabilities, true),
    account(acc.equity, '3', 'Equity', 'حقوق الملكية', 'EQUITY', null, false),
    account(acc.capital, '3101', 'Paid-in Capital', 'رأس المال المدفوع', 'EQUITY', acc.equity, true),
    account(acc.retained, '3102', 'Retained Earnings', 'الأرباح المحتجزة', 'EQUITY', acc.equity, true),
    account(acc.revenue, '4', 'Revenue', 'الإيرادات', 'REVENUE', null, false),
    account(acc.sales, '4101', 'Sales Revenue', 'إيرادات المبيعات', 'REVENUE', acc.revenue, true),
    account(acc.expenses, '5', 'Expenses', 'المصروفات', 'EXPENSE', null, false),
    account(acc.cogs, '5101', 'Cost of Goods Sold', 'تكلفة البضاعة المباعة', 'EXPENSE', acc.expenses, true),
    account(acc.salaries, '5102', 'Salaries & Wages', 'الرواتب والأجور', 'EXPENSE', acc.expenses, true),
    account(acc.rent, '5103', 'Rent Expense', 'إيجار المكاتب والفروع', 'EXPENSE', acc.expenses, true),
  ];

  const customers = customerIds.map((id, i) => ({
    id, companyId, code: `CUST-${variant}-00${i + 1}`,
    nameEn: `Test Customer ${variant}${i + 1}`, nameAr: `عميل تجريبي ${partySuffix}${i + 1}`,
    phone: null, email: null, taxNumber: null, address: null,
    creditLimit: '100000.0000', isActive: true, createdAt: now, updatedAt: now,
  }));

  const suppliers = supplierIds.map((id, i) => ({
    id, companyId, code: `SUPP-${variant}-00${i + 1}`,
    nameEn: `Test Supplier ${variant}${i + 1}`, nameAr: `مورد تجريبي ${partySuffix}${i + 1}`,
    phone: null, email: null, taxNumber: null, address: null,
    isActive: true, createdAt: now, updatedAt: now,
  }));

  const items = itemIds.map((id, i) => ({
    id, companyId, code: `ITEM-${variant}-00${i + 1}`,
    nameEn: `Test Item ${variant}${i + 1}`, nameAr: `صنف تجريبي ${partySuffix}${i + 1}`,
    unit: 'قطعة', barcode: `9900${variant === 'A' ? '1' : '2'}0000000${i + 1}`,
    salePrice: money([9500, 1850, 14500][i]), taxRate: '14.0000',
    isStockTracked: true, isActive: true, createdAt: now, updatedAt: now,
  }));

  const stockBalances = [
    { companyId, branchId: branchHqId, itemId: itemIds[sale.itemIndex], quantity: '25.0000', value: money(25 * Number(sale.unitCost)), updatedAt: now },
    { companyId, branchId: branchSecondId, itemId: itemIds[sale.itemIndex], quantity: '15.0000', value: money(15 * Number(sale.unitCost)), updatedAt: now },
  ];

  const stockMovements = [
    { id: randomUUID(), companyId, branchId: branchHqId, itemId: itemIds[purchase.itemIndex], movementDate: '2026-02-01T00:00:00.000Z', direction: 'IN', quantity: purchase.qty, unitCost: purchase.unitCost, totalCost: money(purchSub), referenceType: 'PURCHASE_INVOICE', referenceId: purchaseInvoiceId, referenceNumber: `PI-${variant}-2026-0001`, notes: 'استلام بضاعة فاتورة مشتريات', createdAt: now, createdBy: userAdminId },
    { id: randomUUID(), companyId, branchId: branchHqId, itemId: itemIds[sale.itemIndex], movementDate: '2026-02-15T00:00:00.000Z', direction: 'OUT', quantity: sale.qty, unitCost: sale.unitCost, totalCost: money(saleCogs), referenceType: 'SALES_INVOICE', referenceId: salesInvoiceId, referenceNumber: `SI-${variant}-2026-0001`, notes: 'صرف بضاعة فاتورة مبيعات', createdAt: now, createdBy: userAdminId },
  ];

  const journalEntries = [
    { id: journal1Id, companyId, branchId: branchHqId, entryNumber: `JE-${variant}-2026-0001`, entryDate: '2026-01-01T00:00:00.000Z', description: 'قيد إيداع رأس المال الافتتاحي', status: 'POSTED', currency: 'EGP', totalDebit: '500000.0000', totalCredit: '500000.0000', postedAt: now, postedBy: userAdminId, createdAt: now, updatedAt: now, createdBy: userAdminId },
    { id: journal2Id, companyId, branchId: branchHqId, entryNumber: `JE-${variant}-2026-0002`, entryDate: '2026-02-15T00:00:00.000Z', description: 'إثبات مبيعات فاتورة المبيعات', status: 'POSTED', currency: 'EGP', totalDebit: money(saleTotal), totalCredit: money(saleTotal), postedAt: now, postedBy: userAdminId, createdAt: now, updatedAt: now, createdBy: userAdminId },
  ];

  const journalLines = [
    { id: randomUUID(), journalEntryId: journal1Id, lineNumber: 1, accountId: acc.bank, debit: '500000.0000', credit: '0.0000', description: 'إيداع نقدي بالبنك' },
    { id: randomUUID(), journalEntryId: journal1Id, lineNumber: 2, accountId: acc.capital, debit: '0.0000', credit: '500000.0000', description: 'رأس مال المساهمين' },
    { id: randomUUID(), journalEntryId: journal2Id, lineNumber: 1, accountId: acc.ar, debit: money(saleTotal), credit: '0.0000', description: 'استحقاق قيمة الفاتورة على العميل' },
    { id: randomUUID(), journalEntryId: journal2Id, lineNumber: 2, accountId: acc.sales, debit: '0.0000', credit: money(saleSub), description: 'إيراد المبيعات' },
    { id: randomUUID(), journalEntryId: journal2Id, lineNumber: 3, accountId: acc.vatOut, debit: '0.0000', credit: money(saleTax), description: 'ضريبة القيمة المضافة 14%' },
  ];

  const salesInvoices = [
    { id: salesInvoiceId, companyId, branchId: branchHqId, invoiceNumber: `SI-${variant}-2026-0001`, invoiceDate: '2026-02-15T00:00:00.000Z', dueDate: '2026-03-15T00:00:00.000Z', customerId: customerIds[0], status: 'POSTED', currency: 'EGP', subTotal: money(saleSub), taxAmount: money(saleTax), totalAmount: money(saleTotal), paidAmount: '0.0000', costOfGoods: money(saleCogs), notes: 'فاتورة مبيعات تجريبية', journalEntryId: journal2Id, postedAt: now, postedBy: userAdminId, createdAt: now, updatedAt: now, createdBy: userAdminId },
  ];

  const salesInvoiceLines = [
    { id: randomUUID(), invoiceId: salesInvoiceId, lineNumber: 1, itemId: itemIds[sale.itemIndex], description: `صنف تجريبي ${partySuffix}${sale.itemIndex + 1}`, quantity: sale.qty, unitPrice: sale.unitPrice, taxRate: '14.0000', taxAmount: money(saleTax), lineTotal: money(saleTotal), unitCost: sale.unitCost, costTotal: money(saleCogs) },
  ];

  const purchaseInvoices = [
    { id: purchaseInvoiceId, companyId, branchId: branchHqId, invoiceNumber: `PI-${variant}-2026-0001`, supplierReference: `SUPP-REF-${variant}-1`, invoiceDate: '2026-02-01T00:00:00.000Z', dueDate: '2026-03-01T00:00:00.000Z', supplierId: supplierIds[0], status: 'POSTED', currency: 'EGP', subTotal: money(purchSub), taxAmount: money(purchTax), totalAmount: money(purchTotal), paidAmount: money(purchTotal), notes: 'فاتورة مشتريات تجريبية', journalEntryId: null, postedAt: now, postedBy: userAdminId, createdAt: now, updatedAt: now, createdBy: userAdminId },
  ];

  const purchaseInvoiceLines = [
    { id: randomUUID(), invoiceId: purchaseInvoiceId, lineNumber: 1, itemId: itemIds[purchase.itemIndex], description: `صنف تجريبي ${partySuffix}${purchase.itemIndex + 1}`, quantity: purchase.qty, unitPrice: purchase.unitCost, taxRate: '14.0000', taxAmount: money(purchTax), lineTotal: money(purchTotal) },
  ];

  const documentSequences = [
    { id: randomUUID(), companyId, prefix: 'SI', year: 2026, lastNumber: 1, updatedAt: now },
    { id: randomUUID(), companyId, prefix: 'PI', year: 2026, lastNumber: 1, updatedAt: now },
    { id: randomUUID(), companyId, prefix: 'JE', year: 2026, lastNumber: 2, updatedAt: now },
    { id: randomUUID(), companyId, prefix: 'STK', year: 2026, lastNumber: 2, updatedAt: now },
  ];

  const auditLogs = [
    { id: randomUUID(), companyId, userId: userAdminId, action: 'CREATE', entity: 'company_data', entityId: companyId, createdAt: now, after: { event: 'Disposable restore test data generated' } },
  ];

  const tables = Object.fromEntries(ALL_MODEL_TABLES.map((name) => [name, []]));
  Object.assign(tables, {
    branch: branches,
    role: roles,
    rolePermission: rolePermissions,
    user: users,
    userRole: userRoles,
    userBranch: userBranches,
    fiscalPeriod: fiscalPeriods,
    account: accounts,
    customer: customers,
    supplier: suppliers,
    item: items,
    stockBalance: stockBalances,
    stockMovement: stockMovements,
    journalEntry: journalEntries,
    journalLine: journalLines,
    salesInvoice: salesInvoices,
    salesInvoiceLine: salesInvoiceLines,
    purchaseInvoice: purchaseInvoices,
    purchaseInvoiceLine: purchaseInvoiceLines,
    documentSequence: documentSequences,
    auditLog: auditLogs,
  });

  const counts = {};
  for (const [key, rows] of Object.entries(tables)) {
    if (rows.length > 0) counts[key] = rows.length;
  }

  return {
    format: 'kayan-backup',
    version: 1,
    createdAt: now,
    companyId,
    companyCode: 'DEMO',
    companyName: `${companyNameAr} (بيانات اختبار يمكن حذفها)`,
    companyProfile: {
      nameEn: companyNameEn,
      nameAr: companyNameAr,
      taxId: null,
      commercialRegistration: null,
      addressEn: null,
      addressAr: null,
      phone: null,
      email: null,
      address: null,
      currency: 'EGP',
      timezone: 'Africa/Cairo',
      logoBase64: null,
      logoMime: null,
    },
    counts,
    tables,
    rawTables: Object.fromEntries(ALL_RAW_TABLES.map((name) => [name, []])),
  };
}

/// Every id anywhere in the file, for the cross-file collision check.
function collectIds(file) {
  const ids = new Set([file.companyId]);
  const walk = (value) => {
    if (Array.isArray(value)) return value.forEach(walk);
    if (value && typeof value === 'object') {
      for (const [key, entry] of Object.entries(value)) {
        if (key === 'id' && typeof entry === 'string') ids.add(entry);
        else walk(entry);
      }
    }
  };
  walk(file.tables);
  walk(file.rawTables);
  return ids;
}

function verifyFile(file, label) {
  // Counts agree with the data.
  for (const [name, count] of Object.entries(file.counts)) {
    const rows = file.tables[name] ?? file.rawTables?.[name];
    if (!Array.isArray(rows) || rows.length !== count) {
      throw new Error(`${label}: count mismatch for ${name}`);
    }
  }
  // Journals balance.
  for (const entry of file.tables.journalEntry) {
    const lines = file.tables.journalLine.filter((line) => line.journalEntryId === entry.id);
    const debit = lines.reduce((sum, line) => sum + Number(line.debit), 0);
    const credit = lines.reduce((sum, line) => sum + Number(line.credit), 0);
    if (debit !== credit || money4(debit) !== entry.totalDebit || money4(credit) !== entry.totalCredit) {
      throw new Error(`${label}: journal ${entry.entryNumber} is not balanced`);
    }
  }
  // Ids are unique inside the file.
  const ids = [...collectIds(file)];
  if (new Set(ids).size !== ids.length) throw new Error(`${label}: duplicate id inside the file`);
  return ids;
}

function money4(n) {
  return n.toFixed(4);
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const fileA = buildCompanyTestFile('A');
  const fileB = buildCompanyTestFile('B');

  for (const user of [...fileA.tables.user, ...fileB.tables.user]) {
    if (!(await argon2.verify(user.passwordHash, 'Admin@12345'))) {
      throw new Error('Password hash is invalid for user ' + user.username);
    }
  }

  const idsA = verifyFile(fileA, 'file 1');
  const idsB = verifyFile(fileB, 'file 2');
  const overlap = idsA.filter((id) => new Set(idsB).has(id));
  if (overlap.length > 0) throw new Error('The two files share ids: ' + overlap.join(','));

  const outDir = join(rootDir, 'backend', 'src', 'modules', 'backup', 'fixtures');
  mkdirSync(outDir, { recursive: true });
  const file1 = join(outDir, 'company-restore-test-1.json');
  const file2 = join(outDir, 'company-restore-test-2.json');
  writeFileSync(file1, JSON.stringify(fileA, null, 2), 'utf8');
  writeFileSync(file2, JSON.stringify(fileB, null, 2), 'utf8');

  const rows1 = Object.values(fileA.counts).reduce((a, b) => a + b, 0);
  const rows2 = Object.values(fileB.counts).reduce((a, b) => a + b, 0);
  console.log(`Wrote ${file1} (${rows1} rows)`);
  console.log(`Wrote ${file2} (${rows2} rows)`);
  console.log('Verified: counts match, journals balance, ids unique per file, zero ids shared between the files, demo login hash valid.');
}
