import { Module } from '@nestjs/common';

import { CashModule } from '../cash/cash.module';
import { CompanyModule } from '../company/company.module';
import { PartiesModule } from '../parties/parties.module';
import { FixedAssetsModule } from '../fixed-assets/fixed-assets.module';
import { ReportsModule } from '../reports/reports.module';
import { ExportController } from './export.controller';
import { BranchReportScopeGuard } from '../../common/auth/branch-report-scope.guard';
import { ListTablesService } from './list-tables.service';
import { DocumentsService } from './documents.service';
import { PdfService } from './pdf.service';
import { ReportTablesService } from './report-tables.service';

/// The same reports as the reports screen, wrapped as files.
@Module({
  imports: [ReportsModule, CompanyModule, PartiesModule, FixedAssetsModule, CashModule],
  controllers: [ExportController],
  providers: [ReportTablesService, PdfService, ListTablesService, DocumentsService, BranchReportScopeGuard],
  exports: [ReportTablesService, ListTablesService, PdfService, DocumentsService],
})
export class ExportModule {}
