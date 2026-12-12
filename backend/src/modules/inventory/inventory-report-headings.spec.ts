import { Workbook } from 'exceljs';

import { inventoryReportColumns, keysWithoutHeading, REPORT_HEADINGS_AR } from './inventory-report-table';

/// Every column the inventory reports can put on a screen or in a file.
///
/// The list is the union of what the report builders in
/// `inventory-analysis.service.ts` put in a row, report by report. It is written
/// out here on purpose: a report that grows a column without a heading in the
/// shop's language is the defect this test exists to catch, and a list derived
/// from the same code would agree with the defect.
const KEYS_BY_REPORT: Record<string, string[]> = {
  'item-card': [
    'date', 'reference', 'type', 'direction', 'warehouse', 'batchNumber',
    'quantityIn', 'quantityOut', 'unitCost', 'costEstimated', 'value',
    'balanceQuantity', 'balanceValue',
  ],
  'item-movement': [
    'date', 'itemCode', 'itemNameEn', 'itemNameAr', 'warehouse', 'direction',
    'quantity', 'unitCost', 'costEstimated', 'value', 'reference', 'type',
  ],
  'balance-by-warehouse': [
    'warehouseCode', 'warehouseNameEn', 'warehouseNameAr', 'itemCode',
    'itemNameEn', 'itemNameAr', 'unit', 'quantity', 'averageCost', 'value',
  ],
  'balance-by-branch': [
    'branchCode', 'branchNameEn', 'itemCode', 'itemNameEn', 'itemNameAr',
    'quantity', 'value',
  ],
  'valuation-by-warehouse': [
    'warehouseCode', 'warehouseNameEn', 'warehouseNameAr', 'itemCount',
    'quantity', 'value',
  ],
  'below-minimum': [
    'warehouseCode', 'itemCode', 'itemNameEn', 'itemNameAr', 'unit', 'onHand',
    'minimum', 'reorder', 'maximum', 'shortage',
  ],
  'above-maximum': [
    'warehouseCode', 'itemCode', 'itemNameEn', 'itemNameAr', 'unit', 'onHand',
    'minimum', 'reorder', 'maximum', 'shortage',
  ],
  'slow-moving': [
    'warehouseCode', 'itemCode', 'itemNameEn', 'itemNameAr', 'quantity',
    'value', 'lastMovement',
  ],
  'dead-stock': [
    'warehouseCode', 'itemCode', 'itemNameEn', 'itemNameAr', 'quantity',
    'value', 'lastMovement',
  ],
  'zero-stock': ['itemCode', 'itemNameEn', 'itemNameAr', 'unit'],
  lots: [
    'batchNumber', 'itemCode', 'itemNameEn', 'itemNameAr', 'warehouseCode',
    'productionDate', 'expiryDate', 'remainingQuantity', 'unitCost', 'value',
    'status',
  ],
  expiring: [
    'batchNumber', 'itemCode', 'itemNameEn', 'itemNameAr', 'warehouseCode',
    'productionDate', 'expiryDate', 'remainingQuantity', 'unitCost', 'value',
    'status',
  ],
  expired: [
    'batchNumber', 'itemCode', 'itemNameEn', 'itemNameAr', 'warehouseCode',
    'productionDate', 'expiryDate', 'remainingQuantity', 'unitCost', 'value',
    'status',
  ],
  'value-at-risk': [
    'batchNumber', 'itemCode', 'itemNameEn', 'itemNameAr', 'warehouseCode',
    'productionDate', 'expiryDate', 'remainingQuantity', 'unitCost', 'value',
    'status',
  ],
  'write-offs': [
    'documentNumber', 'documentDate', 'status', 'reason', 'fromWarehouse',
    'toWarehouse', 'approvedBy', 'approvedAt', 'journalEntryId', 'lines', 'value',
  ],
  transfers: [
    'documentNumber', 'documentDate', 'status', 'reason', 'fromWarehouse',
    'toWarehouse', 'approvedBy', 'approvedAt', 'journalEntryId', 'lines', 'value',
  ],
  'count-variances': [
    'documentNumber', 'documentDate', 'status', 'reason', 'fromWarehouse',
    'toWarehouse', 'approvedBy', 'approvedAt', 'journalEntryId', 'lines', 'value',
  ],
  // The lines inside a stock document carry their own columns.
  'write-offs.lines': [
    'itemCode', 'itemNameEn', 'quantity', 'unitCost', 'totalCost',
    'batchNumber', 'countedQuantity',
  ],
  'cost-by-warehouse': [
    'warehouseCode', 'itemCode', 'itemNameEn', 'itemNameAr', 'unit', 'quantity',
    'averageCost', 'value',
  ],
  reconciliation: [
    'branchCode', 'branchNameEn', 'branchNameAr', 'stockValue', 'ledgerValue',
    'difference', 'matched',
  ],
  'audit-trail': ['at', 'user', 'action', 'entity', 'entityId', 'details'],
  'data-quality': ['kind', 'itemCode', 'itemName', 'unit', 'barcode', 'copies'],
};

/// Totals are columns too: a total with no name is a number floating under the
/// table.
const TOTAL_KEYS = [
  'value', 'lots', 'itemCount', 'quantity', 'stockValue', 'ledgerValue',
  'duplicateBarcodes', 'noSalePrice', 'noCategory', 'noCost',
];

const ARABIC = /[\u0600-\u06FF]/;

describe('the headings a warehouse report carries', () => {
  it('names every column the reports can produce in Arabic', () => {
    const missing: string[] = [];
    for (const [report, keys] of Object.entries(KEYS_BY_REPORT)) {
      for (const key of keys) {
        const heading = REPORT_HEADINGS_AR[key];
        if (!heading || !ARABIC.test(heading)) missing.push(`${report}.${key}`);
      }
    }
    for (const key of TOTAL_KEYS) {
      const heading = REPORT_HEADINGS_AR[key];
      if (!heading || !ARABIC.test(heading)) missing.push(`totals.${key}`);
    }
    expect(missing).toEqual([]);
  });

  it('reports a column it cannot name instead of printing the server key', () => {
    // Nothing is expected here in a real report; the guard is that a key with no
    // heading is visible as a failure rather than shipped as `warehouseNameEn`.
    expect(keysWithoutHeading([{ quantity: '1', value: '2' }])).toEqual([]);
    expect(keysWithoutHeading([{ quantity: '1', someNewColumn: '2' }])).toEqual(['someNewColumn']);
  });

  it('gives a name the report sends in both languages one column, in Arabic', () => {
    const rows = [
      { warehouseCode: 'MAIN', warehouseNameEn: 'Main store', warehouseNameAr: 'المخزن الرئيسي', quantity: '5.0000' },
    ];
    const columns = inventoryReportColumns(rows, 'ar');
    expect(columns.map((column) => column.key)).toEqual(['warehouseCode', 'warehouseNameAr', 'quantity']);
    expect(columns.map((column) => column.labelAr)).toEqual(['كود المخزن', 'المخزن', 'الكمية']);
    // The same table read in English keeps the English name, not both.
    expect(inventoryReportColumns(rows, 'en').map((column) => column.key)).toEqual([
      'warehouseCode', 'warehouseNameEn', 'quantity',
    ]);
  });

  it('carries no English heading into the Arabic file', async () => {
    const rows = [
      { warehouseCode: 'MAIN', warehouseNameEn: 'Main store', warehouseNameAr: 'المخزن الرئيسي', itemCode: 'I-1', itemNameEn: 'Item', itemNameAr: 'صنف', quantity: '125.5000', value: '600.0000' },
    ];
    // The workbook is built from the same table the screen draws.
    const { inventoryReportTable } = await import('./inventory-report-table');
    const table = inventoryReportTable(
      'balance-by-warehouse',
      'Balance by warehouse',
      'الرصيد حسب المخزن',
      { rows, totals: { value: '600.0000' } },
      'ar',
    );
    const labels = table.columns.map((column) => column.labelAr);
    expect(labels.every((label) => ARABIC.test(label))).toBe(true);
    // Two columns called «المخزن» would be the same fact twice.
    expect(labels.filter((label) => label === 'المخزن')).toHaveLength(1);
    expect(labels).not.toContain('Warehouse name en');

    const workbook = new Workbook();
    const sheet = workbook.addWorksheet('report');
    sheet.addRow(labels);
    expect(sheet.getRow(1).values).toEqual([undefined, ...labels]);
  });
});
