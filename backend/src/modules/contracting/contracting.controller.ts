import { Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';

import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { ContractingInvoicesService, ContractingInvoiceInput } from './contracting-invoices.service';
import { ContractingService } from './contracting.service';

/**
 * The contracting add-on's own routes.
 *
 * Every one of them goes through the add-on's single switch first: with the
 * add-on off there is nothing here to call, and the refusal says how to turn
 * it on. The permission codes are the add-on's own, so a person can be given
 * the contract tab without being given the rest of the program.
 */
@Controller('contracting')
export class ContractingController {
  constructor(
    private readonly contracting: ContractingService,
    private readonly invoices: ContractingInvoicesService,
  ) {}

  // ── the switch ─────────────────────────────────────────────────────────

  @Get('addon')
  @RequirePermissions('contracting.read')
  async state(@CurrentUser() user: AuthUser) {
    return this.contracting.state(user.companyId);
  }

  @Post('addon/enable')
  @RequirePermissions('contracting.manage')
  async enable(@CurrentUser() user: AuthUser) {
    return this.contracting.enable(user.companyId, user.userId);
  }

  @Post('addon/disable')
  @RequirePermissions('contracting.manage')
  async disable(@CurrentUser() user: AuthUser) {
    return this.contracting.disable(user.companyId, user.userId);
  }

  // ── the contract tab ───────────────────────────────────────────────────

  @Get('overview')
  @RequirePermissions('contracting.read')
  async overview(@CurrentUser() user: AuthUser) {
    return this.contracting.overview(user.companyId);
  }

  @Get('contracts')
  @RequirePermissions('contracting.read')
  async openContracts(@CurrentUser() user: AuthUser) {
    return this.contracting.openContracts(user.companyId);
  }

  @Get('contracts/:id')
  @RequirePermissions('contracting.read')
  async contract(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.contracting.detail(user.companyId, id);
  }

  @Get('reports/margin')
  @RequirePermissions('contracting.read')
  async margin(@CurrentUser() user: AuthUser) {
    return this.contracting.marginReport(user.companyId);
  }

  // ── the voucher link ───────────────────────────────────────────────────

  @Post('links')
  @RequirePermissions('contracting.manage')
  async link(
    @CurrentUser() user: AuthUser,
    @Body() body: { stockDocumentId?: string; contractId?: string },
  ) {
    return this.contracting.link(
      user.companyId,
      user.userId,
      String(body?.stockDocumentId ?? '').trim(),
      String(body?.contractId ?? '').trim(),
    );
  }

  @Delete('links/:stockDocumentId')
  @RequirePermissions('contracting.manage')
  async unlink(@CurrentUser() user: AuthUser, @Param('stockDocumentId') stockDocumentId: string) {
    return this.contracting.unlink(user.companyId, user.userId, stockDocumentId);
  }

  @Get('links/:stockDocumentId')
  @RequirePermissions('contracting.read')
  async linkOf(@CurrentUser() user: AuthUser, @Param('stockDocumentId') stockDocumentId: string) {
    return this.contracting.linkOf(user.companyId, stockDocumentId);
  }

  // ── «فاتورة توريد وتركيب» ───────────────────────────────────────────────

  @Get('invoices')
  @RequirePermissions('contracting.read')
  async list(@CurrentUser() user: AuthUser, @Query('contractId') contractId?: string) {
    return this.invoices.list(user.companyId, contractId ? String(contractId) : undefined);
  }

  @Post('invoices')
  @RequirePermissions('contracting.manage')
  async create(@CurrentUser() user: AuthUser, @Body() body: ContractingInvoiceInput) {
    return this.invoices.create(user.companyId, user.branchId, user.userId, body ?? {});
  }

  @Get('invoices/:id')
  @RequirePermissions('contracting.read')
  async get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.invoices.get(user.companyId, id);
  }

  @Post('invoices/:id/post')
  @RequirePermissions('contracting.invoice.post')
  async post(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.invoices.post(user.companyId, user.userId, id);
  }

  @Post('invoices/:id/cancel')
  @RequirePermissions('contracting.manage')
  async cancel(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.invoices.cancel(user.companyId, user.userId, id);
  }
}
