import { Workbook } from 'exceljs';

import { AuditService } from '../../common/audit/audit.service';
import type { AuthUser } from '../../common/decorators/current-user.decorator';
import { PdfService } from '../export/pdf.service';
import { InventoryAnalysisController } from './inventory-analysis.controller';
import { InventoryReportExportService } from './inventory-report-export.service';

const user: AuthUser = {
  companyId: '11111111-1111-4111-8111-111111111111',
  userId: '33333333-3333-4333-8333-333333333333',
  username: 'manager',
  branchId: null,
  isSuperAdmin: true,
  // Totals are a company-wide aggregate: the file carries them only for a
  // reader the screen would show them to.
  permissions: ['inventory.stock.read', 'inventory.export', 'company.totals.read'],
} as never;

/// The report as a file a person opens.
///
/// The screen and the file are two views of one answer, so the test reads the
/// file back the way a person would: the headings are the shop's words, the
/// figures are the figures, and the totals are in the sheet rather than left
/// for the reader to add up.
describe('an inventory report as a workbook and a page', () => {
  const rows = [
    { warehouseCode: 'MAIN', itemCode: '1001', quantity: '10.0000', value: '600.0000' },
    { warehouseCode: 'BACK', itemCode: '1002', quantity: '5.0000', value: '500.0000' },
  ];
  const report = {
    slug: 'valuation-by-warehouse',
    rows,
    totals: { value: '1100.0000', itemCount: 2 },
  };

  const service = {
    catalogue: () => ({
      reports: [
        {
          slug: 'valuation-by-warehouse',
          titleEn: 'Valuation by warehouse',
          titleAr: 'تقييم المخزون لكل مخزن',
        },
      ],
    }),
    run: async () => report,
    runAll: async () => report,
  };

  const prisma = {
    company: {
      findUnique: async () => ({
        code: 'CO',
        nameEn: 'Company',
        nameAr: 'شركة المروه',
        taxId: '310123456700003',
        phone: null,
        address: null,
        addressEn: null,
        addressAr: 'القاهرة',
      }),
    },
  };

  const controller = () =>
    new InventoryAnalysisController(
      service as never,
      new InventoryReportExportService(prisma as never, new PdfService() as never),
    );

  const capture = async (format: string) => {
    const sent: { body?: unknown; type?: string; headers: Record<string, string> } = { headers: {} };
    const response = {
      setHeader: (name: string, value: string) => {
        sent.headers[name.toLowerCase()] = value;
      },
      send: (body: unknown) => {
        sent.body = body;
      },
    };
    await controller().exportFile(user, 'valuation-by-warehouse', format, {}, response as never);
    return sent;
  };

  it('writes an Arabic workbook whose figures are the report figures', async () => {
    const sent = await capture('xlsx');
    expect(sent.headers['content-type']).toContain('spreadsheetml');
    expect(sent.headers['content-disposition']).toContain('.xlsx');

    const workbook = new Workbook();
    await workbook.xlsx.load(new Uint8Array(sent.body as Buffer).buffer as never);
    const sheet = workbook.worksheets[0];

    const text = sheet
      .getSheetValues()
      .flat()
      .filter((cell): cell is string => typeof cell === 'string');
    // The report's own Arabic title, and the shop's words over its columns.
    expect(text).toContain('تقييم المخزون لكل مخزن');
    expect(text).toContain('كود المخزن');
    expect(text).toContain('كود الصنف');
    expect(text).toContain('الكمية');
    expect(text).toContain('القيمة');

    // The figures are numbers a spreadsheet can sum, not text that looks like
    // a number.
    const numbers: number[] = [];
    sheet.eachRow((row) => {
      row.eachCell((cell) => {
        if (typeof cell.value === 'number') numbers.push(cell.value);
      });
    });
    expect(numbers).toEqual(expect.arrayContaining([10, 600, 5, 500]));

    // The total the screen shows is in the sheet.
    expect(numbers).toContain(1100);
  });

  it('leaves the totals out of the file for a reader the screen hides them from', async () => {
    const reader = { ...user, permissions: ['inventory.stock.read', 'inventory.export'] } as never;
    const sent: { body?: unknown } = {};
    const response = { setHeader: () => undefined, send: (body: unknown) => { sent.body = body; } };
    await controller().exportFile(reader, 'valuation-by-warehouse', 'xlsx', {}, response as never);
    const workbook = new Workbook();
    await workbook.xlsx.load(new Uint8Array(sent.body as Buffer).buffer as never);
    const numbers: number[] = [];
    workbook.worksheets[0].eachRow((row) => {
      row.eachCell((cell) => {
        if (typeof cell.value === 'number') numbers.push(cell.value);
      });
    });
    // The rows are there; the company-wide total is not, exactly as on screen.
    expect(numbers).toEqual(expect.arrayContaining([10, 600]));
    expect(numbers).not.toContain(1100);
  });

  it('writes the same figures into the page the PDF is printed from', async () => {
    const sent = await capture('html');
    const html = String(sent.body);
    expect(html).toContain('تقييم المخزون لكل مخزن');
    expect(html).toContain('كود المخزن');
    expect(html).toContain('600');
    expect(html).toContain('1100');
    // Right to left, the way the screen it was exported from reads.
    expect(html).toContain('rtl');
  });

  it('refuses a PDF on a machine with no browser, and says why', async () => {
    const pdf = new PdfService();
    if (pdf.available) {
      const sent = await capture('pdf');
      expect(sent.headers['content-type']).toBe('application/pdf');
      expect((sent.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
      return;
    }
    await expect(capture('pdf')).rejects.toMatchObject({
      response: { code: 'PDF_RENDER_E114' },
    });
  });

  it('refuses a format it does not write', async () => {
    await expect(capture('docx')).rejects.toMatchObject({
      response: { code: 'EXPORT_FORMAT_UNKNOWN' },
    });
  });
});
