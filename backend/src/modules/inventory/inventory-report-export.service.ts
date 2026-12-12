import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../common/prisma/prisma.service';
import { PdfService } from '../export/pdf.service';
import { toPrintHtml, toXlsx, type Lang } from '../export/writers';
import { inventoryReportTable } from './inventory-report-table';

/// The file a warehouse report becomes.
///
/// One report, three files: the workbook a person sums, the PDF a person
/// prints, and the page the print button opens. All three are built from the
/// same table, so the file cannot say a different number from the screen.
@Injectable()
export class InventoryReportExportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pdf: PdfService,
  ) {}

  /// Whether this installation can print a PDF at all. The screen asks, so a
  /// button that cannot work is never offered.
  get pdfAvailable(): boolean {
    return this.pdf.available;
  }

  async workbook(
    companyId: string,
    slug: string,
    titles: { titleEn: string; titleAr: string },
    report: Record<string, unknown>,
    lang: Lang,
  ): Promise<{ body: Buffer; contentType: string; extension: string }> {
    const header = await this.companyHeader(companyId, lang);
    const table = inventoryReportTable(slug, titles.titleEn, titles.titleAr, report, lang);
    return {
      body: await toXlsx(table, lang, header.name, {
        logo: header.logo,
        companyDetails: header.details,
      }),
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      extension: 'xlsx',
    };
  }

  async pdfFile(
    companyId: string,
    slug: string,
    titles: { titleEn: string; titleAr: string },
    report: Record<string, unknown>,
    lang: Lang,
  ): Promise<{ body: Buffer; contentType: string; extension: string }> {
    const html = await this.html(companyId, slug, titles, report, lang);
    return { body: await this.pdf.render(html), contentType: 'application/pdf', extension: 'pdf' };
  }

  /// The same page, for the print button: the browser prints it, and the
  /// result is the file the PDF route would have made.
  async html(
    companyId: string,
    slug: string,
    titles: { titleEn: string; titleAr: string },
    report: Record<string, unknown>,
    lang: Lang,
    autoPrint = false,
  ): Promise<string> {
    const header = await this.companyHeader(companyId, lang);
    const table = inventoryReportTable(slug, titles.titleEn, titles.titleAr, report, lang);
    return toPrintHtml(table, lang, header.name, {
      autoPrint,
      logo: header.logo,
      companyDetails: header.details,
    });
  }

  /// Who the report belongs to, on the file's own letterhead.
  private async companyHeader(companyId: string, lang: Lang): Promise<{
    name: string;
    logo: { data: Buffer; mime: string } | null;
    details: Array<{ labelEn: string; labelAr: string; value: string }>;
  }> {
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
      select: { code: true, nameEn: true, nameAr: true, taxId: true, phone: true, address: true, addressEn: true, addressAr: true },
    });
    const name =
      lang === 'ar'
        ? company?.nameAr || company?.nameEn || ''
        : company?.nameEn || company?.nameAr || '';
    const address =
      lang === 'ar'
        ? company?.addressAr || company?.address || company?.addressEn
        : company?.addressEn || company?.address || company?.addressAr;
    return {
      name,
      // The logo lives with the company's branding; the header leaves it out
      // rather than blocking a report on a missing image.
      logo: null,
      details: [
        { labelEn: 'Company code', labelAr: 'كود الشركة', value: company?.code ?? '' },
        { labelEn: 'Tax ID', labelAr: 'الرقم الضريبي', value: company?.taxId ?? '' },
        { labelEn: 'Phone', labelAr: 'الهاتف', value: company?.phone ?? '' },
        { labelEn: 'Address', labelAr: 'العنوان', value: address ?? '' },
      ].filter((detail) => detail.value.length > 0),
    };
  }
}
