import { Body, Controller, ForbiddenException, Get, Param, Patch, Post, Query } from '@nestjs/common';
import {
  AuthUser,
  CurrentUser,
} from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { canReadCost, canReadPurchasePrice, canReadSalePrice } from '../../common/auth/cost-visibility';
import { redactPriceFields } from '../../common/auth/price-redaction';
import { CreateItemDto, ListItemsDto, UpdateItemDto } from './dto/item.dto';
import { ItemsService } from './items.service';
import { ItemRepriceService } from './item-reprice.service';
import { SalePriceSuggestionService } from './sale-price-suggestion.service';

@Controller('inventory/items')
export class ItemsController {
  constructor(
    private readonly service: ItemsService,
    private readonly priceSuggestion: SalePriceSuggestionService,
    private readonly reprice: ItemRepriceService,
  ) {}

  @Get()
  @RequirePermissions('inventory.items.read')
  findAll(@CurrentUser() user: AuthUser, @Query() query: ListItemsDto) {
    return this.service.findAll(user.companyId, query, this.mayReadCost(user)).then((result) => this.redactPrices(user, result));
  }

  /// Resolving a scanned code. Declared before `:id` so that the literal
  /// path is not swallowed by the parameterised one.
  @Get('by-barcode/:code')
  @RequirePermissions('inventory.items.read')
  findByBarcode(@CurrentUser() user: AuthUser, @Param('code') code: string) {
    return this.service.findByBarcode(user.companyId, code, this.mayReadCost(user)).then((result) => this.redactPrices(user, result));
  }

  /// The warehouse a new item's opening stock would be written to for this
  /// caller (same resolver as the save). Declared before `:id`.
  @Get('opening-target')
  @RequirePermissions('inventory.items.create')
  openingTarget(@CurrentUser() user: AuthUser) {
    return this.service.openingTarget(user.companyId, user.branchId ?? null, user);
  }

  @Get(':id')
  @RequirePermissions('inventory.items.read')
  findOne(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.findOne(user.companyId, id, this.mayReadCost(user)).then((result) => this.redactPrices(user, result));
  }

  /// What the shop's own margin would put on this item, beside the price it
  /// carries now. Read-only: reading it changes nothing.
  /// Moving every sale price by one percentage. The preview writes nothing; it
  /// answers with the numbers, the warnings and the fingerprint that applying
  /// has to carry back. Declared before `:id` so the literal path is not
  /// swallowed by the parameterised one.
  @Post('reprice/preview')
  @RequirePermissions('inventory.items.saleprice.manage')
  repricePreview(@CurrentUser() user: AuthUser, @Body() body: Record<string, unknown>) {
    return this.reprice.preview(user.companyId, {
      percent: body?.percent as string,
      direction: body?.direction as never,
      scope: (body?.scope ?? {}) as never,
    });
  }

  /// The same pass, written: one transaction, an audit entry per moved item,
  /// and a refusal if any price would land on zero or below.
  @Post('reprice/apply')
  @RequirePermissions('inventory.items.saleprice.manage')
  repriceApply(@CurrentUser() user: AuthUser, @Body() body: Record<string, unknown>) {
    return this.reprice.apply(user.companyId, user.userId, {
      percent: body?.percent as string,
      direction: body?.direction as never,
      scope: (body?.scope ?? {}) as never,
      fingerprint: body?.fingerprint as string,
    });
  }

  @Get(':id/price-suggestion')
  @RequirePermissions('inventory.items.read')
  priceSuggestionFor(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.priceSuggestion.suggestionFor(user.companyId, id);
  }

  /// Putting that price on the shelf. It needs the pricing permission, which
  /// is what the roles that may price an item hold, and every application is
  /// written to the audit log by the service that does it.
  @Post(':id/apply-suggested-price')
  @RequirePermissions('inventory.items.saleprice.manage')
  applySuggestedPrice(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.priceSuggestion.apply(user.companyId, user.userId, id);
  }

  /// A ready catalogue for one activity: the items a shop of that kind starts
  /// with. Loaded once - a code already in the company is left alone.
  @Post('catalogue')
  @RequirePermissions('inventory.items.create')
  loadCatalogue(@CurrentUser() user: AuthUser, @Body() body: { activity?: string }) {
    return this.service.loadCatalogue(user.companyId, user.userId, String(body?.activity ?? ''));
  }

  @Post()
  @RequirePermissions('inventory.items.create')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateItemDto) {
    this.assertPriceWritePermissions(user, dto);
    if (String(dto.barcode ?? '').trim() && !this.mayManageBarcodes(user)) {
      throw new ForbiddenException({ code: 'BARCODE_PERMISSION', message: 'ليس لديك صلاحية تعديل أكواد الباركود. / Missing permission: inventory.barcodes.manage' });
    }
    return this.service.create(
      user.companyId,
      user.userId,
      dto,
      user.branchId,
      canReadPurchasePrice(user),
      this.mayManageBarcodes(user),
      user,
    ).then((result) => this.redactPrices(user, result));
  }

  @Patch(':id')
  @RequirePermissions('inventory.items.update')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: UpdateItemDto,
  ) {
    this.assertPriceWritePermissions(user, dto);
    // A barcode identifies a thing; changing it needs the barcode
    // permission on top of the ordinary item-edit one, so a role that may
    // correct a name cannot silently repoint a code that labels are printed
    // from and scanners read.
    if (dto.barcode !== undefined && !this.mayManageBarcodes(user)) {
      throw new ForbiddenException({ code: 'BARCODE_PERMISSION', message: 'ليس لديك صلاحية تعديل أكواد الباركود. / Missing permission: inventory.barcodes.manage' });
    }
    return this.service.update(
      user.companyId,
      user.userId,
      id,
      dto,
      canReadPurchasePrice(user),
      this.mayManageBarcodes(user),
    ).then((result) => this.redactPrices(user, result));
  }

  /// Generates an internal EAN-13 code, or assigns the one supplied.
  @Post(':id/barcode')
  @RequirePermissions('inventory.barcodes.manage')
  assignBarcode(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: { barcode?: string | null },
  ) {
    return this.service.assignBarcode(
      user.companyId,
      user.userId,
      id,
      body?.barcode,
      canReadPurchasePrice(user),
    ).then((result) => this.redactPrices(user, result));
  }

  private assertPriceWritePermissions(
    user: AuthUser,
    body: {
      salePrice?: unknown;
      purchasePrice?: unknown;
      openingUnitCost?: unknown;
      units?: unknown;
    },
  ) {
    const rows = Array.isArray(body.units) ? body.units : [];
    const hasValue = (key: string) =>
      body[key as 'salePrice' | 'purchasePrice'] !== undefined ||
      rows.some((row) => row !== null && typeof row === 'object' &&
        (row as Record<string, unknown>)[key] !== undefined);
    if (hasValue('salePrice') &&
        !user.isSuperAdmin && !user.permissions.includes('inventory.items.saleprice.manage')) {
      throw new ForbiddenException({ code: 'SALE_PRICE_PERMISSION', message: 'ليس لديك صلاحية إدخال أو تعديل سعر البيع. / Missing permission: inventory.items.saleprice.manage' });
    }
    if (hasValue('purchasePrice') &&
        !user.isSuperAdmin && !user.permissions.includes('inventory.items.purchaseprice.manage')) {
      throw new ForbiddenException({ code: 'PURCHASE_PRICE_PERMISSION', message: 'ليس لديك صلاحية إدخال أو تعديل سعر الشراء. / Missing permission: inventory.items.purchaseprice.manage' });
    }
    if (body.openingUnitCost !== undefined &&
        !user.isSuperAdmin && !user.permissions.includes('inventory.cost.manage')) {
      throw new ForbiddenException({ code: 'ITEM_OPENING_COST_PERMISSION', message: 'ليس لديك صلاحية إدخال تكلفة الرصيد الافتتاحي. / Missing permission: inventory.cost.manage' });
    }
  }

  private redactPrices(user: AuthUser, response: unknown) {
    return redactPriceFields(response, { sale: canReadSalePrice(user), purchase: canReadPurchasePrice(user), cost: canReadCost(user) });
  }

  /// Whether this caller may see what the goods cost the company.
  private mayReadCost(user: AuthUser): boolean {
    return canReadPurchasePrice(user);
  }

  private mayManageBarcodes(user: AuthUser): boolean {
    return user.isSuperAdmin || user.permissions.includes('inventory.barcodes.manage');
  }

  @Post(':id/deactivate')
  @RequirePermissions('inventory.items.update')
  deactivate(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.deactivate(
      user.companyId,
      user.userId,
      id,
      canReadPurchasePrice(user),
    ).then((result) => this.redactPrices(user, result));
  }

  // Unit catalogue management (list/add/update/deactivate/reactivate, unit
  // barcodes) lives in InventoryReportsController under the same
  // /inventory/items/:id/units URLs, which is the surface the desktop client
  // already calls. Keeping one route owner prevents duplicate registration.
}
