import { Body, Controller, Get, Headers, Param, Post, Query } from '@nestjs/common';
import { Type } from 'class-transformer';
import {
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsIn,
  IsNumber,
  IsOptional,
  MaxLength,
  IsString,
  ValidateNested,
} from 'class-validator';

import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { canReadCost } from '../../common/auth/cost-visibility';
import { CompanySettingsService } from '../../common/settings/company-settings.module';
import { assertWarehouseAccess, grantsOf } from '../../common/warehouse/warehouse-access';
import { warehouseScopeOf } from '../../common/warehouse/warehouse.service';
import { StockTakesService } from './stock-takes.service';

class StartStockTakeDto {
  @IsString() warehouseId!: string;
  @IsOptional() @IsIn(['FULL', 'PARTIAL']) scope?: 'FULL' | 'PARTIAL';
  @IsOptional() @IsArray() @IsString({ each: true }) itemIds?: string[];
  @IsOptional() @IsString() notes?: string;
}

class CountedLineDto {
  @IsString() lineId!: string;
  @IsNumber() countedQuantity!: number;
  /// The unit the counter counted in, when they counted cartons rather than
  /// pieces. Omitted means the figure already is in base units, so every
  /// existing client keeps behaving exactly as it did.
  @IsOptional() @IsString() @MaxLength(40) unitName?: string;
  @IsOptional() @IsString() notes?: string;
  /// Set when the counter confirms a recount: the line already holds another counter's different figure.
  @IsOptional() @IsBoolean() confirmOverwrite?: boolean;
}

class RecordStockTakeDto {
  @IsArray()
  @ArrayNotEmpty()
  @ValidateNested({ each: true })
  @Type(() => CountedLineDto)
  lines!: CountedLineDto[];
  @IsOptional() @IsBoolean() finish?: boolean;
}

/**
 * Counting, and the approval that makes a difference real.
 *
 * Reading a count, counting it and approving its difference are three
 * different permissions: the clerk who walks the shelves is not the person who
 * signs off the loss.
 */
@Controller('inventory/stock-takes')
export class StockTakesController {
  constructor(
    private readonly service: StockTakesService,
    private readonly settings: CompanySettingsService,
  ) {}

  @Get()
  @RequirePermissions('inventory.stocktake.read')
  list(
    @CurrentUser() user: AuthUser,
    @Query() query: { status?: string; warehouseId?: string; page?: string; pageSize?: string },
  ) {
    return this.service.list(
      user.companyId,
      {
        status: query.status,
        warehouseId: query.warehouseId,
        page: query.page ? Number(query.page) : undefined,
        pageSize: query.pageSize ? Number(query.pageSize) : undefined,
      },
      warehouseScopeOf(user),
      grantsOf(user)?.filter((grant) => grant.canView).map((grant) => grant.warehouseId),
    );
  }

  /// Reconcile a create whose response was lost. Only the caller's own keys.
  @Get('by-key/:key')
  @RequirePermissions('inventory.stocktake.create')
  async createOutcome(@CurrentUser() user: AuthUser, @Param('key') key: string) {
    const outcome = await this.service.createOutcome(user.companyId, user.userId, key, warehouseScopeOf(user));
    if (outcome.session?.warehouseId) assertWarehouseAccess(user, outcome.session.warehouseId, 'count');
    return outcome;
  }

  @Get(':id')
  @RequirePermissions('inventory.stocktake.read')
  async findOne(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    const take = await this.assertTakeAccess(user, id, 'view');
    return this.shape(user, take.warehouseId, take);
  }

  @Post()
  @RequirePermissions('inventory.stocktake.create')
  start(@CurrentUser() user: AuthUser, @Body() dto: StartStockTakeDto, @Headers('idempotency-key') key?: string) {
    assertWarehouseAccess(user, dto.warehouseId, 'count');
    return this.service.start(
      user.companyId,
      user.userId,
      { ...dto, branchId: user.branchId ?? null },
      warehouseScopeOf(user),
      key,
    ).then((result) => this.shape(user, dto.warehouseId, result));
  }

  /// A blind count: while the company runs its counts blind, the person
  /// counting does not see what the system says, nor the difference their
  /// figure makes. The reviewer sees both, and the variance report keeps both.
  /// The reviewer is the person the count is submitted to for approval, so the
  /// approve permission is what separates the two views.
  private async redactBlind(user: AuthUser, result: unknown): Promise<unknown> {
    if (user.isSuperAdmin || user.permissions.includes('inventory.stocktake.approve')) return result;
    if (!(await this.settings.get(user.companyId)).blindStockCount) return result;
    const hide = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(hide);
      if (value === null || typeof value !== 'object') return value;
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
          .filter(([key]) => !['systemQuantity', 'varianceQuantity', 'varianceValue', 'realVarianceValue'].includes(key))
          .map(([key, child]) => [key, hide(child)]),
      );
    };
    return hide(result);
  }

  /// Every session that leaves the server is shaped here: costs hidden from
  /// people who may not see them, and a blind count's figures hidden from the
  /// counter.
  private async shape(user: AuthUser, warehouseId: string | undefined, result: unknown): Promise<unknown> {
    return this.redactCosts(user, warehouseId, await this.redactBlind(user, result));
  }

  /// A count is opened for one shelf, so counting it - and approving what was
  /// counted there - needs the grant for that same shelf. Without this the
  /// access screen would decide what a person may *read* and nothing else.
  private redactCosts(user: AuthUser, warehouseId: string | undefined, result: unknown): unknown {
    const grants = grantsOf(user);
    const mayRead = canReadCost(user) && (
      grants === null ||
      grants.some((grant) => grant.warehouseId === warehouseId && grant.canSeeCost)
    );
    if (mayRead) return result;
    const hide = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(hide);
      if (value === null || typeof value !== 'object') return value;
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
          .filter(([key]) => !['unitCost', 'varianceValue', 'realVarianceValue'].includes(key))
          .map(([key, child]) => [key, hide(child)]),
      );
    };
    return hide(result);
  }

  private async assertTakeAccess(
    user: AuthUser,
    id: string,
    action: 'view' | 'count' | 'approve',
  ): Promise<{ warehouseId?: string } & Record<string, unknown>> {
    const take = await this.service.findOne(user.companyId, id, warehouseScopeOf(user));
    assertWarehouseAccess(user, (take as { warehouseId?: string } | null)?.warehouseId, action);
    return take as { warehouseId?: string } & Record<string, unknown>;
  }

  @Post(':id/count')
  @RequirePermissions('inventory.stocktake.count')
  async record(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: RecordStockTakeDto,
  ) {
    const take = await this.assertTakeAccess(user, id, 'count');
    const result = await this.service.record(user.companyId, user.userId, id, dto, warehouseScopeOf(user));
    return this.shape(user, take.warehouseId, result);
  }

  @Post(':id/locations')
  @RequirePermissions('inventory.stocktake.count')
  async addLocation(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: { itemId: string; batchId?: string | null; storageLocationId: string },
  ) {
    const take = await this.assertTakeAccess(user, id, 'count');
    const result = await this.service.addLocation(user.companyId, user.userId, id, dto, warehouseScopeOf(user));
    return this.shape(user, take.warehouseId, result);
  }

  @Post(':id/approve')
  @RequirePermissions('inventory.stocktake.approve')
  async approve(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    const take = await this.assertTakeAccess(user, id, 'approve');
    const result = await this.service.approve(user.companyId, user.userId, id, warehouseScopeOf(user));
    return this.shape(user, take.warehouseId, result);
  }

  @Post(':id/reject')
  @RequirePermissions('inventory.stocktake.approve')
  async reject(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: { reason?: string }) {
    // The reviewer's way to send a wrong count back for correction instead of
    // approving it: the same grant as approving the differences.
    const take = await this.assertTakeAccess(user, id, 'approve');
    const result = await this.service.reject(user.companyId, user.userId, id, dto?.reason, warehouseScopeOf(user));
    return this.shape(user, take.warehouseId, result);
  }

  @Post(':id/post')
  @RequirePermissions('inventory.stocktake.post')
  async post(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    // Counting and posting the correction is the counter's own job: the
    // separate approval step above is what needs canApprove. Posting therefore
    // asks for the count grant, matching how stock documents treat posting as
    // an operational action rather than an approval.
    const take = await this.assertTakeAccess(user, id, 'count');
    const result = await this.service.post(user.companyId, user.userId, id, warehouseScopeOf(user));
    return this.shape(user, take.warehouseId, result);
  }

  @Post(':id/cancel')
  @RequirePermissions('inventory.stocktake.create')
  async cancel(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: { reason?: string },
  ) {
    const take = await this.assertTakeAccess(user, id, 'count');
    const result = await this.service.cancel(
      user.companyId,
      user.userId,
      id,
      dto?.reason,
      warehouseScopeOf(user),
    );
    return this.shape(user, take.warehouseId, result);
  }
}
