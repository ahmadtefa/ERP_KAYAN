import { Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';
import { branchReadScope } from '../../common/auth/branch-read-scope';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { canReadCost, canReadPurchasePrice, canReadSalePrice } from '../../common/auth/cost-visibility';
import { redactPriceFields } from '../../common/auth/price-redaction';
import { ReturnsService } from './returns.service';

/// Sales returns (credit notes) and purchase returns (debit notes).
///
/// They live under their own routes because a return is a document a person
/// looks for by name, not a filter they have to remember to set on an invoice
/// list.
@Controller('returns')
export class ReturnsController {
  constructor(private readonly service: ReturnsService) {}

  private redact(user: AuthUser, response: unknown, side: 'sale' | 'purchase') {
    return redactPriceFields(response, { sale: canReadSalePrice(user), purchase: canReadPurchasePrice(user), cost: canReadCost(user) }, side);
  }

  @Get('sales')
  @RequirePermissions('sales.invoices.read')
  listSales(@CurrentUser() user: AuthUser, @Query() query: Record<string, string>) {
    return this.service.findAll(
      user.companyId,
      'sales',
      {
        from: query.from,
        to: query.to,
        page: query.page ? Number(query.page) : undefined,
        pageSize: query.pageSize ? Number(query.pageSize) : undefined,
      },
      canReadCost(user),
      branchReadScope(user),
    ).then((result) => this.redact(user, result, 'sale'));
  }

  @Get('sales/:id')
  @RequirePermissions('sales.invoices.read')
  getSales(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.findOne(user.companyId, 'sales', id, canReadCost(user), branchReadScope(user)).then((result) => this.redact(user, result, 'sale'));
  }

  @Post('sales')
  @RequirePermissions('sales.invoices.create')
  createSales(@CurrentUser() user: AuthUser, @Body() body: Record<string, unknown>) {
    return this.service.createSalesReturn(user.companyId, user.branchId, user.userId, body as never, canReadCost(user)).then((result) => this.redact(user, result, 'sale'));
  }

  @Delete('sales/:id')
  @RequirePermissions('sales.invoices.create')
  cancelSalesDraft(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.cancelDraft(user.companyId, user.userId, 'sales', id, branchReadScope(user));
  }

  @Post('sales/:id/post')
  @RequirePermissions('sales.invoices.post')
  postSales(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.postSalesReturn(user.companyId, user.userId, id, canReadCost(user), branchReadScope(user)).then((result) => this.redact(user, result, 'sale'));
  }

  @Post('sales/:id/reverse')
  @RequirePermissions('sales.invoices.post')
  reverseSales(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.reverse(user.companyId, user.userId, 'sales', id, canReadCost(user), branchReadScope(user)).then((result) => this.redact(user, result, 'sale'));
  }

  @Get('purchases')
  @RequirePermissions('purchases.invoices.read')
  listPurchases(@CurrentUser() user: AuthUser, @Query() query: Record<string, string>) {
    return this.service.findAll(
      user.companyId,
      'purchases',
      {
        from: query.from,
        to: query.to,
        page: query.page ? Number(query.page) : undefined,
        pageSize: query.pageSize ? Number(query.pageSize) : undefined,
      },
      canReadCost(user),
      branchReadScope(user),
    ).then((result) => this.redact(user, result, 'purchase'));
  }

  @Get('purchases/:id')
  @RequirePermissions('purchases.invoices.read')
  getPurchase(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.findOne(user.companyId, 'purchases', id, canReadCost(user), branchReadScope(user)).then((result) => this.redact(user, result, 'purchase'));
  }

  @Post('purchases')
  @RequirePermissions('purchases.invoices.create')
  createPurchase(@CurrentUser() user: AuthUser, @Body() body: Record<string, unknown>) {
    return this.service.createPurchaseReturn(
      user.companyId,
      user.branchId,
      user.userId,
      body as never,
      canReadCost(user),
    ).then((result) => this.redact(user, result, 'purchase'));
  }

  @Delete('purchases/:id')
  @RequirePermissions('purchases.invoices.create')
  cancelPurchaseDraft(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.cancelDraft(user.companyId, user.userId, 'purchases', id, branchReadScope(user));
  }

  @Post('purchases/:id/post')
  @RequirePermissions('purchases.invoices.post')
  postPurchase(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.postPurchaseReturn(user.companyId, user.userId, id, canReadCost(user), branchReadScope(user)).then((result) => this.redact(user, result, 'purchase'));
  }

  @Post('purchases/:id/reverse')
  @RequirePermissions('purchases.invoices.post')
  reversePurchase(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.reverse(user.companyId, user.userId, 'purchases', id, canReadCost(user), branchReadScope(user)).then((result) => this.redact(user, result, 'purchase'));
  }
}
