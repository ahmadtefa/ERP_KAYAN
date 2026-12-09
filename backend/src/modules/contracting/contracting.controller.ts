import { Body, Controller, Delete, Get, Param, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';

import { AllowQueryToken } from '../../common/decorators/allow-query-token.decorator';

import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { ContractingInvoicesService, ContractingInvoiceInput, ContractingReturnInput } from './contracting-invoices.service';
import { contractingInvoiceHtml, PrintInvoice } from './contracting-invoice-print';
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

  /// The page that prints. A browser page, not a file: it prints itself from
  /// the ordinary print dialogue.
  @Get('invoices/:id/print')
  @AllowQueryToken()
  @RequirePermissions('contracting.read')
  async print(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Query() query: { lang?: string; auto?: string },
    @Res() response: Response,
  ): Promise<void> {
    const invoice = await this.invoices.get(user.companyId, id);
    const lang = query.lang === 'en' ? 'en' : 'ar';
    response.setHeader('Cache-Control', 'no-store');
    response.type('text/html; charset=utf-8');
    response.send(contractingInvoiceHtml(invoice as unknown as PrintInvoice, lang, query.auto === '1' || query.auto === 'true'));
  }

  @Post('invoices/:id/return')
  @RequirePermissions('contracting.invoice.post')
  async returnInvoice(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: ContractingReturnInput,
  ) {
    return this.invoices.returnInvoice(user.companyId, user.userId, id, body ?? {});
  }

  @Post('invoices/:id/cancel')
  @RequirePermissions('contracting.manage')
  async cancel(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.invoices.cancel(user.companyId, user.userId, id);
  }
}
