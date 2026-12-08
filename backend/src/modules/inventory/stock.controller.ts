import { Controller, ForbiddenException, Get, Param, Query } from '@nestjs/common';
import {
  AuthUser,
  CurrentUser,
} from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { canReadCost } from '../../common/auth/cost-visibility';
import { grantsOf } from '../../common/warehouse/warehouse-access';
import { scopedBranchId, visibleWarehouseIds, warehouseScopeOf } from '../../common/warehouse/warehouse.service';
import { StockService } from './stock.service';

/// A comma-separated item list from the picker. Absent means "no item filter".
function parseItemIds(raw?: string): string[] | undefined {
  const ids = (raw ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter((id) => id.length > 0);
  return ids.length ? ids : undefined;
}

interface StockQuery {
  branchId?: string;
  itemId?: string;
  itemIds?: string;
  onlyInStock?: string;
}

@Controller('inventory/stock')
export class StockController {
  constructor(private readonly service: StockService) {}

  @Get()
  @RequirePermissions('inventory.stock.read')
  balances(@CurrentUser() user: AuthUser, @Query() query: StockQuery) {
    if (grantsOf(user) !== null) {
      throw new ForbiddenException({ code: 'STOCK_BALANCES_E153', message: 'Branch-wide stock totals are unavailable with restricted warehouse access. Use the warehouse balance view. / إجمالي الفرع غير متاح مع تقييد صلاحيات المستودعات.' });
    }
    const itemIds = parseItemIds(query.itemIds);
    return this.service.balances(
      user.companyId,
      {
        // A `branchId` typed by the client is checked against the caller's
        // assignment; without one, a single-branch account is pinned to it.
        branchId: scopedBranchId(user, query.branchId),
        itemId: query.itemId,
        itemIds,
        onlyInStock: query.onlyInStock === 'true',
      },
      canReadCost(user),
      visibleWarehouseIds(user),
    );
  }

  /// The same balances split by the warehouse the movements name. The
  /// picker shows both: the branch total and where it actually sits.
  @Get('by-warehouse')
  @RequirePermissions('inventory.stock.read')
  byWarehouse(@CurrentUser() user: AuthUser, @Query() query: StockQuery) {
    const itemIds = parseItemIds(query.itemIds);
    return this.service.byWarehouse(
      user.companyId,
      {
        branchId: scopedBranchId(user, query.branchId),
        itemIds,
      },
      visibleWarehouseIds(user),
    );
  }

  @Get(':itemId/ledger')
  @RequirePermissions('inventory.stock.read')
  ledger(
    @CurrentUser() user: AuthUser,
    @Param('itemId') itemId: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    const grants = grantsOf(user);
    const visible = grants?.filter((grant) => grant.canView) ?? [];
    const mayReadCosts =
      canReadCost(user) && (grants === null || visible.every((grant) => grant.canSeeCost));
    return this.service.itemLedger(
      user.companyId,
      itemId,
      mayReadCosts,
      visibleWarehouseIds(user),
      // An item exists once for the whole company, so the ledger is the one
      // place where "which branch" has to be decided by the caller's
      // assignment rather than by a filter the client chooses.
      warehouseScopeOf(user),
      { from, to },
    );
  }
}
