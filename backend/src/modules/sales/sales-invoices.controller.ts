import { WarehouseService } from '../../common/warehouse/warehouse.service';
import { branchReadScope } from '../../common/auth/branch-read-scope';
import { Body, Controller, Delete, Get, Headers, NotFoundException, Optional, Param, Post, Put, Query, ForbiddenException } from '@nestjs/common';
import {
  AuthUser,
  CurrentUser,
} from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { canReadCost, canReadPurchasePrice, canReadSalePrice } from '../../common/auth/cost-visibility';
import { redactPriceFields } from '../../common/auth/price-redaction';
import {
  CreateSalesInvoiceDto,
  ListInvoicesDto,
} from './dto/sales-invoice.dto';
import { salesPostingError } from './sales-posting-error';
import { SalesInvoicesService } from './sales-invoices.service';
import { CustomerCreditService } from './customer-credit.service';
import { CreditApprovalDto } from './dto/credit-approval.dto';
import { mayDiscloseCreditFigures } from './customer-credit-visibility';

@Controller('sales/invoices')
export class SalesInvoicesController {
  constructor(
    private readonly service: SalesInvoicesService,
    @Optional() private readonly credit?: CustomerCreditService,
    @Optional() private readonly warehouses?: WarehouseService,
  ) {}

  private redact(user: AuthUser, response: unknown) {
    return redactPriceFields(response, { sale: canReadSalePrice(user), purchase: canReadPurchasePrice(user), cost: canReadCost(user) }, 'sale');
  }

  @Get()
  @RequirePermissions('sales.invoices.read')
  findAll(@CurrentUser() user: AuthUser, @Query() query: ListInvoicesDto) {
    return this.service.findAll(user.companyId, query, canReadCost(user), branchReadScope(user)).then((result) => this.redact(user, result));
  }

  @Get('tax-pricing')
  @RequirePermissions('sales.invoices.create')
  taxPricing(@CurrentUser() user: AuthUser) {
    return this.service.taxPricing(user.companyId);
  }

  @Get(':id')
  @RequirePermissions('sales.invoices.read')
  findOne(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.findOne(user.companyId, id, canReadCost(user), branchReadScope(user)).then((result) => this.redact(user, result));
  }

  @Post()
  @RequirePermissions('sales.invoices.create')
  async create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateSalesInvoiceDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    // The header key is folded into the body so the service sees one request
    // object; a retry after a dropped connection returns the same invoice.
    if (idempotencyKey?.trim() && dto.idempotencyKey === undefined) {
      dto.idempotencyKey = idempotencyKey.trim();
    }
    await this.warehouses?.assertAccessForNewDocument(user, user.companyId, user.branchId, dto.warehouseId, 'issue', Boolean(dto.lines?.some((l: { itemId?: string }) => l.itemId)));
    return this.service.create(user.companyId, user.branchId, user.userId, dto, undefined, canReadCost(user), { mayReadStock: user.isSuperAdmin || (user.permissions ?? []).includes('inventory.stock.read') }).then((result) => this.redact(user, result));
  }

  @Put(':id')
  @RequirePermissions('sales.invoices.create')
  async updateDraft(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: CreateSalesInvoiceDto,
  ) {
    // The draft already sits in a warehouse; editing it must be allowed there too,
    // even when the edit omits the warehouse.
    await this.warehouses?.assertDocumentAccess(user, 'sales', user.companyId, id, 'post');
    await this.warehouses?.assertAccessForNewDocument(user, user.companyId, user.branchId, dto.warehouseId, 'issue', Boolean(dto.lines?.some((l: { itemId?: string }) => l.itemId)));
    // A user who cannot see prices gets an editor with the prices hidden; saving it would overwrite them with zero.
    if (!canReadSalePrice(user)) {
      throw new ForbiddenException({ code: 'PRICE_PERMISSION_REQUIRED_TO_EDIT', message: 'You cannot see the prices on this invoice, so you cannot edit it. Ask the administrator for the permission "sales.price.read" (view sales prices).', params: { permission: 'sales.price.read' } });
    }
    return this.service.updateDraft(user.companyId, user.branchId, user.userId, id, dto, canReadCost(user), { mayReadStock: user.isSuperAdmin || (user.permissions ?? []).includes('inventory.stock.read') }).then((result) => this.redact(user, result));
  }

  @Put(':id/order-allocation')
  @RequirePermissions('sales.orders.read', 'sales.invoices.create')
  updateOrderAllocation(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: Record<string, unknown>) {
    return this.service.updateOrderAllocation(user.companyId, user.branchId, user.userId, id, dto ?? {}).then((result) => this.redact(user, result));
  }

  @Delete(':id')
  @RequirePermissions('sales.invoices.create')
  cancelDraft(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.cancelDraft(user.companyId, user.branchId, user.userId, id);
  }

  /// Posting issues the goods from real lots in FEFO order.
  ///
  /// `reason` is the justification recorded when - and only when - the caller
  /// may sign for expired stock. The permission is read from the authenticated
  /// user here and never from the body: sending `allowExpired: true` to this
  /// route does nothing on its own.
  @Post(':id/post')
  @RequirePermissions('sales.invoices.post')
  async post(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body?: { expiredIssueReason?: string } | undefined,
  ) {
    await this.warehouses?.assertDocumentAccess(user, 'sales', user.companyId, id, 'post');
    const mayIssueExpired =
      user.isSuperAdmin ||
      (user.permissions ?? []).includes('inventory.batches.expired.issue');
    return this.service.post(user.companyId, user.userId, id, canReadCost(user), {
      mayIssueExpired,
      reason: body?.expiredIssueReason ?? null,
    }, {
      // The credit figures are the customer card's company-wide figures.
      mayDiscloseBalance: mayDiscloseCreditFigures(user),
      mayReadStock: user.isSuperAdmin || (user.permissions ?? []).includes('inventory.stock.read'),
      mayReadInvoice: user.isSuperAdmin || (user.permissions ?? []).includes('sales.invoices.read'),
    }, branchReadScope(user)).then((result) => this.redact(user, result)).catch((error: unknown) => { throw salesPostingError(error, user.isSuperAdmin || (user.permissions ?? []).includes('accounting.accounts.read')); });
  }

  /// Signs for one over-limit draft invoice. The permission is separate from
  /// posting, so who may approve is an assignment, not a side effect.
  @Post(':id/credit-approval')
  @RequirePermissions('sales.credit.approve')
  approveCredit(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: CreditApprovalDto) {
    if (!this.credit) throw new NotFoundException({ code: 'CREDIT_APPROVAL_UNAVAILABLE', message: 'Credit approval is not available' });
    return this.credit.approve(user.companyId, user.userId, id, body.reason, branchReadScope(user));
  }

  /// Signs for one draft invoice of a customer who is past the payment period.
  /// Same permission and same rules as the credit-limit approval.
  @Post(':id/payment-term-approval')
  @RequirePermissions('sales.credit.approve')
  approvePeriod(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: CreditApprovalDto) {
    if (!this.credit) throw new NotFoundException({ code: 'CREDIT_APPROVAL_UNAVAILABLE', message: 'Approval is not available' });
    return this.credit.approvePeriod(user.companyId, user.userId, id, body.reason, branchReadScope(user));
  }

  @Post(':id/reverse')
  @RequirePermissions('sales.invoices.post')
  async reverse(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    await this.warehouses?.assertDocumentAccess(user, 'sales', user.companyId, id, 'reverse');
    return this.service.reverse(user.companyId, user.userId, id, canReadCost(user), branchReadScope(user)).then((result) => this.redact(user, result));
  }
}
