import { Module } from '@nestjs/common';

import { AccountingModule } from '../accounting/accounting.module';
import { FixedAssetsModule } from '../fixed-assets/fixed-assets.module';
import { PrismaModule } from '../../common/prisma/prisma.module';
import { CompanyAggregateVisibilityInterceptor } from '../../common/auth/company-aggregate-visibility';
import { BranchReportScopeGuard } from '../../common/auth/branch-report-scope.guard';
import { AgingService } from './aging.service';
import { ItemProfitService } from './item-profit.service';
import { SalePriceSuggestionService } from '../inventory/sale-price-suggestion.service';
import { FinancialStatementsService } from './financial-statements.service';
import { OperationsReportsService } from './operations-reports.service';
import { DailySummaryService } from './daily-summary.service';
import { CustomerClassificationService } from './customer-classification.service';
import { CustomerProfitService } from './customer-profit.service';
import { VatReturnService } from './vat-return.service';
import { PartyReconciliationService } from './party-reconciliation.service';
import { ReconciliationCenterService } from './reconciliation-center.service';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';
import { StagnantInventoryService } from './stagnant-inventory.service';

@Module({
  imports: [PrismaModule, AccountingModule, FixedAssetsModule],
  controllers: [ReportsController],
  providers: [
    CompanyAggregateVisibilityInterceptor,
    BranchReportScopeGuard,
    ReportsService,
    FinancialStatementsService,
    AgingService,
    OperationsReportsService,
    DailySummaryService,
    CustomerClassificationService,
    CustomerProfitService,
    VatReturnService,
    PartyReconciliationService,
    ReconciliationCenterService,
    StagnantInventoryService,
    ItemProfitService,
    SalePriceSuggestionService,
  ],
  // The exporter renders the same numbers as files, so it reads the same
  // service rather than re-deriving them.
  exports: [
    ReportsService,
    FinancialStatementsService,
    AgingService,
    OperationsReportsService,
    DailySummaryService,
    CustomerClassificationService,
    VatReturnService,
    PartyReconciliationService,
    StagnantInventoryService,
    ItemProfitService,
  ],
})
export class ReportsModule {}
