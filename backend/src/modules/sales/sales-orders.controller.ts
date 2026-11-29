import { branchReadScope } from '../../common/auth/branch-read-scope';
import { Body, Controller, Get, Param, Post, Put, Query } from '@nestjs/common';

import {
  AuthUser,
  CurrentUser,
} from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { canReadCost, canReadPurchasePrice, canReadSalePrice } from '../../common/auth/cost-visibility';
import { redactPriceFields } from '../../common/auth/price-redaction';
import { SalesOrdersService } from './sales-orders.service';

/**
 * Sales orders: raising one needs `sales.orders.create`, approving it
 * needs `sales.orders.approve`, and turning it into an invoice is the
 * invoice service's business - which is why the conversion asks for
 * `sales.invoices.create` as well as read access to the order.
 */
@Controller('sales/orders')
export class SalesOrdersController {
  constructor(private readonly service: SalesOrdersService) {}

  private redact(user: AuthUser, response: unknown) {
    return redactPriceFields(response, { sale: canReadSalePrice(user), purchase: canReadPurchasePrice(user), cost: canReadCost(user) }, 'sale');
  }

  @Get()
  @RequirePermissions('sales.orders.read')
  findAll(
    @CurrentUser() user: AuthUser,
    @Query() query: { customerId?: string; status?: string; from?: string; to?: string },
  ) {
    return this.service.findAll(user.companyId, query, branchReadScope(user)).then((result) => this.redact(user, result));
  }

  @Get(':id')
  @RequirePermissions('sales.orders.read')
  findOne(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.findOne(user.companyId, id, branchReadScope(user)).then((result) => this.redact(user, result));
  }

  @Post()
  @RequirePermissions('sales.orders.create')
  create(@CurrentUser() user: AuthUser, @Body() dto: Record<string, unknown>) {
    return this.service.create(user.companyId, user.branchId, user.userId, dto).then((result) => this.redact(user, result));
  }

  @Put(':id')
  @RequirePermissions('sales.orders.read', 'sales.orders.manage')
  updateDraft(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: Record<string, unknown>) {
    return this.service.updateDraft(user.companyId, user.branchId, user.userId, id, dto ?? {}).then((result) => this.redact(user, result));
  }

  @Put(':id/amend')
  @RequirePermissions('sales.orders.read', 'sales.orders.manage')
  amend(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: Record<string, unknown>) {
    return this.service.amend(user.companyId, user.branchId, user.userId, id, dto ?? {}).then((result) => this.redact(user, result));
  }

  @Post(':id/approve')
  @RequirePermissions('sales.orders.approve')
  approve(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.approve(user.companyId, user.userId, id, branchReadScope(user)).then((result) => this.redact(user, result));
  }

  @Post(':id/cancel')
  @RequirePermissions('sales.orders.create')
  cancel(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: { reason?: string },
  ) {
    // A draft may be cancelled by whoever can create orders; an approved
    // order is a commitment, so cancelling it takes the approver's permission.
    const mayCancelApproved = user.isSuperAdmin || ['sales.orders.approve'].some((code) => (user.permissions ?? []).includes(code));
    return this.service.cancel(user.companyId, user.userId, id, dto?.reason, mayCancelApproved, branchReadScope(user)).then((result) => this.redact(user, result));
  }

  @Post(':id/invoice')
  @RequirePermissions('sales.orders.read', 'sales.invoices.create')
  convert(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: Record<string, unknown>,
  ) {
    return this.service.convertToInvoice(
      user.companyId,
      user.branchId,
      user.userId,
      id,
      dto ?? {},
      canReadCost(user),
      { mayReadStock: user.isSuperAdmin || (user.permissions ?? []).includes('inventory.stock.read') },
    ).then((result) => this.redact(user, result));
  }
}
