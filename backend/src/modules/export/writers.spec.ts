import { Workbook } from 'exceljs';

import { ReportTable } from './report-table';
import { printMoney, toCsv, toPrintHtml, toXlsx } from './writers';

/// The writers are the last stop before a file leaves the building, so what
/// they produce is checked as a file: a real workbook with typed cells, not a
/// renamed text dump.
describe('export writers', () => {
  const table: ReportTable = {
    slug: 'trial-balance',
    titleEn: 'Trial balance',
    titleAr: 'ميزان المراجعة',
    meta: [
      { labelEn: 'From', labelAr: 'من تاريخ', value: '2026-01-01' },
      { labelEn: 'To', labelAr: 'إلى تاريخ', value: '2026-12-31' },
    ],
    columns: [
      { key: 'code', labelEn: 'Code', labelAr: 'الكود', width: 12 },
      { key: 'nameAr', labelEn: 'Account', labelAr: 'الحساب', width: 30 },
      { key: 'entryDate', labelEn: 'Date', labelAr: 'التاريخ', date: true, width: 14 },
      { key: 'amount', labelEn: 'Amount', labelAr: 'المبلغ', numeric: true, width: 16 },
    ],
    rows: [
      {
        code: '1101',
        nameAr: 'النقدية بالصندوق',
        entryDate: '2026-06-15',
        amount: '1234.5600',
      },
    ],
    totals: [{ labelEn: 'Total', labelAr: 'الإجمالي', value: '1234.5600' }],
    notes: [{ en: 'note', ar: 'ملاحظة' }],
  };

  describe('toXlsx', () => {
    it('produces a real workbook whose cells keep their types', async () => {
      const buffer = await toXlsx(table, 'ar', 'شركة المروه', {
        companyDetails: [
          { labelEn: 'Tax ID', labelAr: 'الرقم الضريبي', value: '123456789' },
          { labelEn: 'Phone', labelAr: 'الهاتف', value: '01000000000' },
        ],
      });
      // ZIP magic — .xlsx is a zip container.
      expect(buffer.subarray(0, 2).toString('latin1')).toBe('PK');

      const workbook = new Workbook();
      await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
      const sheet = workbook.worksheets[0];

      // Right-to-left, the way an Arabic sheet is read.
      expect(sheet.views[0].rightToLeft).toBe(true);

      // Find the data row: it holds the account code.
      let codeCell: ReturnType<typeof sheet.getCell> | null = null;
      let amountCell: ReturnType<typeof sheet.getCell> | null = null;
      let dateCell: ReturnType<typeof sheet.getCell> | null = null;
      sheet.eachRow((row) => {
        if (row.getCell(1).value === '1101') {
          codeCell = row.getCell(1);
          amountCell = row.getCell(4);
          dateCell = row.getCell(3);
        }
      });

      expect(codeCell).not.toBeNull();
      // The amount is a number in the sheet, so Excel can sum it.
      expect(typeof (amountCell as any).value).toBe('number');
      expect((amountCell as any).value).toBeCloseTo(1234.56);
      // The date is a real date, not text that looks like one.
      expect((dateCell as any).value).toBeInstanceOf(Date);
    });

    it('keeps the Arabic titles and company profile in the sheet', async () => {
      const buffer = await toXlsx(table, 'ar', 'شركة المروه', {
        companyDetails: [
          { labelEn: 'Tax ID', labelAr: 'الرقم الضريبي', value: '123456789' },
          { labelEn: 'Phone', labelAr: 'الهاتف', value: '01000000000' },
        ],
      });
      const workbook = new Workbook();
      await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
      const sheet = workbook.worksheets[0];
      const texts: string[] = [];
      sheet.eachRow((row) => {
        row.eachCell((cell) => {
          if (typeof cell.value === 'string') texts.push(cell.value);
        });
      });
      expect(texts).toContain('ميزان المراجعة');
      expect(texts).toContain('شركة المروه');
      expect(texts).toContain('123456789');
      expect(texts).toContain('01000000000');
    });
  });

  describe('toCsv', () => {
    it('writes a byte-order mark so Excel reads Arabic correctly', () => {
      const csv = toCsv(table, 'ar', 'شركة المروه', [
        { labelEn: 'Tax ID', labelAr: 'الرقم الضريبي', value: '123456789' },
      ]).toString('utf8');
      expect(csv.startsWith('\uFEFF')).toBe(true);
      expect(csv).toContain('النقدية بالصندوق');
      expect(csv).toContain('الرقم الضريبي');
      expect(csv).toContain('123456789');
    });
  });

  describe('toPrintHtml', () => {
    it('renders right-to-left Arabic with the company header', () => {
      const html = toPrintHtml(table, 'ar', 'شركة المروه', {
        logo: { data: Buffer.from('png-bytes'), mime: 'image/png' },
        companyDetails: [
          { labelEn: 'Tax ID', labelAr: 'الرقم الضريبي', value: '123456789' },
          { labelEn: 'Phone', labelAr: 'الهاتف', value: '01000000000' },
        ],
      });
      expect(html).toContain('dir="rtl"');
      expect(html).toContain('ميزان المراجعة');
      expect(html).toContain('شركة المروه');
      expect(html).toContain('الرقم الضريبي');
      expect(html).toContain('123456789');
      expect(html).toContain('01000000000');
      // The logo travels inside the page, so the file stands alone.
      expect(html).toContain('data:image/png;base64,');
      // The header row repeats on every printed page.
      expect(html).toContain('table-header-group');
    });

    it('renders left-to-right in English without Arabic labels', () => {
      const html = toPrintHtml(table, 'en', 'Kayan Company');
      expect(html).toContain('dir="ltr"');
      expect(html).toContain('Trial balance');
      expect(html).not.toContain('ميزان المراجعة');
    });
  });
});

describe('printed page figures and totals', () => {
  it('prints thousands separators and at least two decimals, never rounding', () => {
    const { printNumber } = require('./writers');
    expect(printNumber('11400.0000')).toBe('11,400.00');
    expect(printNumber('-149.5')).toBe('-149.50');
    expect(printNumber('0.1234')).toBe('0.1234');
    expect(printNumber('1234567')).toBe('1,234,567.00');
    expect(printNumber('INV-001')).toBe('INV-001');
    expect(printNumber('')).toBe('');
  });

  it('puts each total under its own column and fixes A4 paper, ltr numbers and the Cairo time', () => {
    const { toPrintHtml } = require('./writers');
    const html: string = toPrintHtml({
      slug: 't', titleEn: 'T', titleAr: 'ت', meta: [],
      columns: [
        { key: 'a', labelEn: 'A', labelAr: 'أ' },
        { key: 'debit', labelEn: 'Debit', labelAr: 'مدين', numeric: true },
        { key: 'credit', labelEn: 'Credit', labelAr: 'دائن', numeric: true },
        { key: 'bal', labelEn: 'Bal', labelAr: 'رصيد', numeric: true },
      ],
      rows: [{ a: 'x', debit: '1500.0000', credit: '0', bal: '-1500' }],
      totals: [{ labelEn: 'Total debit', labelAr: 'مدين', value: '1500', column: 'debit' }],
      notes: [],
    }, 'en', 'Co', { generatedAt: new Date('2026-06-01T21:30:00Z') });
    expect(html).toContain('@page { size: A4;');
    expect(html).toContain('<td class="num" dir="ltr">-1,500.00</td>');
    expect(html).toContain('<tr><th colspan="1">Total debit</th><td class="num" dir="ltr">1,500.00</td><td colspan="2"></td></tr>');
    expect(html).toContain('2026-06-02 00:30 (Cairo)');
  });
});

describe('CSV cells that would run as formulas', () => {
  it('prefixes a quote, and leaves plain negative numbers alone', () => {
    const { toCsv } = require('./writers');
    const csv = toCsv({
      slug: 't', titleEn: 'T', titleAr: 'ت', meta: [],
      columns: [{ key: 'a', labelEn: 'A', labelAr: 'أ' }, { key: 'n', labelEn: 'N', labelAr: 'ن', numeric: true }],
      rows: [{ a: '=HYPERLINK("x")', n: '-150.5' }, { a: '@cmd', n: '3' }],
      totals: [], notes: [],
    }, 'en', 'Co', []).toString('utf8');
    expect(csv).toContain(`"'=HYPERLINK(""x"")",-150.5`);
    expect(csv).toContain(`'@cmd,3`);
  });
});

describe('money on a printed statement', () => {
  it('rounds a figure the ledger stores in four decimals to two', () => {
    // 7,971,372.6670 is what the ledger holds; the statement reads 7,971,372.67.
    expect(printMoney('7971372.6670')).toBe('7,971,372.67');
    expect(printMoney('0.0050')).toBe('0.01');
    expect(printMoney('1234.9949')).toBe('1,234.99');
  });

  it('keeps the two decimals on a whole amount', () => {
    expect(printMoney('4500.0000')).toBe('4,500.00');
    expect(printMoney('0.0000')).toBe('0.00');
  });

  it('keeps the sign in front of the figure', () => {
    expect(printMoney('-205549.2950')).toBe('-205,549.30');
  });

  const sheet: ReportTable = {
    slug: 'trial-balance',
    titleEn: 'Trial balance',
    titleAr: 'ميزان المراجعة',
    meta: [{ labelEn: 'From', labelAr: 'من تاريخ', value: '2026-01-01' }],
    columns: [
      { key: 'account', labelEn: 'Account', labelAr: 'الحساب' },
      { key: 'debit', labelEn: 'Debit', labelAr: 'مدين', numeric: true },
    ],
    rows: [],
    totals: [],
    notes: [],
  };

  it('cuts a long sheet into pages, each with its own footer and number', () => {
    const many: ReportTable = {
      ...sheet,
      rows: Array.from({ length: 100 }, (_, index) => ({
        account: `حساب ${index + 1}`,
        debit: `${1000 + index}.0000`,
      })),
    };
    const html = toPrintHtml(many, 'ar', 'شركة المروه');
    // 35 + 35 + 30: the last page carries what is left, however little.
    const pages = html.split('class="page"').length - 1;
    expect(pages).toBe(3);
    expect(html).toContain('صفحة 1 من 3');
    expect(html).toContain('صفحة 2 من 3');
    expect(html).toContain('صفحة 3 من 3');
    expect(html).not.toContain('صفحة 4');
    // Every page repeats the heading row, so a loose sheet can be read alone.
    expect(html.split('<thead>').length - 1).toBe(3);
    // One line of A4 at 10px holds about this much; a longer footer is a
    // footer the printer cuts in half, and the half it keeps is not the page.
    for (const line of html.match(/class="page-foot">[^<]*/g) ?? []) {
      expect(line.length).toBeLessThan(110);
    }
  });

  it('a short sheet is one page, numbered 1 of 1', () => {
    const html = toPrintHtml(sheet, 'ar', 'شركة المروه');
    expect(html.split('class="page"').length - 1).toBe(1);
    expect(html).toContain('صفحة 1 من 1');
  });
});
