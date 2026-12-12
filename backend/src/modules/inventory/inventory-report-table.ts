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
  batchNumber: 'رقم الدفعة',
  quantity: 'الكمية',
  quantityIn: 'الكمية الداخلة',
  quantityOut: 'الكمية الخارجة',
  balanceQuantity: 'الرصيد الجاري',
  balanceValue: 'قيمة الرصيد',
  unitCost: 'تكلفة الوحدة',
  avgCost: 'متوسط التكلفة',
  value: 'القيمة',
  totalValue: 'إجمالي القيمة',
  costEstimated: 'تكلفة تقديرية',
  itemCode: 'كود الصنف',
  itemName: 'الصنف',
  itemNameAr: 'اسم الصنف',
  itemNameEn: 'اسم الصنف',
  itemCount: 'عدد الأصناف',
  expiryDate: 'تاريخ الانتهاء',
  status: 'الحالة',
  kind: 'المشكلة',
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
  batchNumber: 'Batch number',
  quantity: 'Quantity',
  quantityIn: 'Quantity in',
  quantityOut: 'Quantity out',
  balanceQuantity: 'Running balance',
  balanceValue: 'Balance value',
  unitCost: 'Unit cost',
  avgCost: 'Average cost',
  value: 'Value',
  totalValue: 'Total value',
  costEstimated: 'Estimated cost',
  itemCode: 'Item code',
  itemName: 'Item',
  itemNameAr: 'Item name',
  itemNameEn: 'Item name',
  itemCount: 'Items',
  expiryDate: 'Expiry date',
  status: 'Status',
  kind: 'Problem',
};

/// The columns of a report, in the order its rows carry them.
///
/// A key any row carries is a column: a first row missing a key used to drop
/// that column from the whole file, which is how a report loses its totals.
export function inventoryReportColumns(rows: Array<Record<string, unknown>>): TableColumn[] {
  const keys: string[] = [];
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!keys.includes(key)) keys.push(key);
    }
  }
  return keys.map((key) => {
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
  labels: { labelEn: string; labelAr: string } = { labelEn: 'Total', labelAr: 'الإجمالي' },
): ReportTable {
  const rows = Array.isArray(report.rows)
    ? (report.rows as Array<Record<string, unknown>>)
    : [];
  const columns = inventoryReportColumns(rows);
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
