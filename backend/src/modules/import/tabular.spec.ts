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

describe('files written by Excel and by this program', () => {
  it('reads a semicolon-separated CSV (Arabic Excel)', () => {
    const sheet = readCsv(Buffer.from('code;name;price\n1;Chair;10,5\n2;Table;20\n'));
    expect(sheet.headers).toEqual(['code', 'name', 'price']);
    expect(sheet.rows[0].values.code).toBe('1');
    expect(sheet.rows[1].values.name).toBe('Table');
  });

  it('keeps a comma inside a semicolon file and a semicolon inside quotes of a comma file', () => {
    const semi = readCsv(Buffer.from('code;name\n1;"Chair, steel"\n'));
    expect(semi.rows[0].values.name).toBe('Chair, steel');
    const comma = readCsv(Buffer.from('code,name\n1,"a;b"\n'));
    expect(comma.rows[0].values.name).toBe('a;b');
  });

  it('skips the title, company and detail lines of a file this program exported', () => {
    const csv = 'Items\nAcme Co\nCount,2\n\nCode,Name (English),Tax %\nA1,Chair,14\nA2,Table,0\n';
    const sheet = readCsv(Buffer.from(csv));
    expect(sheet.headers).toEqual(['Code', 'Name (English)', 'Tax %']);
    expect(sheet.rows).toHaveLength(2);
  });

  it('does not skip the header of an ordinary two-column file', () => {
    const sheet = readCsv(Buffer.from('code,name\nA1,Chair\n'));
    expect(sheet.headers).toEqual(['code', 'name']);
    expect(sheet.rows).toHaveLength(1);
  });
});
