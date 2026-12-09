import { EditionGuard } from './common/settings/edition-mode';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { IdempotencyInterceptor } from './common/idempotency/idempotency.interceptor';
import { IdempotencyStore } from './common/idempotency/idempotency.store';
import { PrismaModule } from './common/prisma/prisma.module';
import { validateEnvironment } from './common/config/validate-environment';
import { ApprovalsModule } from './common/approvals/approvals.module';
import { CompanySettingsModule } from './common/settings/company-settings.module';
import { AuditModule } from './common/audit/audit.module';
import { LicensingModule } from './modules/licensing/licensing.module';
import { LicenseGuard } from './modules/licensing/license.guard';
import { MaintenanceModule } from './common/maintenance/maintenance.module';
import { MaintenanceAdmissionGuard } from './common/maintenance/maintenance';
import { WarehouseModule } from './common/warehouse/warehouse.module';
import { PrintSettingsModule } from './common/print/print-settings.module';
import { JwtAuthGuard } from './common/guards/jwt-auth.guard';
import { PermissionsGuard } from './common/guards/permissions.guard';
import { BranchWriteGuard } from './common/guards/branch-write.guard';
import { RateLimitGuard, VerifiedUserRateLimitGuard } from './common/guards/rate-limit.guard';
import { AccountingModule } from './modules/accounting/accounting.module';
import { AdminModule } from './modules/admin/admin.module';
import { AuthModule } from './modules/auth/auth.module';
import { BackupModule } from './modules/backup/backup.module';
import { CashModule } from './modules/cash/cash.module';
import { ChequesModule } from './modules/cheques/cheques.module';
import { HrModule } from './modules/hr/hr.module';
import { CurrencyModule } from './modules/currency/currency.module';
import { WithholdingModule } from './modules/withholding/withholding.module';
import { InstallmentsModule } from './modules/installments/installments.module';
import { CommissionsModule } from './modules/commissions/commissions.module';
import { ContractsModule } from './modules/contracts/contracts.module';
import { ContractingModule } from './modules/contracting/contracting.module';
import { SerialsModule } from './modules/serials/serials.module';
import { FixedAssetsModule } from './modules/fixed-assets/fixed-assets.module';
import { CompanyModule } from './modules/company/company.module';
import { DashboardModule } from './modules/dashboard/dashboard.module';
import { ExportModule } from './modules/export/export.module';
import { ImportModule } from './modules/import/import.module';
import { HealthModule } from './modules/health/health.module';
import { InventoryModule } from './modules/inventory/inventory.module';
import { MasterDataBackupModule } from './modules/master-data-backup/master-data-backup.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { WhatsappModule } from './modules/whatsapp/whatsapp.module';
import { PartiesModule } from './modules/parties/parties.module';
import { posModules } from './modules/pos/pos.feature';
import { PluginsModule } from './plugins/plugin.module';
import { PurchasesModule } from './modules/purchases/purchases.module';
import { ReportsModule } from './modules/reports/reports.module';
import { ReturnsModule } from './modules/returns/returns.module';
import { SalesModule } from './modules/sales/sales.module';
import { SearchModule } from './modules/search/search.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnvironment }),
    // Global so the authentication guard can inject JwtService anywhere.
    JwtModule.register({ global: true }),
    PrismaModule,
    LicensingModule,
    // Global: every posting path reads the company's policies from here.
    CompanySettingsModule,
    // Global: the configured approval chains for the operations that have them.
    ApprovalsModule,
    // Global: every module that moves goods asks which warehouse it moved in.
    WarehouseModule,
    PrintSettingsModule,
    AuditModule,
    MaintenanceModule,
    AuthModule,
    CompanyModule,
    AccountingModule,
    CashModule,
    ChequesModule,
    WithholdingModule,
    CurrencyModule,
    HrModule,
    SerialsModule,
    CommissionsModule,
    ContractsModule,
    ContractingModule,
    InstallmentsModule,
    FixedAssetsModule,
    AdminModule,
    PartiesModule,
    InventoryModule,
    MasterDataBackupModule,
    // Reads the reorder limits and lot expiry and turns them into rows the
    // top bar can count; registered here or the scheduler never runs.
    NotificationsModule,
    WhatsappModule,
    SalesModule,
    // Point of sale: an add-on, loaded only when POS_ENABLED=true so a
    // KAYAN-only install has no till routes or jobs at all.
    ...posModules(),
    PurchasesModule,
    ReportsModule,
    ReturnsModule,
    DashboardModule,
    SearchModule,
    ExportModule,
    ImportModule,
    BackupModule,
    HealthModule,
    // The add-on frame. Loads no add-on by itself: an installation with none
    // behaves exactly as it did before, and installing one needs no rebuild.
    PluginsModule,
  ],
  providers: [
    IdempotencyStore,
    { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
    { provide: APP_GUARD, useClass: MaintenanceAdmissionGuard },
    // Order matters. The rate limit runs before authentication, so a flood of
    // password guesses is turned away before any hashing work happens.
    RateLimitGuard,
    VerifiedUserRateLimitGuard,
    { provide: APP_GUARD, useExisting: RateLimitGuard },
    // Authentication is required everywhere unless a route is marked @Public().
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    // Right after authentication: a validated user is refunded from the address
    // budget and counted against their own company/user budget.
    { provide: APP_GUARD, useExisting: VerifiedUserRateLimitGuard },
    // Authorization is registered here rather than in one feature module: it
    // is a rule about every route, so it must not depend on which modules
    // happen to be imported. (It used to ride in with AccountingModule.)
    { provide: APP_GUARD, useClass: PermissionsGuard },
    // A branch employee may change only their own branch's documents.
    { provide: APP_GUARD, useClass: BranchWriteGuard },
    // Last: an expired or suspended licence stops business routes, while the
    // licence screen, sign-in and the backup routes stay open (see the guard).
    { provide: APP_GUARD, useClass: LicenseGuard },
    // Warehouse-only companies: every route outside the warehouse is refused.
    { provide: APP_GUARD, useClass: EditionGuard },
  ],
})
export class AppModule {}
