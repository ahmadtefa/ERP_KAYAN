// Generates the two FULL company restore test files Ahmed asked for: each is a
// disposable DEMO company full of data (customers, suppliers, items, stock,
// invoices, journals, vouchers, warehouses) on an EIGHT_DIGIT chart, so it
// restores into an eight-digit company as well as a legacy one. Ids are fresh
// random UUIDs per file and the two files share nothing.
//
// Run:  node tools/generate_full_company_test_backups.mjs
// Output: backend/src/modules/backup/fixtures/company-full-test-1.json.gz and
// company-full-test-2.json.gz (kept compressed in the repo; the PG spec
// gunzips them). The plain JSON written next to the .gz is delivery output
// only and is NOT committed.
import { randomUUID } from 'node:crypto';
import { writeFileSync, mkdirSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../backend/package.json', import.meta.url));
const argon2 = require('argon2');

const here = dirname(fileURLToPath(import.meta.url));
const rootDir = join(here, '..');

const PASSWORD_HASH = '$argon2id$v=19$m=65536,t=3,p=4$+74on6554NwUppnFg5r85w$10AECDDGGLlb3m1D2/eA+LiIQVn3AH9kvXc2jJ/ZDZ0';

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

// Amounts are integers of 0.0001 EGP so thousands of sums stay exact.
const money = (units) => (units / 10000).toFixed(4);
const qty4 = (n) => n.toFixed(4);

// A tiny seeded RNG so volumes and picks are stable per variant.
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

const FIRST = ['أحمد', 'محمد', 'محمود', 'مصطفى', 'خالد', 'طارق', 'هشام', 'كريم', 'سامح', 'وليد', 'منى', 'هالة', 'سارة', 'دينا', 'رانيا', 'نهى', 'أسماء', 'ياسمين', 'علاء', 'حاتم'];
const FAMILY = ['القليتي', 'السيد', 'عبد الله', 'الشاذلي', 'عوض', 'النجار', 'البدري', 'سليم', 'فؤاد', 'الحسيني', 'مرسي', 'شعبان', 'الطيب', 'عرفة', 'بلال', 'سرور'];
const TRADE = ['للتجارة', 'للتوريدات', 'للمواد الغذائية', 'للأجهزة الكهربائية', 'للبلاستيك', 'للأقمشة', 'للحديد والصلب', 'للأدوات المكتبية', 'للمنظفات', 'للأدوية', 'للأخشاب', 'للسيراميك'];
const GOODS = ['مسامير', 'مفكات', 'كابلات', 'مفاتيح كهرباء', 'أكياس بلاستيك', 'كراتين', 'أقلام جافة', 'ورق تصوير', 'منظف أرضيات', 'صابون سائل', 'زيت طعام', 'سكر معبأ', 'أرز معبأ', 'شاي معبأ', 'مياه معدنية', 'بسكويت', 'عدس', 'فاصوليا', 'معكرونة', 'دقيق'];

export function buildFullCompanyTestFile(variant) {
  const isA = variant === 'A';
  const rand = rng(isA ? 20261201 : 20261202);
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));

  const companyId = randomUUID();
  const branchHqId = randomUUID();
  const branch2Id = randomUUID();
  const branch3Id = randomUUID();
  const branches = [
    { id: branchHqId, companyId, code: 'MAIN', nameEn: 'Head Office', nameAr: 'المركز الرئيسي', isActive: true, kind: 'HEADQUARTERS', parentBranchId: null, createdAt: now, updatedAt: now },
    { id: branch2Id, companyId, code: 'BR2', nameEn: 'Second Branch', nameAr: 'فرع المعادي', isActive: true, kind: 'BRANCH', parentBranchId: branchHqId, createdAt: now, updatedAt: now },
    { id: branch3Id, companyId, code: 'BR3', nameEn: 'Third Branch', nameAr: 'فرع طنطا', isActive: true, kind: 'BRANCH', parentBranchId: branchHqId, createdAt: now, updatedAt: now },
  ];
  const branchIds = [branchHqId, branch2Id, branch3Id];

  const companyNameAr = isA ? 'شركة الاختبار الكامل أ' : 'شركة الاختبار الكامل ب';
  const companyNameEn = isA ? 'Full Test Company A' : 'Full Test Company B';
  const tag = isA ? 'أ' : 'ب';

  // ---- users, roles -------------------------------------------------------
  const roleAdminId = randomUUID();
  const roleAcctId = randomUUID();
  const roleKeeperId = randomUUID();
  const userAdminId = randomUUID();
  const userAcctId = randomUUID();
  const userKeeperId = randomUUID();
  const roles = [
    { id: roleAdminId, companyId, code: 'ADMIN', nameEn: 'System Administrator', nameAr: 'مدير النظام', isSystem: false, createdAt: now, updatedAt: now },
    { id: roleAcctId, companyId, code: 'ACCOUNTANT', nameEn: 'Chief Accountant', nameAr: 'كبير المحاسبين', isSystem: false, createdAt: now, updatedAt: now },
    { id: roleKeeperId, companyId, code: 'KEEPER', nameEn: 'Warehouse Keeper', nameAr: 'أمين المخزن', isSystem: false, createdAt: now, updatedAt: now },
  ];
  const rolePermissions = [
    { roleId: roleAdminId, permissionId: '00000000-0000-4000-8000-000000000001', permissionCode: 'accounting.accounts.read' },
    { roleId: roleAdminId, permissionId: '00000000-0000-4000-8000-000000000002', permissionCode: 'accounting.accounts.create' },
    { roleId: roleAcctId, permissionId: '00000000-0000-4000-8000-000000000001', permissionCode: 'accounting.accounts.read' },
    { roleId: roleKeeperId, permissionId: '00000000-0000-4000-8000-000000000001', permissionCode: 'accounting.accounts.read' },
  ];
  const users = [
    { id: userAdminId, companyId, username: 'admin', email: 'admin@kayan-erp.local', fullNameEn: 'System Administrator', fullNameAr: 'مدير النظام المالي', passwordHash: PASSWORD_HASH, isActive: true, isSuperAdmin: true, failedLoginCount: 0, createdAt: now, updatedAt: now },
    { id: userAcctId, companyId, username: 'accountant', email: 'accountant@kayan-erp.local', fullNameEn: 'Chief Accountant', fullNameAr: 'محاسب عام', passwordHash: PASSWORD_HASH, isActive: true, isSuperAdmin: false, failedLoginCount: 0, createdAt: now, updatedAt: now },
    { id: userKeeperId, companyId, username: 'keeper', email: 'keeper@kayan-erp.local', fullNameEn: 'Warehouse Keeper', fullNameAr: 'أمين المخزن', passwordHash: PASSWORD_HASH, isActive: true, isSuperAdmin: false, failedLoginCount: 0, createdAt: now, updatedAt: now },
  ];
  const userRoles = [
    { userId: userAdminId, roleId: roleAdminId, companyId, branchId: null },
    { userId: userAcctId, roleId: roleAcctId, companyId, branchId: null },
    { userId: userKeeperId, roleId: roleKeeperId, companyId, branchId: branchHqId },
  ];
  const userBranches = [
    { userId: userAdminId, branchId: branchHqId },
    { userId: userAdminId, branchId: branch2Id },
    { userId: userAdminId, branchId: branch3Id },
    { userId: userAcctId, branchId: branchHqId },
    { userId: userKeeperId, branchId: branchHqId },
  ];

  // ---- fiscal year --------------------------------------------------------
  const fiscalPeriods = [];
  const periodIds = [];
  for (let m = 0; m < 12; m++) {
    const id = randomUUID();
    periodIds.push(id);
    const start = new Date(Date.UTC(2026, m, 1));
    const end = new Date(Date.UTC(2026, m + 1, 0, 23, 59, 59));
    fiscalPeriods.push({
      id, companyId, code: `FY2026-${String(m + 1).padStart(2, '0')}`,
      nameEn: `Period 2026-${String(m + 1).padStart(2, '0')}`, nameAr: `الفترة 2026-${String(m + 1).padStart(2, '0')}`,
      startDate: start.toISOString(), endDate: end.toISOString(),
      status: m < 10 ? 'CLOSED' : 'OPEN', createdAt: now, updatedAt: now,
    });
  }
  const day = (month, d) => new Date(Date.UTC(2026, month - 1, d)).toISOString();

  // ---- eight-digit chart --------------------------------------------------
  const acc = Object.fromEntries([
    'cash', 'bank', 'ar', 'inventory', 'vatIn', 'equipment', 'ap', 'vatOut',
    'capital', 'retained', 'sales', 'cogs', 'salaries', 'rent',
  ].map((name) => [name, randomUUID()]));
  const account = (id, code, nameEn, nameAr, type, parentId, isPostable) => ({
    id, companyId, code, nameEn, nameAr, type, parentId, isPostable, isActive: true, currency: 'EGP', createdAt: now, updatedAt: now,
  });
  const L2 = (code, en, ar, type) => account(randomUUID(), code, en, ar, type, null, false);
  const a01 = L2('01', 'Assets', 'الأصول', 'ASSET');
  const a02 = L2('02', 'Liabilities', 'الالتزامات', 'LIABILITY');
  const a03 = L2('03', 'Equity', 'حقوق الملكية', 'EQUITY');
  const a04 = L2('04', 'Revenue', 'الإيرادات', 'REVENUE');
  const a05 = L2('05', 'Expenses', 'المصروفات', 'EXPENSE');
  const a0101 = account(randomUUID(), '0101', 'Current Assets', 'الأصول المتداولة', 'ASSET', a01.id, false);
  const a0102 = account(randomUUID(), '0102', 'Fixed Assets', 'الأصول الثابتة', 'ASSET', a01.id, false);
  const a0201 = account(randomUUID(), '0201', 'Current Liabilities', 'الالتزامات المتداولة', 'LIABILITY', a02.id, false);
  const a0301 = account(randomUUID(), '0301', 'Capital', 'رأس المال', 'EQUITY', a03.id, false);
  const a0302 = account(randomUUID(), '0302', 'Retained Earnings', 'الأرباح المحتجزة', 'EQUITY', a03.id, false);
  const a0401 = account(randomUUID(), '0401', 'Operating Revenue', 'إيرادات التشغيل', 'REVENUE', a04.id, false);
  const a0501 = account(randomUUID(), '0501', 'Cost of Sales', 'تكلفة المبيعات', 'EXPENSE', a05.id, false);
  const a0502 = account(randomUUID(), '0502', 'Operating Expenses', 'مصروفات التشغيل', 'EXPENSE', a05.id, false);
  const a010101 = account(randomUUID(), '010101', 'Cash & Banks', 'النقدية والبنوك', 'ASSET', a0101.id, false);
  const a010102 = account(randomUUID(), '010102', 'Receivables', 'المدينون', 'ASSET', a0101.id, false);
  const a010103 = account(randomUUID(), '010103', 'Inventory', 'المخزون', 'ASSET', a0101.id, false);
  const a010104 = account(randomUUID(), '010104', 'Tax Assets', 'أصول ضريبية', 'ASSET', a0101.id, false);
  const a010201 = account(randomUUID(), '010201', 'Equipment', 'المعدات', 'ASSET', a0102.id, false);
  const a020101 = account(randomUUID(), '020101', 'Payables', 'الدائنون', 'LIABILITY', a0201.id, false);
  const a020102 = account(randomUUID(), '020102', 'Tax Liabilities', 'التزامات ضريبية', 'LIABILITY', a0201.id, false);
  const a030101 = account(randomUUID(), '030101', 'Paid-in Capital', 'رأس المال المدفوع', 'EQUITY', a0301.id, false);
  const a030201 = account(randomUUID(), '030201', 'Retained', 'الأرباح المحتجزة', 'EQUITY', a0302.id, false);
  const a040101 = account(randomUUID(), '040101', 'Sales', 'المبيعات', 'REVENUE', a0401.id, false);
  const a050101 = account(randomUUID(), '050101', 'COGS', 'تكلفة البضاعة المباعة', 'EXPENSE', a0501.id, false);
  const a050201 = account(randomUUID(), '050201', 'Salaries', 'الرواتب والأجور', 'EXPENSE', a0502.id, false);
  const a050202 = account(randomUUID(), '050202', 'Rent', 'الإيجارات', 'EXPENSE', a0502.id, false);
  const accounts = [
    a01, a02, a03, a04, a05,
    a0101, a0102, a0201, a0301, a0302, a0401, a0501, a0502,
    a010101, a010102, a010103, a010104, a010201, a020101, a020102,
    a030101, a030201, a040101, a050101, a050201, a050202,
    account(acc.cash, '01010101', 'Main Cash Box', 'الصندوق الرئيسي', 'ASSET', a010101.id, true),
    account(acc.bank, '01010102', 'CIB Current Account', 'البنك التجاري الدولي - جاري', 'ASSET', a010101.id, true),
    account(acc.ar, '01010201', 'Customers Receivable', 'العملاء (المدينون)', 'ASSET', a010102.id, true),
    account(acc.inventory, '01010301', 'Merchandise Inventory', 'مخزون بضاعة بغرض البيع', 'ASSET', a010103.id, true),
    account(acc.vatIn, '01010401', 'VAT Input', 'ضريبة القيمة المضافة - مدخلات', 'ASSET', a010104.id, true),
    account(acc.equipment, '01020101', 'Equipment & Computers', 'أجهزة ومعدات حاسوب', 'ASSET', a010201.id, true),
    account(acc.ap, '02010101', 'Suppliers Payable', 'الموردون (الدائنون)', 'LIABILITY', a020101.id, true),
    account(acc.vatOut, '02010201', 'VAT Output', 'ضريبة القيمة المضافة - مخرجات', 'LIABILITY', a020102.id, true),
    account(acc.capital, '03010101', 'Capital', 'رأس المال', 'EQUITY', a030101.id, true),
    account(acc.retained, '03020101', 'Retained Earnings', 'الأرباح المحتجزة', 'EQUITY', a030201.id, true),
    account(acc.sales, '04010101', 'Sales Revenue', 'إيرادات المبيعات', 'REVENUE', a040101.id, true),
    account(acc.cogs, '05010101', 'Cost of Goods Sold', 'تكلفة البضاعة المباعة', 'EXPENSE', a050101.id, true),
    account(acc.salaries, '05020101', 'Salaries & Wages', 'الرواتب والأجور', 'EXPENSE', a050201.id, true),
    account(acc.rent, '05020201', 'Rent Expense', 'إيجار المكاتب والفروع', 'EXPENSE', a050202.id, true),
  ];

  // ---- master data ----------------------------------------------------------
  const N_CUST = 1500;
  const N_SUPP = 900;
  const N_ITEM = 1500;
  const N_SALE = 1800;
  const N_PUR = 1200;
  const N_VOUCH = 900;
  const N_ADJ = 300;
  const N_MISC_JE = 400;

  const customers = [];
  const customerIds = [];
  for (let i = 0; i < N_CUST; i++) {
    const id = randomUUID();
    customerIds.push(id);
    customers.push({
      id, companyId, code: `CUST-${variant}-${String(i + 1).padStart(5, '0')}`,
      nameEn: `Customer ${variant} ${i + 1}`,
      nameAr: `${pick(FIRST)} ${pick(FAMILY)} ${pick(TRADE)}`,
      phone: `010${String(10000000 + i).slice(-8)}`, email: null, taxNumber: null, address: null,
      creditLimit: money(int(50, 500) * 10000000), isActive: true, createdAt: now, updatedAt: now,
    });
  }
  const suppliers = [];
  const supplierIds = [];
  for (let i = 0; i < N_SUPP; i++) {
    const id = randomUUID();
    supplierIds.push(id);
    suppliers.push({
      id, companyId, code: `SUPP-${variant}-${String(i + 1).padStart(5, '0')}`,
      nameEn: `Supplier ${variant} ${i + 1}`,
      nameAr: `شركة ${pick(FAMILY)} ${pick(TRADE)}`,
      phone: `011${String(20000000 + i).slice(-8)}`, email: null, taxNumber: null, address: null,
      isActive: true, createdAt: now, updatedAt: now,
    });
  }

  const itemCategories = [];
  const categoryIds = [];
  for (let i = 0; i < 12; i++) {
    const id = randomUUID();
    categoryIds.push(id);
    itemCategories.push({
      id, companyId, code: `CAT-${String(i + 1).padStart(2, '0')}`,
      nameEn: `Category ${i + 1}`, nameAr: `${pick(GOODS)} (${i + 1})`,
      isActive: true, createdAt: now, updatedAt: now,
    });
  }

  const items = [];
  const itemIds = [];
  const itemCost = []; // units of 0.0001
  const itemPrice = [];
  for (let i = 0; i < N_ITEM; i++) {
    const id = randomUUID();
    itemIds.push(id);
    const cost = int(200, 90000) * 10000; // 200.0000 .. 90000.0000
    const price = Math.round(cost * (115 + int(0, 40)) / 100);
    itemCost.push(cost);
    itemPrice.push(price);
    items.push({
      id, companyId, code: `ITEM-${variant}-${String(i + 1).padStart(5, '0')}`,
      nameEn: `Item ${variant} ${i + 1}`,
      nameAr: `${pick(GOODS)} ${tag}${i + 1}`,
      unit: 'قطعة', barcode: `622${variant === 'A' ? '1' : '2'}${String(100000000 + i).slice(-9)}`,
      salePrice: money(price), taxRate: '14.0000',
      categoryId: categoryIds[i % 12],
      isStockTracked: true, isActive: true, createdAt: now, updatedAt: now,
    });
  }
  const itemUnits = itemIds.map((id) => ({ itemId: id, unit: 'قطعة', factor: '1.0000' }));
  const itemCostHistory = itemIds.map((id, i) => ({
    companyId, branchId: branchHqId, itemId: id, occurredAt: day(1, 15),
    quantityAfter: '0.0000', valueAfter: '0.0000', unitCostAfter: money(itemCost[i]),
    sourceType: 'OPENING', createdAt: now,
  }));

  const priceLists = [
    { id: randomUUID(), companyId, code: 'RETAIL', nameEn: 'Retail Price', nameAr: 'سعر القطاعي', isActive: true, createdAt: now, updatedAt: now },
    { id: randomUUID(), companyId, code: 'WHOLESALE', nameEn: 'Wholesale Price', nameAr: 'سعر الجملة', isActive: true, createdAt: now, updatedAt: now },
  ];
  const priceListItems = [];
  for (let i = 0; i < N_ITEM; i++) {
    priceListItems.push({ priceListId: priceLists[0].id, itemId: itemIds[i], price: money(itemPrice[i]) });
    priceListItems.push({ priceListId: priceLists[1].id, itemId: itemIds[i], price: money(Math.round(itemPrice[i] * 0.93)) });
  }

  // ---- warehouses ---------------------------------------------------------
  const warehouses = [];
  const warehouseIds = [];
  const whNames = [['Main Warehouse', 'المخزن الرئيسي'], ['Spare Parts Warehouse', 'مخزن قطع الغيار'], ['Maadi Warehouse', 'مخزن المعادي'], ['Tanta Warehouse', 'مخزن طنطا'], ['Returns Warehouse', 'مخزن المرتجعات'], ['Exhibition Warehouse', 'مخزن المعرض']];
  for (let i = 0; i < 6; i++) {
    const id = randomUUID();
    warehouseIds.push(id);
    warehouses.push({
      id, companyId, branchId: branchIds[i % 3], code: `WH-${i + 1}`,
      nameEn: whNames[i][0], nameAr: whNames[i][1], isActive: true, createdAt: now, updatedAt: now,
    });
  }
  const storageLocations = [];
  for (let i = 0; i < 6; i++) {
    for (let s = 0; s < 2; s++) {
      storageLocations.push({
        id: randomUUID(), companyId, branchId: branchIds[i % 3], warehouseId: warehouseIds[i],
        code: `WH${i + 1}-S${s + 1}`, nameEn: `Shelf ${s + 1}`, nameAr: `رف ${s + 1}`,
        isActive: true, createdAt: now, updatedAt: now,
      });
    }
  }
  const userWarehouseAccess = warehouseIds.map((id) => ({ companyId, userId: userKeeperId, warehouseId: id }));

  const cashAccounts = [
    { id: randomUUID(), companyId, code: 'BOX', nameEn: 'Main Cash Box', nameAr: 'الصندوق الرئيسي', accountId: acc.cash, isActive: true, createdAt: now, updatedAt: now },
    { id: randomUUID(), companyId, code: 'BANK', nameEn: 'CIB Current', nameAr: 'البنك التجاري الدولي', accountId: acc.bank, isActive: true, createdAt: now, updatedAt: now },
  ];

  // ---- documents -----------------------------------------------------------
  const journalEntries = [];
  const journalLines = [];
  const salesInvoices = [];
  const salesInvoiceLines = [];
  const purchaseInvoices = [];
  const purchaseInvoiceLines = [];
  const stockMovements = [];
  const cashVouchers = [];
  const stockDocuments = [];
  const stockDocumentLines = [];
  const inQty = new Array(N_ITEM).fill(0);
  const outQty = new Array(N_ITEM).fill(0);

  let jeSeq = 0;
  const addJournal = (entryDate, description, lines) => {
    const id = randomUUID();
    jeSeq += 1;
    const total = lines.reduce((sum, l) => sum + l.debitUnits, 0);
    const entry = {
      id, companyId, branchId: branchHqId,
      entryNumber: `JE-${variant}-2026-${String(jeSeq).padStart(5, '0')}`,
      entryDate, description, status: 'POSTED', currency: 'EGP',
      totalDebit: money(total), totalCredit: money(total),
      postedAt: now, postedBy: userAdminId, createdAt: now, updatedAt: now, createdBy: userAdminId,
    };
    journalEntries.push(entry);
    lines.forEach((l, i) => journalLines.push({
      id: randomUUID(), journalEntryId: id, lineNumber: i + 1, accountId: l.accountId,
      debit: money(l.debitUnits), credit: money(l.creditUnits), description: l.description,
    }));
    return id;
  };

  // Opening capital.
  addJournal(day(1, 1), 'قيد إيداع رأس المال الافتتاحي', [
    { accountId: acc.bank, debitUnits: 50000000000, creditUnits: 0, description: 'إيداع نقدي بالبنك' },
    { accountId: acc.capital, debitUnits: 0, creditUnits: 50000000000, description: 'رأس مال المساهمين' },
  ]);

  for (let i = 0; i < N_PUR; i++) {
    const itemIndex = int(0, N_ITEM - 1);
    const qty = int(20, 120);
    const sub = qty * itemCost[itemIndex];
    const tax = Math.round(sub * 0.14);
    const total = sub + tax;
    const id = randomUUID();
    const month = int(2, 10);
    const date = day(month, int(1, 28));
    const jeId = addJournal(date, `إثبات مشتريات فاتورة PI-${variant}-${i + 1}`, [
      { accountId: acc.inventory, debitUnits: sub, creditUnits: 0, description: 'إضافة بضاعة للمخزون' },
      { accountId: acc.vatIn, debitUnits: tax, creditUnits: 0, description: 'ضريبة مدخلات 14%' },
      { accountId: acc.ap, debitUnits: 0, creditUnits: total, description: 'استحقاق للمورد' },
    ]);
    purchaseInvoices.push({
      id, companyId, branchId: branchHqId,
      invoiceNumber: `PI-${variant}-2026-${String(i + 1).padStart(5, '0')}`,
      supplierReference: `REF-${variant}-${i + 1}`, invoiceDate: date, dueDate: day(month + 1, int(1, 28)),
      supplierId: supplierIds[i % N_SUPP], status: 'POSTED', currency: 'EGP',
      subTotal: money(sub), taxAmount: money(tax), totalAmount: money(total), paidAmount: money(total),
      notes: 'فاتورة مشتريات تجريبية', journalEntryId: jeId,
      postedAt: now, postedBy: userAdminId, createdAt: now, updatedAt: now, createdBy: userAdminId,
    });
    purchaseInvoiceLines.push({
      id: randomUUID(), invoiceId: id, lineNumber: 1, itemId: itemIds[itemIndex],
      description: items[itemIndex].nameAr, quantity: qty4(qty), unitPrice: money(itemCost[itemIndex]),
      taxRate: '14.0000', taxAmount: money(tax), lineTotal: money(total),
    });
    stockMovements.push({
      id: randomUUID(), companyId, branchId: branchHqId, itemId: itemIds[itemIndex], movementDate: date,
      direction: 'IN', quantity: qty4(qty), unitCost: money(itemCost[itemIndex]), totalCost: money(sub),
      referenceType: 'PURCHASE_INVOICE', referenceId: id,
      referenceNumber: `PI-${variant}-2026-${String(i + 1).padStart(5, '0')}`,
      notes: 'استلام بضاعة فاتورة مشتريات', createdAt: now, createdBy: userKeeperId,
    });
    inQty[itemIndex] += qty;
  }

  for (let i = 0; i < N_SALE; i++) {
    const itemIndex = int(0, N_ITEM - 1);
    const qty = Math.max(1, Math.min(int(2, 25), inQty[itemIndex] - outQty[itemIndex] - 5));
    if (inQty[itemIndex] - outQty[itemIndex] - qty < 0) continue;
    const sub = qty * itemPrice[itemIndex];
    const tax = Math.round(sub * 0.14);
    const total = sub + tax;
    const cogs = qty * itemCost[itemIndex];
    const id = randomUUID();
    const month = int(3, 11);
    const date = day(month, int(1, 28));
    const jeId = addJournal(date, `إثبات مبيعات فاتورة SI-${variant}-${i + 1}`, [
      { accountId: acc.ar, debitUnits: total, creditUnits: 0, description: 'استحقاق قيمة الفاتورة على العميل' },
      { accountId: acc.sales, debitUnits: 0, creditUnits: sub, description: 'إيراد المبيعات' },
      { accountId: acc.vatOut, debitUnits: 0, creditUnits: tax, description: 'ضريبة القيمة المضافة 14%' },
    ]);
    salesInvoices.push({
      id, companyId, branchId: branchHqId,
      invoiceNumber: `SI-${variant}-2026-${String(i + 1).padStart(5, '0')}`,
      invoiceDate: date, dueDate: day(month + 1, int(1, 28)),
      customerId: customerIds[i % N_CUST], status: 'POSTED', currency: 'EGP',
      subTotal: money(sub), taxAmount: money(tax), totalAmount: money(total), paidAmount: '0.0000',
      costOfGoods: money(cogs), notes: 'فاتورة مبيعات تجريبية', journalEntryId: jeId,
      postedAt: now, postedBy: userAdminId, createdAt: now, updatedAt: now, createdBy: userAdminId,
    });
    salesInvoiceLines.push({
      id: randomUUID(), invoiceId: id, lineNumber: 1, itemId: itemIds[itemIndex],
      description: items[itemIndex].nameAr, quantity: qty4(qty), unitPrice: money(itemPrice[itemIndex]),
      taxRate: '14.0000', taxAmount: money(tax), lineTotal: money(total),
      unitCost: money(itemCost[itemIndex]), costTotal: money(cogs),
    });
    stockMovements.push({
      id: randomUUID(), companyId, branchId: branchHqId, itemId: itemIds[itemIndex], movementDate: date,
      direction: 'OUT', quantity: qty4(qty), unitCost: money(itemCost[itemIndex]), totalCost: money(cogs),
      referenceType: 'SALES_INVOICE', referenceId: id,
      referenceNumber: `SI-${variant}-2026-${String(i + 1).padStart(5, '0')}`,
      notes: 'صرف بضاعة فاتورة مبيعات', createdAt: now, createdBy: userKeeperId,
    });
    outQty[itemIndex] += qty;
  }

  // Cash receipts from customers and payments to suppliers, each with its journal.
  for (let i = 0; i < N_VOUCH; i++) {
    const receipt = i % 2 === 0;
    const amount = int(5000, 250000) * 10000;
    const id = randomUUID();
    const month = int(3, 11);
    const date = day(month, int(1, 28));
    const jeId = addJournal(date, receipt ? `سند قبض رقم RCV-${variant}-${i + 1}` : `سند صرف رقم PAY-${variant}-${i + 1}`,
      receipt
        ? [
            { accountId: acc.cash, debitUnits: amount, creditUnits: 0, description: 'تحصيل نقدي من عميل' },
            { accountId: acc.ar, debitUnits: 0, creditUnits: amount, description: 'تخفيض مديونية العميل' },
          ]
        : [
            { accountId: acc.ap, debitUnits: amount, creditUnits: 0, description: 'تخفيض مستحقات المورد' },
            { accountId: acc.cash, debitUnits: 0, creditUnits: amount, description: 'سداد نقدي لمورد' },
          ]);
    cashVouchers.push({
      id, companyId, branchId: branchHqId,
      voucherNumber: `${receipt ? 'RCV' : 'PAY'}-${variant}-2026-${String(i + 1).padStart(5, '0')}`,
      voucherDate: date, kind: receipt ? 'RECEIPT' : 'PAYMENT',
      cashAccountId: cashAccounts[0].id, amount: money(amount), currency: 'EGP',
      customerId: receipt ? customerIds[i % N_CUST] : null,
      supplierId: receipt ? null : supplierIds[i % N_SUPP],
      counterAccountId: null, description: receipt ? 'تحصيل من عميل' : 'سداد إلى مورد',
      journalEntryId: jeId, status: 'POSTED',
      createdAt: now, updatedAt: now, createdBy: userAcctId,
    });
  }

  // Monthly salaries and rent journals.
  for (let i = 0; i < N_MISC_JE; i++) {
    const month = 2 + (i % 10);
    const salaries = int(80, 140) * 10000000;
    const rent = int(15, 30) * 10000000;
    const total = salaries + rent;
    addJournal(day(month, 28), `مصروفات شهر 2026-${String(month).padStart(2, '0')} (${i + 1})`, [
      { accountId: acc.salaries, debitUnits: salaries, creditUnits: 0, description: 'رواتب الشهر' },
      { accountId: acc.rent, debitUnits: rent, creditUnits: 0, description: 'إيجار الشهر' },
      { accountId: acc.cash, debitUnits: 0, creditUnits: total, description: 'صرف من الصندوق' },
    ]);
  }

  // Stock adjustments.
  for (let i = 0; i < N_ADJ; i++) {
    const id = randomUUID();
    const itemIndex = int(0, N_ITEM - 1);
    const qty = int(1, 5);
    stockDocuments.push({
      id, companyId, branchId: branchHqId, kind: 'ADJUSTMENT',
      documentNumber: `ADJ-${variant}-2026-${String(i + 1).padStart(5, '0')}`,
      documentDate: day(int(4, 11), int(1, 28)), status: 'POSTED',
      reason: 'تسوية جرد تجريبية', notes: null,
      createdAt: now, updatedAt: now, createdBy: userKeeperId,
    });
    stockDocumentLines.push({
      id: randomUUID(), documentId: id, itemId: itemIds[itemIndex], lineNumber: 1,
      quantity: qty4(qty), unitCost: money(itemCost[itemIndex]),
    });
  }

  // ---- balances -------------------------------------------------------------
  const stockBalances = [];
  const warehouseStockBalances = [];
  for (let i = 0; i < N_ITEM; i++) {
    const net = inQty[i] - outQty[i];
    if (net <= 0) continue;
    const value = net * itemCost[i];
    stockBalances.push({ companyId, branchId: branchHqId, itemId: itemIds[i], quantity: qty4(net), value: money(value), updatedAt: now });
    warehouseStockBalances.push({ companyId, branchId: branchHqId, warehouseId: warehouseIds[0], itemId: itemIds[i], quantity: qty4(net), value: money(value), updatedAt: now });
  }

  // ---- the rest -------------------------------------------------------------
  const openingBalanceId = randomUUID();
  const openingBalances = [
    { id: openingBalanceId, companyId, branchId: branchHqId, documentNumber: `OB-${variant}-2026-00001`, asOfDate: day(1, 1), status: 'POSTED', createdAt: now, updatedAt: now, createdBy: userAdminId },
  ];
  const openingBalanceLines = [
    { openingBalanceId, accountId: acc.bank, lineNumber: 1, debit: '5000000.0000', credit: '0.0000' },
    { openingBalanceId, accountId: acc.capital, lineNumber: 2, debit: '0.0000', credit: '5000000.0000' },
  ];

  const documentSequences = [
    { companyId, key: 'SALES_INVOICE', prefix: 'SI', nextValue: N_SALE + 1, updatedAt: now },
    { companyId, key: 'PURCHASE_INVOICE', prefix: 'PI', nextValue: N_PUR + 1, updatedAt: now },
    { companyId, key: 'JOURNAL', prefix: 'JE', nextValue: jeSeq + 1, updatedAt: now },
    { companyId, key: 'STOCK_DOCUMENT', prefix: 'ADJ', nextValue: N_ADJ + 1, updatedAt: now },
  ];

  const auditLogs = [
    { id: randomUUID(), companyId, userId: userAdminId, action: 'CREATE', entity: 'company_data', entityId: companyId, createdAt: now, after: { event: 'Disposable full restore test data generated' } },
    { id: randomUUID(), companyId, userId: userAdminId, action: 'UPDATE', entity: 'company_profile', entityId: companyId, createdAt: now, after: { event: 'Demo marker confirmed' } },
  ];

  const notifications = [
    { id: randomUUID(), companyId, type: 'SYSTEM', titleEn: 'Demo data', titleAr: 'بيانات تجريبية', dedupeKey: `demo-${variant}-1`, createdAt: now },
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
    itemCategory: itemCategories,
    customer: customers,
    supplier: suppliers,
    item: items,
    itemUnit: itemUnits,
    itemCostHistory: itemCostHistory,
    priceList: priceLists,
    priceListItem: priceListItems,
    warehouse: warehouses,
    storageLocation: storageLocations,
    userWarehouseAccess: userWarehouseAccess,
    cashAccount: cashAccounts,
    stockBalance: stockBalances,
    warehouseStockBalance: warehouseStockBalances,
    stockMovement: stockMovements,
    journalEntry: journalEntries,
    journalLine: journalLines,
    salesInvoice: salesInvoices,
    salesInvoiceLine: salesInvoiceLines,
    purchaseInvoice: purchaseInvoices,
    purchaseInvoiceLine: purchaseInvoiceLines,
    cashVoucher: cashVouchers,
    stockDocument: stockDocuments,
    stockDocumentLine: stockDocumentLines,
    openingBalance: openingBalances,
    openingBalanceLine: openingBalanceLines,
    documentSequence: documentSequences,
    auditLog: auditLogs,
    notification: notifications,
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
    companyName: `${companyNameAr} (بيانات اختبار كاملة يمكن حذفها)`,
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
      accountCodeScheme: 'EIGHT_DIGIT',
    },
    counts,
    tables,
    rawTables: Object.fromEntries(ALL_RAW_TABLES.map((name) => [name, []])),
  };
}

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
  for (const [name, count] of Object.entries(file.counts)) {
    const rows = file.tables[name] ?? file.rawTables?.[name];
    if (!Array.isArray(rows) || rows.length !== count) {
      throw new Error(`${label}: count mismatch for ${name}`);
    }
  }
  for (const entry of file.tables.journalEntry) {
    const lines = file.tables.journalLine.filter((line) => line.journalEntryId === entry.id);
    const units = (s) => Math.round(Number(s) * 10000);
    const debit = lines.reduce((sum, line) => sum + units(line.debit), 0);
    const credit = lines.reduce((sum, line) => sum + units(line.credit), 0);
    if (debit !== credit || money(debit) !== entry.totalDebit || money(credit) !== entry.totalCredit) {
      throw new Error(`${label}: journal ${entry.entryNumber} is not balanced`);
    }
  }
  // The eight-digit rule: 2/4/6/8 digits, each child extends its parent by two.
  const byId = new Map(file.tables.account.map((a) => [a.id, a]));
  for (const a of file.tables.account) {
    if (!/^[0-9]+$/.test(a.code) || ![2, 4, 6, 8].includes(a.code.length)) {
      throw new Error(`${label}: account ${a.code} has a bad length`);
    }
    const parent = a.parentId ? byId.get(a.parentId) : null;
    if (a.parentId && (!parent || a.code !== parent.code + a.code.slice(-2) || a.code.length !== parent.code.length + 2)) {
      throw new Error(`${label}: account ${a.code} does not extend its parent`);
    }
    if (a.isPostable && a.code.length !== 8) throw new Error(`${label}: postable account ${a.code} is not 8 digits`);
    if (!a.isPostable && a.code.length === 8) throw new Error(`${label}: header account ${a.code} is 8 digits`);
  }
  // Journal lines only touch postable accounts.
  const postable = new Set(file.tables.account.filter((a) => a.isPostable).map((a) => a.id));
  for (const line of file.tables.journalLine) {
    if (!postable.has(line.accountId)) throw new Error(`${label}: journal line touches a non-postable account`);
  }
  const ids = [...collectIds(file)];
  if (new Set(ids).size !== ids.length) throw new Error(`${label}: duplicate id inside the file`);
  return ids;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const fileA = buildFullCompanyTestFile('A');
  const fileB = buildFullCompanyTestFile('B');

  for (const user of [...fileA.tables.user, ...fileB.tables.user]) {
    if (!(await argon2.verify(user.passwordHash, 'Admin@12345'))) {
      throw new Error('Password hash is invalid for user ' + user.username);
    }
  }

  const idsA = verifyFile(fileA, 'file 1');
  const idsB = verifyFile(fileB, 'file 2');
  const setB = new Set(idsB);
  const overlap = idsA.filter((id) => setB.has(id));
  if (overlap.length > 0) throw new Error('The two files share ids: ' + overlap.join(','));

  const outDir = join(rootDir, 'backend', 'src', 'modules', 'backup', 'fixtures');
  mkdirSync(outDir, { recursive: true });
  // The repo keeps the compressed fixture only; the plain JSON is delivery
  // output (it is what Ahmed restores) and lives outside the repo.
  const plainDir = process.env.KAYAN_FULL_FIXTURE_OUT ?? '/downloads';
  for (const [name, file] of [['company-full-test-1', fileA], ['company-full-test-2', fileB]]) {
    const json = JSON.stringify(file, null, 2);
    writeFileSync(join(plainDir, `${name}.json`), json, 'utf8');
    writeFileSync(join(outDir, `${name}.json.gz`), gzipSync(Buffer.from(json, 'utf8')), 'utf8');
    const rows = Object.values(file.counts).reduce((a, b) => a + b, 0);
    console.log(`Wrote ${name}.json (${rows} rows, ${(json.length / 1048576).toFixed(1)} MB plain) and fixtures/${name}.json.gz`);
  }
  console.log('Verified: counts match, journals balance, chart is valid eight-digit, journal lines touch postable accounts only, ids unique per file, zero ids shared, demo login hash valid.');
}
