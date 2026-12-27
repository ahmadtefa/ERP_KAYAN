import { AccountType } from '@prisma/client';

/**
 * The starter chart of accounts for a new company, in the eight digit scheme:
 * 2, 4, 6 and 8 digit levels, each level adding two digits to its parent's
 * code. Only the 8-digit accounts take entries; the shorter levels are totals.
 *
 * It is a template to edit, not a statutory chart. The eight digit codes of the
 * accounts that automatic postings use are mirrored in
 * `EIGHT_DIGIT_ACCOUNT_CODES` (src/modules/accounting/account-map.service.ts);
 * a spec keeps the two in step.
 */
export interface StarterAccount {
  code: string;
  nameEn: string;
  nameAr: string;
  type: AccountType;
  parent?: string;
  postable: boolean;
}

const A = AccountType.ASSET;
const L = AccountType.LIABILITY;
const E = AccountType.EQUITY;
const R = AccountType.REVENUE;
const X = AccountType.EXPENSE;

function g(code: string, nameEn: string, nameAr: string, type: AccountType): StarterAccount {
  const parent = code.length > 2 ? code.slice(0, -2) : undefined;
  return { code, nameEn, nameAr, type, parent, postable: false };
}
function p(code: string, nameEn: string, nameAr: string, type: AccountType): StarterAccount {
  return { code, nameEn, nameAr, type, parent: code.slice(0, -2), postable: true };
}

export const EIGHT_DIGIT_STARTER_ACCOUNTS: StarterAccount[] = [
  g('01', 'Assets', 'الأصول', A),
  g('0101', 'Current assets', 'الأصول المتداولة', A),
  g('010101', 'Cash and banks', 'النقدية والبنوك', A),
  p('01010101', 'Cash on hand', 'النقدية بالصندوق', A),
  p('01010102', 'Bank — current account', 'البنك - الحساب الجاري', A),
  g('010102', 'Receivables', 'العملاء والمدينون', A),
  p('01010201', 'Accounts receivable', 'العملاء (المدينون)', A),
  g('010103', 'Inventory', 'المخزون', A),
  p('01010301', 'Inventory', 'المخزون', A),
  // The manufacturing add-on's two accounts, as posting accounts under the
  // inventory group: work in progress and finished goods.
  p('01010302', 'Work in progress', 'مواد تحت التشغيل', A),
  p('01010303', 'Finished goods', 'مخزون الإنتاج التام', A),
  g('010104', 'Tax receivable', 'ضرائب مدينة', A),
  p('01010401', 'VAT receivable', 'ضريبة القيمة المضافة - مدخلات', A),
  g('0102', 'Non-current assets', 'الأصول غير المتداولة', A),
  g('010201', 'Fixed assets', 'الأصول الثابتة', A),
  p('01020101', 'Furniture and fixtures', 'الأثاث والتجهيزات', A),
  p('01020102', 'Vehicles', 'السيارات', A),
  g('010202', 'Accumulated depreciation', 'مجمع الإهلاك', A),
  p('01020201', 'Accumulated depreciation', 'مجمع الإهلاك', A),

  g('02', 'Liabilities', 'الالتزامات', L),
  g('0201', 'Current liabilities', 'الالتزامات المتداولة', L),
  g('020101', 'Payables', 'الموردون والدائنون', L),
  p('02010101', 'Accounts payable', 'الموردون (الدائنون)', L),
  g('020102', 'Accruals', 'مستحقات', L),
  p('02010201', 'Accrued expenses', 'مصروفات مستحقة', L),
  p('02010202', 'Salaries payable', 'رواتب مستحقة', L),
  g('020103', 'Tax payable', 'ضرائب دائنة', L),
  p('02010301', 'VAT payable', 'ضريبة القيمة المضافة - مخرجات', L),

  g('03', 'Equity', 'حقوق الملكية', E),
  g('0301', 'Owners equity', 'حقوق الملاك', E),
  g('030101', 'Capital', 'رأس المال', E),
  p('03010101', 'Capital', 'رأس المال', E),
  g('030102', 'Retained earnings', 'الأرباح المحتجزة', E),
  p('03010201', 'Retained earnings', 'الأرباح المحتجزة', E),
  g('030103', 'Opening balances', 'أرصدة افتتاحية', E),
  p('03010301', 'Opening balance equity', 'أرصدة افتتاحية', E),

  g('04', 'Revenue', 'الإيرادات', R),
  g('0401', 'Operating revenue', 'إيرادات التشغيل', R),
  g('040101', 'Sales', 'المبيعات', R),
  p('04010101', 'Sales revenue', 'إيرادات المبيعات', R),
  p('04010102', 'Sales returns', 'مردودات المبيعات', R),
  g('0402', 'Other revenue', 'إيرادات أخرى', R),
  g('040201', 'Other income', 'إيرادات متنوعة', R),
  p('04020101', 'Other income', 'إيرادات أخرى', R),

  g('05', 'Expenses', 'المصروفات', X),
  g('0501', 'Cost of sales', 'تكلفة المبيعات', X),
  g('050101', 'Cost of goods', 'تكلفة البضاعة', X),
  p('05010101', 'Cost of goods sold', 'تكلفة المبيعات', X),
  p('05010102', 'Inventory differences', 'فروق المخزون', X),
  g('0502', 'Operating expenses', 'مصروفات التشغيل', X),
  g('050201', 'General expenses', 'مصروفات عمومية', X),
  p('05020101', 'Salaries and wages', 'الرواتب والأجور', X),
  p('05020102', 'Rent', 'الإيجار', X),
  p('05020103', 'Utilities', 'المرافق والخدمات', X),
  p('05020104', 'Depreciation expense', 'مصروف الإهلاك', X),
  p('05020105', 'Professional fees', 'أتعاب مهنية', X),
  p('05020106', 'Electricity', 'الكهرباء', X),
  p('05020107', 'Water', 'المياه', X),
  p('05020108', 'Telephone and internet', 'الهاتف والإنترنت', X),
  p('05020109', 'Transport and fuel', 'النقل والوقود', X),
  p('05020110', 'Marketing and advertising', 'التسويق والإعلان', X),
  p('05020111', 'Repairs and maintenance', 'الصيانة والإصلاح', X),
  p('05020112', 'Bank charges', 'مصروفات بنكية', X),
  p('05020113', 'Office supplies', 'أدوات مكتبية ومطبوعات', X),
  p('05020114', 'Other expenses', 'مصروفات متنوعة', X),
  // The two expenses a farm posts through that no trading company needs. They
  // are here so a fresh installation's add-on activation can fill the dairy
  // farm's own settings from the chart instead of leaving the boxes empty and
  // refusing the first ration it issues.
  p('05020121', 'Farm feed', 'أعلاف المزرعة', X),
  p('05020122', 'Veterinary drugs and vaccines', 'أدوية ولقاحات', X),
  p('05020123', 'Seeds and fertiliser', 'تقاوي وأسمدة', X),
];

/**
 * The previous four digit starter chart. Used only when a test or fixture asks
 * for it with KAYAN_SEED_ACCOUNT_CODE_SCHEME=LEGACY, so the legacy API paths
 * (an existing company keeps its chart) stay covered by the scenario scripts.
 */
export const LEGACY_STARTER_ACCOUNTS: StarterAccount[] = [
  { code: '1', nameEn: 'Assets', nameAr: 'الأصول', type: A, postable: false },
  { code: '11', nameEn: 'Current assets', nameAr: 'الأصول المتداولة', type: A, parent: '1', postable: false },
  { code: '1101', nameEn: 'Cash on hand', nameAr: 'النقدية بالصندوق', type: A, parent: '11', postable: true },
  { code: '1102', nameEn: 'Bank — current account', nameAr: 'البنك - الحساب الجاري', type: A, parent: '11', postable: true },
  { code: '1103', nameEn: 'Accounts receivable', nameAr: 'العملاء (المدينون)', type: A, parent: '11', postable: true },
  { code: '1104', nameEn: 'Inventory', nameAr: 'المخزون', type: A, parent: '11', postable: true },
  { code: '1105', nameEn: 'VAT receivable', nameAr: 'ضريبة القيمة المضافة - مدخلات', type: A, parent: '11', postable: true },
  // The manufacturing add-on posts through these two roles: material is moved
  // from inventory into work in progress, and a completed order moves the cost
  // from work in progress into finished goods. They are ordinary assets, so a
  // company that never installs the add-on simply carries two empty accounts.
  { code: '1106', nameEn: 'Work in progress', nameAr: 'مواد تحت التشغيل', type: A, parent: '11', postable: true },
  { code: '1107', nameEn: 'Finished goods', nameAr: 'مخزون الإنتاج التام', type: A, parent: '11', postable: true },
  { code: '12', nameEn: 'Non-current assets', nameAr: 'الأصول غير المتداولة', type: A, parent: '1', postable: false },
  { code: '1201', nameEn: 'Furniture and fixtures', nameAr: 'الأثاث والتجهيزات', type: A, parent: '12', postable: true },
  { code: '1202', nameEn: 'Vehicles', nameAr: 'السيارات', type: A, parent: '12', postable: true },
  { code: '1203', nameEn: 'Accumulated depreciation', nameAr: 'مجمع الإهلاك', type: A, parent: '12', postable: true },

  { code: '2', nameEn: 'Liabilities', nameAr: 'الالتزامات', type: L, postable: false },
  { code: '2101', nameEn: 'Accounts payable', nameAr: 'الموردون (الدائنون)', type: L, parent: '2', postable: true },
  { code: '2102', nameEn: 'Accrued expenses', nameAr: 'مصروفات مستحقة', type: L, parent: '2', postable: true },
  { code: '2103', nameEn: 'VAT payable', nameAr: 'ضريبة القيمة المضافة - مخرجات', type: L, parent: '2', postable: true },
  { code: '2104', nameEn: 'Salaries payable', nameAr: 'رواتب مستحقة', type: L, parent: '2', postable: true },

  { code: '3', nameEn: 'Equity', nameAr: 'حقوق الملكية', type: E, postable: false },
  { code: '3101', nameEn: 'Capital', nameAr: 'رأس المال', type: E, parent: '3', postable: true },
  { code: '3102', nameEn: 'Retained earnings', nameAr: 'الأرباح المحتجزة', type: E, parent: '3', postable: true },
  { code: '3103', nameEn: 'Opening balance equity', nameAr: 'أرصدة افتتاحية', type: E, parent: '3', postable: true },

  { code: '4', nameEn: 'Revenue', nameAr: 'الإيرادات', type: R, postable: false },
  { code: '4101', nameEn: 'Sales revenue', nameAr: 'إيرادات المبيعات', type: R, parent: '4', postable: true },
  { code: '4102', nameEn: 'Sales returns', nameAr: 'مردودات المبيعات', type: R, parent: '4', postable: true },
  { code: '4103', nameEn: 'Other income', nameAr: 'إيرادات أخرى', type: R, parent: '4', postable: true },

  { code: '5', nameEn: 'Expenses', nameAr: 'المصروفات', type: X, postable: false },
  { code: '5101', nameEn: 'Cost of goods sold', nameAr: 'تكلفة المبيعات', type: X, parent: '5', postable: true },
  { code: '5102', nameEn: 'Salaries and wages', nameAr: 'الرواتب والأجور', type: X, parent: '5', postable: true },
  { code: '5103', nameEn: 'Rent', nameAr: 'الإيجار', type: X, parent: '5', postable: true },
  { code: '5104', nameEn: 'Utilities', nameAr: 'المرافق والخدمات', type: X, parent: '5', postable: true },
  { code: '5105', nameEn: 'Depreciation expense', nameAr: 'مصروف الإهلاك', type: X, parent: '5', postable: true },
  { code: '5106', nameEn: 'Professional fees', nameAr: 'أتعاب مهنية', type: X, parent: '5', postable: true },
  { code: '5107', nameEn: 'Inventory differences', nameAr: 'فروق المخزون', type: X, parent: '5', postable: true },
  { code: '5108', nameEn: 'Electricity', nameAr: 'الكهرباء', type: X, parent: '5', postable: true },
  { code: '5109', nameEn: 'Water', nameAr: 'المياه', type: X, parent: '5', postable: true },
  { code: '5110', nameEn: 'Telephone and internet', nameAr: 'الهاتف والإنترنت', type: X, parent: '5', postable: true },
  { code: '5111', nameEn: 'Transport and fuel', nameAr: 'النقل والوقود', type: X, parent: '5', postable: true },
  { code: '5112', nameEn: 'Marketing and advertising', nameAr: 'التسويق والإعلان', type: X, parent: '5', postable: true },
  { code: '5113', nameEn: 'Repairs and maintenance', nameAr: 'الصيانة والإصلاح', type: X, parent: '5', postable: true },
  { code: '5114', nameEn: 'Bank charges', nameAr: 'مصروفات بنكية', type: X, parent: '5', postable: true },
  { code: '5115', nameEn: 'Office supplies', nameAr: 'أدوات مكتبية ومطبوعات', type: X, parent: '5', postable: true },
  { code: '5116', nameEn: 'Other expenses', nameAr: 'مصروفات متنوعة', type: X, parent: '5', postable: true },
];
