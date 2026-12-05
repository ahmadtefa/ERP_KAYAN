import { stockTakeVarianceTable } from './inventory-print';
import { toCsv, toPrintHtml, toXlsx } from '../export/writers';
import ExcelJS from 'exceljs';

/**
 * A partial count is allowed, so a posted count can name items nobody counted.
 * They post no difference, but the sheet the reviewer signs has to carry them
 * in their own block, with the same four columns the screen shows.
 */
const variance = {
  rows: [
    {
      documentNumber: 'ST-000001',
      documentDate: '2026-12-01',
      branchCode: '01',
      warehouseCode: 'WH1',
      itemCode: 'A-1',
      itemNameEn: 'Sugar',
      itemNameAr: 'سكر',
      unit: 'كرتونة',
      unitName: 'كرتونة',
      unitFactor: '12.000000',
      unitQuantity: '4.0000',
      systemQuantity: '69.0000',
      countedQuantity: '48.0000',
      varianceQuantity: '-21.0000',
      unitCost: '10.0000',
      varianceValue: '-210.0000',
      notes: null,
    },
  ],
  totals: {
    documents: 1,
    lines: 1,
    shortageQuantity: '21.0000',
    surplusQuantity: '0.0000',
    shortageValue: '-210.0000',
    surplusValue: '0.0000',
    netValue: '-210.0000',
  },
  uncounted: [
    {
      documentNumber: 'ST-000001',
      itemCode: 'B-9',
      itemNameEn: 'Tea',
      itemNameAr: 'شاي',
      unit: 'علبة',
      systemQuantity: '14.0000',
    },
  ],
};

describe('stock-take sheet: items not counted', () => {
  it('prints them under their own heading with code, name, unit and book quantity', () => {
    const table = stockTakeVarianceTable(variance as never);
    expect(table.sections).toHaveLength(1);
    const section = table.sections![0];
    expect(section.titleAr).toBe('أصناف لم تُعدّ');
    expect(section.columns.map((column) => column.key)).toEqual([
      'documentNumber',
      'itemCode',
      'itemName',
      'unit',
      'systemQuantity',
    ]);
    expect(section.rows[0]).toMatchObject({ itemCode: 'B-9', systemQuantity: '14.0000' });
    // They are not differences: the difference rows stay as they were.
    expect(table.rows).toHaveLength(1);
    expect(table.rows[0].itemCode).toBe('A-1');
  });

  it('carries the block into the printed page and the spreadsheet', async () => {
    const table = stockTakeVarianceTable(variance as never);
    const html = toPrintHtml(table, 'ar', 'شركة المروه');
    expect(html).toContain('أصناف لم تُعدّ');
    expect(html).toContain('الكمية النظامية');
    expect(html).toContain('B-9');

    const csv = toCsv(table, 'ar', 'شركة المروه').toString('utf8');
    expect(csv).toContain('أصناف لم تُعدّ');
    expect(csv).toContain('B-9');

    const buffer = await toXlsx(table, 'ar', 'شركة المروه');
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as never);
    const sheet = workbook.worksheets[0];
    const cells: string[] = [];
    sheet.eachRow((row) => {
      row.eachCell((cell) => cells.push(String(cell.value ?? '')));
    });
    expect(cells).toContain('أصناف لم تُعدّ');
    expect(cells).toContain('B-9');
    expect(cells).toContain('14');
  });

  it('adds no block at all when every line was counted', () => {
    const table = stockTakeVarianceTable({ ...variance, uncounted: [] } as never);
    expect(table.sections).toEqual([]);
  });
});
