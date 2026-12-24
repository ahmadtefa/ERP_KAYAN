import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  Param,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';

import { AllowQueryToken } from '../../common/decorators/allow-query-token.decorator';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { BranchReportScopeGuard } from '../../common/auth/branch-report-scope.guard';
import { warehouseScopeOf } from '../../common/warehouse/warehouse.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { CompanyService } from '../company/company.service';
import { ExportQueryDto } from './dto/export-query.dto';
import { ListTablesService } from './list-tables.service';
import { assertWarehouseUnrestricted } from './warehouse-export-guard';
import { grantsOf, warehouseIdsFor } from '../../common/warehouse/warehouse-access';
import {
  EXPORTABLE_REPORTS,
  ExportableReport,
  ReportTablesService,
} from './report-tables.service';
import { DocumentsService } from './documents.service';
import { PdfService } from './pdf.service';
import { applyPriceVisibility, resolvePriceVisibility } from './price-visibility';
import { canReadCost } from '../../common/auth/cost-visibility';
import { filterReportAggregates } from './aggregate-visibility';
import { REPORT_READ_PERMISSION } from '../reports/report-permissions';
import { Lang, toCsv, toPrintHtml, toXlsx } from './writers';

/// Downloadable files and a printable page for every report.
///
/// Kept apart from the reports controller on purpose: that one answers with
/// JSON to be read on screen, this one answers with a file to be kept or
/// printed. Same numbers, different wrapping.
///
/// The path is `exports/...` rather than `reports/.../export` because the
/// reports controller already owns `/reports/account-ledger/:accountId` and,
/// being registered first, it would swallow `/reports/account-ledger/export`
/// and answer with a validation error for the ledger.
@Controller('exports')
export class ExportController {
  constructor(
    private readonly tables: ReportTablesService,
    private readonly prisma: PrismaService,
    private readonly pdf: PdfService,
    private readonly lists: ListTablesService,
    private readonly company: CompanyService,
    private readonly documents: DocumentsService,
  ) {}

  /// The company's name and logo for the file header. The logo is optional and
  /// only fetched when the company has one.
  private async companyHeader(companyId: string, lang: Lang): Promise<{
    name: string;
    logo: { data: Buffer; mime: string } | null;
    details: Array<{ labelEn: string; labelAr: string; value: string }>;
  }> {
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
      select: {
        code: true,
        nameEn: true,
        nameAr: true,
        timezone: true,
        taxId: true,
        commercialRegistration: true,
        phone: true,
        email: true,
        address: true,
        addressEn: true,
        addressAr: true,
        currency: true,
      },
    });
    const name = lang === 'ar'
      ? company?.nameAr || company?.nameEn || 'المروه'
      : company?.nameEn || company?.nameAr || 'KAYAN';
    const address = lang === 'ar'
      ? company?.addressAr || company?.address || company?.addressEn
      : company?.addressEn || company?.address || company?.addressAr;
    const details = [
      { labelEn: 'Company code', labelAr: 'كود الشركة', value: company?.code ?? '' },
      { labelEn: 'Tax ID', labelAr: 'الرقم الضريبي', value: company?.taxId ?? '' },
      {
        labelEn: 'Commercial registration',
        labelAr: 'السجل التجاري',
        value: company?.commercialRegistration ?? '',
      },
      { labelEn: 'Phone', labelAr: 'الهاتف', value: company?.phone ?? '' },
      { labelEn: 'Email', labelAr: 'البريد الإلكتروني', value: company?.email ?? '' },
      { labelEn: 'Address', labelAr: 'العنوان', value: address ?? '' },
      { labelEn: 'Currency', labelAr: 'العملة', value: company?.currency ?? '' },
      { labelEn: 'Time zone', labelAr: 'المنطقة الزمنية', value: company?.timezone ?? '' },
    ].filter((item) => item.value.trim().length > 0);
    const logo = await this.company.getLogo(companyId);
    return { name, logo, details };
  }

  /// What this installation can produce, so the screen only offers buttons
  /// that work.
  ///
  /// xlsx and csv are written by the program itself and are always available.
  /// A PDF needs a browser on the machine to lay out Arabic; when there is
  /// none, the print button still works and saves the same file from the
  /// browser's own print dialogue.
  @Get('capabilities')
  async capabilities() {
    return {
      formats: this.pdf.available ? ['xlsx', 'csv', 'pdf'] : ['xlsx', 'csv'],
      pdfOnTheServer: this.pdf.available,
    };
  }

  @Get('documents/:kind/:id/download')
  @AllowQueryToken()
  async documentFile(
    @CurrentUser() user: AuthUser,
    @Param('kind') kind: string,
    @Param('id') id: string,
    @Query() query: ExportQueryDto,
    @Res() response: Response,
  ): Promise<void> {
    const spec = this.documents.spec(kind);
    this.allowedExport(user, spec.readPermission, spec.exportPermission);
    const lang: Lang = query.lang === 'ar' ? 'ar' : 'en';
    // Spreadsheet downloads must obey the same server-side redaction as the
    // PDF/print routes: a hand-crafted download link cannot restore costs.
    const table = applyPriceVisibility(
      await this.documents.build(spec.kind, user.companyId, id, lang, this.branchScope(user), user),
      this.visibility(user, query),
    );
    const header = await this.companyHeader(user.companyId, lang);
    const stamp = this.stamp();
    if (query.format === 'csv') {
      this.send(response, toCsv(table, lang, header.name, header.details), 'text/csv; charset=utf-8', `${kind}-${stamp}.csv`);
      return;
    }
    this.send(
      response,
      await toXlsx(table, lang, header.name, { logo: header.logo, companyDetails: header.details }),
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      `${kind}-${stamp}.xlsx`,
    );
  }

  @Get('documents/:kind/:id/pdf')
  @AllowQueryToken()
  async documentPdf(
    @CurrentUser() user: AuthUser,
    @Param('kind') kind: string,
    @Param('id') id: string,
    @Query() query: ExportQueryDto,
    @Res() response: Response,
  ): Promise<void> {
    const spec = this.documents.spec(kind);
    this.allowedExport(user, spec.readPermission, spec.exportPermission);
    const lang: Lang = query.lang === 'ar' ? 'ar' : 'en';
    const table = applyPriceVisibility(
      await this.documents.build(spec.kind, user.companyId, id, lang, this.branchScope(user), user),
      this.visibility(user, query),
    );
    const header = await this.companyHeader(user.companyId, lang);
    const html = toPrintHtml(table, lang, header.name, {
      autoPrint: false,
      logo: header.logo,
      companyDetails: header.details,
    });
    this.send(response, await this.pdf.render(html), 'application/pdf', `${kind}-${this.stamp()}.pdf`);
  }

  /// The sales invoice as the electronic-invoice file the Egyptian tax
  /// authority's format expects. Only the file: no registration, no keys and no
  /// connection are involved, which is why it works on a shop's own machine.
  @Get('documents/:kind/:id/eta-xml')
  @AllowQueryToken()
  async documentEtaXml(
    @CurrentUser() user: AuthUser,
    @Param('kind') kind: string,
    @Param('id') id: string,
    @Res() response: Response,
  ): Promise<void> {
    const spec = this.documents.spec(kind);
    this.allowedExport(user, spec.readPermission, spec.exportPermission);
    if (spec.kind !== 'sales-invoice') {
      throw new BadRequestException({
        code: 'ETA_DOCUMENT_UNSUPPORTED',
        message: 'An electronic invoice file can be built for a sales invoice only.',
      });
    }
    const document = await this.documents.etaInvoiceXml(user.companyId, id, this.branchScope(user));
    this.send(response, Buffer.from(document.xml, 'utf8'), 'application/xml; charset=utf-8', document.fileName);
  }

  @Get('documents/:kind/:id/print')
  @AllowQueryToken()
  async documentPrint(
    @CurrentUser() user: AuthUser,
    @Param('kind') kind: string,
    @Param('id') id: string,
    @Query() query: ExportQueryDto,
    @Res() response: Response,
  ): Promise<void> {
    const spec = this.documents.spec(kind);
    this.allowed(user, spec.readPermission);
    const lang: Lang = query.lang === 'ar' ? 'ar' : 'en';
    const table = applyPriceVisibility(
      await this.documents.build(spec.kind, user.companyId, id, lang, this.branchScope(user), user),
      this.visibility(user, query),
    );
    const header = await this.companyHeader(user.companyId, lang);
    const html = toPrintHtml(table, lang, header.name, {
      autoPrint: query.auto === '1' || query.auto === 'true',
      logo: header.logo,
      companyDetails: header.details,
    });
    response.type('text/html; charset=utf-8');
    response.setHeader('Cache-Control', 'no-store');
    response.send(html);
  }

/// ───────────────────────────────── the everyday lists, as files

  /// Which lists can be downloaded, so the client can build a menu without
  /// hardcoding names that might change.
  @Get('lists')
  catalogue() {
    return { items: this.lists.catalogue() };
  }

  /// A list as a file: .xlsx by default, .csv on request.
  @Get('lists/:list/download')
  @AllowQueryToken()
  @UseGuards(BranchReportScopeGuard)
  async listFile(
    @CurrentUser() user: AuthUser,
    @Param('list') list: string,
    @Query() query: ExportQueryDto & Record<string, string>,
    @Res() response: Response,
  ): Promise<void> {
    const spec = this.lists.known(list);
    this.allowedExport(user, spec.permission, ListTablesService.exportPermissionFor(spec.permission));

    const lang: Lang = query.lang === 'ar' ? 'ar' : 'en';
    // Same redaction as the list's PDF/print routes, so an xlsx/csv download
    // cannot carry a cost column the caller's role was never granted.
    const table = applyPriceVisibility(
      await this.buildList(user, list, query),
      this.listVisibility(user, list, query),
    );
    const header = await this.companyHeader(user.companyId, lang);
    const stamp = this.stamp();

    if (query.format === 'csv') {
      this.send(
        response,
        toCsv(table, lang, header.name, header.details),
        'text/csv; charset=utf-8',
        `${list}-${stamp}.csv`,
      );
      return;
    }
    if (query.format && query.format !== 'xlsx') {
      throw new BadRequestException({ code: 'EXPORT_FORMAT_UNKNOWN', message: `Unknown format "${query.format}". Use format=xlsx or format=csv.` });
    }

    this.send(
      response,
      await toXlsx(table, lang, header.name, { logo: header.logo, companyDetails: header.details }),
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      `${list}-${stamp}.xlsx`,
    );
  }

  /// A list as a PDF, downloaded straight away.
  @Get('lists/:list/pdf')
  @AllowQueryToken()
  @UseGuards(BranchReportScopeGuard)
  async listPdf(
    @CurrentUser() user: AuthUser,
    @Param('list') list: string,
    @Query() query: ExportQueryDto & Record<string, string>,
    @Res() response: Response,
  ): Promise<void> {
    const spec = this.lists.known(list);
    this.allowedExport(user, spec.permission, ListTablesService.exportPermissionFor(spec.permission));

    const lang: Lang = query.lang === 'ar' ? 'ar' : 'en';
    const table = applyPriceVisibility(await this.buildList(user, list, query), this.listVisibility(user, list, query));
    const header = await this.companyHeader(user.companyId, lang);

    const html = toPrintHtml(table, lang, header.name, {
      autoPrint: false,
      logo: header.logo,
      companyDetails: header.details,
    });
    this.send(response, await this.pdf.render(html), 'application/pdf', `${list}-${this.stamp()}.pdf`);
  }

  /// A list as a page to print.
  @Get('lists/:list/print')
  @AllowQueryToken()
  @UseGuards(BranchReportScopeGuard)
  async listPrint(
    @CurrentUser() user: AuthUser,
    @Param('list') list: string,
    @Query() query: ExportQueryDto & Record<string, string>,
    @Res() response: Response,
  ): Promise<void> {
    const spec = this.lists.known(list);
    this.allowedExport(user, spec.permission, ListTablesService.exportPermissionFor(spec.permission));

    const lang: Lang = query.lang === 'ar' ? 'ar' : 'en';
    const table = applyPriceVisibility(await this.buildList(user, list, query), this.listVisibility(user, list, query));
    const header = await this.companyHeader(user.companyId, lang);

    const html = toPrintHtml(table, lang, header.name, {
      autoPrint: query.auto === '1' || query.auto === 'true',
      logo: header.logo,
      companyDetails: header.details,
    });
    response.type('text/html; charset=utf-8');
    response.setHeader('Cache-Control', 'no-store');
    response.send(html);
  }

  /// One entry for every list route: warehouse-restricted accounts do not get branch totals.
  private buildList(user: AuthUser, list: string, query: ExportQueryDto & Record<string, string>) {
    // The item ledger can be narrowed to the person's own warehouses, so they get their file.
    // Branch-total lists stay refused for them (see warehouse-export-guard).
    const own = user.isSuperAdmin ? null : warehouseIdsFor(user);
    if (list === 'stock-ledger' && own !== null) {
      return this.lists.build(list, user.companyId, { ...query, warehouseIds: own });
    }
    if (!user.isSuperAdmin) assertWarehouseUnrestricted(user, list);
    return this.lists.build(list, user.companyId, { ...query, warehouseIds: undefined });
  }

  /// A user's selected/assigned branches constrain single-document exports too;
  /// passing only `branchId` missed users assigned to several branches.
  private branchScope(user: AuthUser): string[] | null {
    return user.isSuperAdmin ? null : warehouseScopeOf(user);
  }

  /// What this caller is allowed to see, whatever the URL asks for.
  ///
  /// The dialog on screen decides what a person wants; this decides what they
  /// may have. A missing `inventory.cost.read` forces costs off, so adding
  /// `showCost=true` to a link, or calling the endpoint by hand, cannot bring
  /// back a figure the role was never granted.
  private visibility(user: AuthUser, query: ExportQueryDto) {
    return resolvePriceVisibility(user, query);
  }

  /// A warehouse-restricted caller's own-warehouse ledger follows the cost
  /// flag on those grants, the same rule the on-screen report uses: the
  /// company-wide cost permission alone does not open the cost columns of a
  /// warehouse the grant keeps cost-blind.
  private listVisibility(user: AuthUser, list: string, query: ExportQueryDto) {
    const visibility = this.visibility(user, query);
    if (list !== 'stock-ledger' || user.isSuperAdmin || visibility.showCost === false) {
      return visibility;
    }
    const grants = grantsOf(user);
    if (grants !== null && !grants.every((grant) => !grant.canView || grant.canSeeCost)) {
      return { ...visibility, showCost: false };
    }
    return visibility;
  }

  /// The permission a list needs is the one its own screen already requires.
  /// The controller checks it here because the list is chosen from the path.
  private allowed(user: AuthUser, permission: string): void {
    if (user.isSuperAdmin) return;
    if (!user.permissions.includes(permission)) {
      throw new ForbiddenException({ code: 'PERMISSION_MISSING', message: `Missing permission: ${permission}` });
    }
  }

  /// Exporting a document needs the export permission. Reading it on screen does not allow taking
  /// a file away; roles that could read were given the export permission by migration 20261129171000.
  private allowedExport(user: AuthUser, _read: string, exportPermission: string): void {
    if (user.isSuperAdmin) return;
    if (user.permissions.includes(exportPermission)) return;
    throw new ForbiddenException({ code: 'PERMISSION_MISSING', message: `Missing permission: ${exportPermission}` });
  }

  private assertReportRead(user: AuthUser, report: ExportableReport): void {
    const permission = REPORT_READ_PERMISSION[report] ??
      (report === 'fixed-assets' || report === 'depreciation'
        ? 'accounting.fixedassets.read'
        : report === 'party-statement'
          ? 'reports.party-statement.read'
          : undefined);
    if (user.isSuperAdmin || (permission && user.permissions.includes(permission))) return;
    throw new ForbiddenException({ code: 'PERMISSION_MISSING', message: `Missing permission: ${permission ?? `reports.${report}.read`}` });
  }

  /// The spreadsheet: a real .xlsx that opens in Excel and in Google Sheets.
  @Get(':report/download')
  @AllowQueryToken()
  @UseGuards(BranchReportScopeGuard)
  async export(
    @CurrentUser() user: AuthUser,
    @Param('report') report: string,
    @Query() query: ExportQueryDto,
    @Res() response: Response,
  ) {
    const slug = this.known(report);
    this.assertReportRead(user, slug);
    this.allowedExport(user, 'reports.export', 'reports.export');
    const lang: Lang = query.lang === 'ar' ? 'ar' : 'en';
    const wanted = (query as { format?: string }).format ?? 'xlsx';

    // Reports as files get the same enforcement as reports as PDF/print:
    // resolvePriceVisibility forces showCost=false without inventory.cost.read.
    const table = applyPriceVisibility(
      filterReportAggregates(await this.tables.build(slug, user.companyId, query, lang, canReadCost(user)), user),
      this.visibility(user, query),
    );
    const header = await this.companyHeader(user.companyId, lang);

    if (wanted === 'csv') {
      const body = toCsv(table, lang, header.name, header.details);
      this.send(response, body, 'text/csv; charset=utf-8', `${slug}-${this.stamp()}.csv`);
      return;
    }

    if (wanted !== 'xlsx') {
      throw new BadRequestException({ code: 'EXPORT_FORMAT_UNKNOWN', message: `Unknown format "${wanted}". Use format=xlsx or format=csv.` });
    }

    const body = await toXlsx(table, lang, header.name, { logo: header.logo, companyDetails: header.details });
    this.send(
      response,
      body,
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      `${slug}-${this.stamp()}.xlsx`,
    );
  }

  /// The report as a PDF file, downloaded straight away.
  ///
  /// The same page the print button opens, handed to a browser on the server
  /// and saved as a PDF. One click, no dialogue.
  @Get(':report/pdf')
  @AllowQueryToken()
  @UseGuards(BranchReportScopeGuard)
  async pdfFile(
    @CurrentUser() user: AuthUser,
    @Param('report') report: string,
    @Query() query: ExportQueryDto,
    @Res() response: Response,
  ): Promise<void> {
    const slug = this.known(report);
    this.assertReportRead(user, slug);
    this.allowedExport(user, 'reports.export', 'reports.export');
    const lang: Lang = query.lang === 'ar' ? 'ar' : 'en';
    const table = applyPriceVisibility(
      filterReportAggregates(await this.tables.build(slug, user.companyId, query, lang, canReadCost(user)), user),
      this.visibility(user, query),
    );
    const header = await this.companyHeader(user.companyId, lang);

    const html = toPrintHtml(table, lang, header.name, {
      autoPrint: false,
      logo: header.logo,
      companyDetails: header.details,
    });
    const body = await this.pdf.render(html);

    this.send(response, body, 'application/pdf', `${slug}-${this.stamp()}.pdf`);
  }

  /// The printable page: opens in a tab, and the browser turns it into a PDF.
  ///
  /// `auto=1` makes the print dialogue open by itself, so the whole thing is
  /// one click from the button in the app.
  @Get(':report/print')
  @AllowQueryToken()
  @UseGuards(BranchReportScopeGuard)
  async print(
    @CurrentUser() user: AuthUser,
    @Param('report') report: string,
    @Query() query: ExportQueryDto,
    @Res() response: Response,
  ) {
    const slug = this.known(report);
    this.assertReportRead(user, slug);
    if (!user.isSuperAdmin && !user.permissions.includes('reports.print')) {
      throw new ForbiddenException({ code: 'PERMISSION_MISSING', message: 'Missing permission: reports.print' });
    }
    const lang: Lang = query.lang === 'ar' ? 'ar' : 'en';
    const table = applyPriceVisibility(
      filterReportAggregates(await this.tables.build(slug, user.companyId, query, lang, canReadCost(user)), user),
      this.visibility(user, query),
    );
    const header = await this.companyHeader(user.companyId, lang);

    const html = toPrintHtml(table, lang, header.name, {
      autoPrint: query.auto === '1' || query.auto === 'true',
      logo: header.logo,
      companyDetails: header.details,
    });

    response.type('text/html; charset=utf-8');
    // The page is built from the company's own data and never cached.
    response.setHeader('Cache-Control', 'no-store');
    response.send(html);
  }

  private known(report: string): ExportableReport {
    if (!EXPORTABLE_REPORTS.includes(report as ExportableReport)) {
      throw new BadRequestException({ code: 'EXPORT_REPORT_UNKNOWN', message: `Unknown report "${report}". Known reports: ${EXPORTABLE_REPORTS.join(', ')}.` });
    }
    return report as ExportableReport;
  }

  private send(
    response: Response,
    body: Buffer,
    contentType: string,
    filename: string,
  ) {
    response.setHeader('Content-Type', contentType);
    // Two names, because a browser and Excel do not agree: the plain one for
    // anything that only reads the first form, and the RFC 5987 one, which is
    // the only form that can carry an Arabic name. Anything past the last
    // slash is dropped — a name in a header is either a mistake or an
    // attempt, and neither belongs in a save dialogue.
    const bare = filename.split(/[\\/]/).pop() ?? 'download';
    response.setHeader(
      'Content-Disposition',
      /[\u0080-\uffff]/.test(bare)
        ? `attachment; filename="${bare.replace(/[^\x20-\x7e]/g, '_')}"; `
            + `filename*=UTF-8''${encodeURIComponent(bare)}`
        : `attachment; filename="${bare}"`,
    );
    response.setHeader('Cache-Control', 'no-store');
    response.end(body);
  }

  private stamp(): string {
    return new Date().toISOString().slice(0, 10);
  }
}
