import { Workbook } from 'exceljs';
import { readCsv, readXlsx, toLatinDigits } from './tabular';

describe('reading files', () => {
  it('reads a Windows-1256 CSV as Arabic instead of garbage', () => {
    // "كود,الاسم\n١,عميل" in windows-1256
    const bytes = Buffer.from([0xdf, 0xe6, 0xcf, 0x2c, 0xc7, 0xe1, 0xc7, 0xd3, 0xe3, 0x0a, 0x31, 0x2c, 0xda, 0xe3, 0xed, 0xe1]);
    const sheet = readCsv(bytes);
    expect(sheet.headers).toEqual(['كود', 'الاسم']);
    expect(sheet.rows[0].values.الاسم).toBe('عميل');
  });
  it('still reads UTF-8', () => {
    const sheet = readCsv(Buffer.from('code,name\nA1,عميل\n', 'utf8'));
    expect(sheet.rows[0].values.name).toBe('عميل');
  });
  it('turns Arabic-Indic digits into Latin digits', () => {
    expect(toLatinDigits('١٢٣۴')).toBe('1234');
    const sheet = readCsv(Buffer.from('code,price\n١٠٠,١٢٫٥٠\n', 'utf8'));
    expect(sheet.rows[0].values.code).toBe('100');
    expect(sheet.rows[0].values.price).toBe('12.50');
  });
  it('keeps the row number Excel shows when blank rows sit between records', async () => {
    const wb = new Workbook();
    const ws = wb.addWorksheet('s');
    ws.getRow(1).values = ['code', 'name'];
    ws.getRow(2).values = ['A', 'one'];
    ws.getRow(5).values = ['B', 'two'];
    const buffer = Buffer.from(await wb.xlsx.writeBuffer());
    const sheet = await readXlsx(buffer);
    expect(sheet.rows.map((r) => r.rowNumber)).toEqual([2, 5]);
  });
  it('rounds a computed float to four decimals', async () => {
    const wb = new Workbook();
    const ws = wb.addWorksheet('s');
    ws.getRow(1).values = ['code', 'price'];
    ws.getRow(2).values = ['A', 0.1 + 0.2];
    const sheet = await readXlsx(Buffer.from(await wb.xlsx.writeBuffer()));
    expect(sheet.rows[0].values.price).toBe('0.3');
  });
});
