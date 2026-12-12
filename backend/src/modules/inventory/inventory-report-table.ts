import { ReportTable, TableColumn, TableTotal } from '../export/report-table';

/// The Arabic heading for each column the inventory reports send.
///
/// The file is read by the shop, so its headings are the shop's words: a column
/// called quantityIn over Arabic figures is a file nobody can read. A key with
/// no entry keeps its own name rather than inventing one.
export const REPORT_HEADINGS_AR: Record<string, string> = {
  date: 'التاريخ',
  reference: 'المرجع',
  type: 'نوع المستند',
  direction: 'الاتجاه',
  warehouse: 'المخزن',
  warehouseCode: 'كود المخزن',
  warehouseName: 'المخزن',
  warehouseNameAr: 'المخزن',
  warehouseNameEn: 'المخزن',
  branchCode: 'كود الفرع',
  branchName: 'الفرع',
  branchNameAr: 'الفرع',
  branchNameEn: 'الفرع',
  batchNumber: 'رقم الدفعة',
  quantity: 'الكمية',
  quantityIn: 'الكمية الداخلة',
  quantityOut: 'الكمية الخارجة',
  balanceQuantity: 'الرصيد الجاري',
  balanceValue: 'قيمة الرصيد',
  unit: 'الوحدة',
  unitCost: 'تكلفة الوحدة',
  avgCost: 'متوسط التكلفة',
  averageCost: 'متوسط التكلفة',
  value: 'القيمة',
  totalValue: 'إجمالي القيمة',
  totalCost: 'التكلفة',
  costEstimated: 'تكلفة تقديرية',
  itemCode: 'كود الصنف',
  itemName: 'الصنف',
  itemNameAr: 'الصنف',
  itemNameEn: 'الصنف',
  itemCount: 'عدد الأصناف',
  expiryDate: 'تاريخ الانتهاء',
  productionDate: 'تاريخ الإنتاج',
  lastMovement: 'آخر حركة',
  status: 'الحالة',
  kind: 'المشكلة',
  onHand: 'الرصيد المتاح',
  minimum: 'الحد الأدنى',
  maximum: 'الحد الأقصى',
  reorder: 'كمية إعادة الطلب',
  shortage: 'النقص',
  remainingQuantity: 'الكمية المتبقية',
  countedQuantity: 'الكمية المحسوبة',
  documentNumber: 'رقم المستند',
  documentDate: 'تاريخ المستند',
  reason: 'السبب',
  fromWarehouse: 'من مخزن',
  toWarehouse: 'إلى مخزن',
  approvedBy: 'اعتمده',
  approvedAt: 'تاريخ الاعتماد',
  journalEntryId: 'القيد المحاسبي',
  lines: 'السطور',
  stockValue: 'قيمة المخزون',
  ledgerValue: 'قيمة الدفاتر',
  difference: 'الفرق',
  matched: 'مطابق',
  at: 'التاريخ والوقت',
  user: 'المستخدم',
  action: 'الإجراء',
  entity: 'السجل',
  entityId: 'رقم السجل',
  details: 'التفاصيل',
  barcode: 'الباركود',
  copies: 'عدد التكرارات',
  lots: 'التشغيلات',
  rows: 'عدد السجلات',
  rowCount: 'عدد السجلات',
  duplicateBarcodes: 'باركود مكرر',
  noSalePrice: 'بدون سعر بيع',
  noCategory: 'بدون تصنيف',
  noCost: 'بدون تكلفة معروفة',
};

/// The English heading for the same keys, so the file can be read in either
/// language rather than carrying English only where Arabic was missing.
const REPORT_HEADINGS_EN: Record<string, string> = {
  date: 'Date',
  reference: 'Reference',
  type: 'Document type',
  direction: 'Direction',
  warehouse: 'Warehouse',
  warehouseCode: 'Warehouse code',
  warehouseName: 'Warehouse',
  warehouseNameAr: 'Warehouse',
  warehouseNameEn: 'Warehouse',
  branchCode: 'Branch code',
  branchName: 'Branch',
  branchNameAr: 'Branch',
  branchNameEn: 'Branch',
  batchNumber: 'Batch number',
  quantity: 'Quantity',
  quantityIn: 'Quantity in',
  quantityOut: 'Quantity out',
  balanceQuantity: 'Running balance',
  balanceValue: 'Balance value',
  unit: 'Unit',
  unitCost: 'Unit cost',
  avgCost: 'Average cost',
  averageCost: 'Average cost',
  value: 'Value',
  totalValue: 'Total value',
  totalCost: 'Cost',
  costEstimated: 'Estimated cost',
  itemCode: 'Item code',
  itemName: 'Item',
  itemNameAr: 'Item',
  itemNameEn: 'Item',
  itemCount: 'Items',
  expiryDate: 'Expiry date',
  productionDate: 'Production date',
  lastMovement: 'Last movement',
  status: 'Status',
  kind: 'Problem',
  onHand: 'On hand',
  minimum: 'Minimum',
  maximum: 'Maximum',
  reorder: 'Reorder quantity',
  shortage: 'Shortage',
  remainingQuantity: 'Remaining quantity',
  countedQuantity: 'Counted quantity',
  documentNumber: 'Document number',
  documentDate: 'Document date',
  reason: 'Reason',
  fromWarehouse: 'From warehouse',
  toWarehouse: 'To warehouse',
  approvedBy: 'Approved by',
  approvedAt: 'Approved at',
  journalEntryId: 'Journal entry',
  lines: 'Lines',
  stockValue: 'Stock value',
  ledgerValue: 'Ledger value',
  difference: 'Difference',
  matched: 'Matched',
  at: 'When',
  user: 'User',
  action: 'Action',
  entity: 'Record',
  entityId: 'Record id',
  details: 'Details',
  barcode: 'Barcode',
  copies: 'Copies',
  lots: 'Lots',
  rows: 'Rows',
  rowCount: 'Rows',
  duplicateBarcodes: 'Duplicate barcodes',
  noSalePrice: 'No sale price',
  noCategory: 'No category',
  noCost: 'No known cost',
};

/// The columns whose heading is still the server's own key.
///
/// Nothing should be in here: a column the shop cannot read is the defect this
/// map exists to prevent. The test beside this file fails when a report grows a
/// key with no heading, so the list stays empty.
export function keysWithoutHeading(rows: Array<Record<string, unknown>>, lang: 'ar' | 'en' = 'ar'): string[] {
  const map = lang === 'ar' ? REPORT_HEADINGS_AR : REPORT_HEADINGS_EN;
  const keys: string[] = [];
  for (const row of rows) for (const key of Object.keys(row)) if (!keys.includes(key)) keys.push(key);
  return keys.filter((key) => !map[key]);
}

/// The columns of a report, in the order its rows carry them.
///
/// A key any row carries is a column: a first row missing a key used to drop
/// that column from the whole file, which is how a report loses its totals.
export function inventoryReportColumns(
  rows: Array<Record<string, unknown>>,
  lang: 'ar' | 'en' = 'ar',
): TableColumn[] {
  const keys: string[] = [];
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!keys.includes(key)) keys.push(key);
    }
  }
  // A name the report sends in both languages becomes one column, in the
  // reader's language: two columns called «الصنف» say the same thing twice,
  // and the second one is in a language the shop does not read.
  const hidden = new Set<string>();
  for (const key of keys) {
    if (!key.endsWith('En')) continue;
    const arabic = `${key.slice(0, -2)}Ar`;
    if (!keys.includes(arabic)) continue;
    hidden.add(lang === 'ar' ? key : arabic);
  }
  return keys.filter((key) => !hidden.has(key)).map((key) => {
    const values = rows.map((row) => row[key]).filter((value) => value !== null && value !== undefined);
    const numeric =
      values.length > 0 &&
      values.every((value) => typeof value === 'number' || /^-?\d+(\.\d+)?$/.test(String(value)));
    const isDate = key.toLowerCase() === 'date' || key.toLowerCase().endsWith('date');
    return {
      key,
      labelEn: REPORT_HEADINGS_EN[key] ?? key,
      labelAr: REPORT_HEADINGS_AR[key] ?? key,
      numeric: numeric && !isDate,
      date: isDate,
    } satisfies TableColumn;
  });
}

/// The report as a table the Excel, PDF and print writers can all read.
///
/// The figures above the screen - revenue, cost, margin, the lot count - become
/// the totals block of the file, so the file says what the screen says instead
/// of leaving a person to add the column up themselves.
export function inventoryReportTable(
  slug: string,
  titleEn: string,
  titleAr: string,
  report: Record<string, unknown>,
  lang: 'ar' | 'en' = 'ar',
  labels: { labelEn: string; labelAr: string } = { labelEn: 'Total', labelAr: 'الإجمالي' },
): ReportTable {
  const rows = Array.isArray(report.rows)
    ? (report.rows as Array<Record<string, unknown>>)
    : [];
  const columns = inventoryReportColumns(rows, lang);
  const totalsSource =
    report.totals && typeof report.totals === 'object'
      ? (report.totals as Record<string, unknown>)
      : {};
  const totals: TableTotal[] = [];
  for (const [key, value] of Object.entries(totalsSource)) {
    if (value === null || value === undefined) continue;
    // A total is named after the column it belongs to, so the file reads
    // "الإجمالي: 840.00" under الهامش rather than a nameless number.
    const column = columns.find((candidate) => candidate.key === key);
    totals.push({
      labelEn: column ? column.labelEn : labels.labelEn,
      labelAr: column ? column.labelAr : labels.labelAr,
      value: String(value),
      column: column?.key,
    });
  }
  const meta: ReportTable['meta'] = [];
  if (typeof report.total === 'number') {
    meta.push({ labelEn: 'Rows', labelAr: 'عدد السجلات', value: String(report.total) });
  }
  if (report.opening && typeof report.opening === 'object') {
    const opening = report.opening as Record<string, unknown>;
    const closing = (report.closing ?? {}) as Record<string, unknown>;
    meta.push({
      labelEn: 'Opening / closing',
      labelAr: 'افتتاحي / ختامي',
      value: `${opening.quantity ?? '0'} / ${closing.quantity ?? '0'} (${closing.value ?? '0'})`,
    });
  }
  const notes: ReportTable['notes'] = [];
  if (typeof report.truncatedNote === 'string' && report.truncatedNote.length > 0) {
    notes.push({ en: report.truncatedNote, ar: report.truncatedNote });
  }
  if (typeof report.note === 'string' && report.note.length > 0) {
    notes.push({ en: report.note, ar: report.note });
  }
  return {
    slug,
    titleEn,
    titleAr,
    meta,
    columns,
    rows,
    totals,
    notes,
  };
}
