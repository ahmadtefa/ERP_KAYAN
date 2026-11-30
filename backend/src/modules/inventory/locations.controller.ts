import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { IsBoolean, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { assertWarehouseAccess, grantsOf } from '../../common/warehouse/warehouse-access';
import { warehouseScopeOf } from '../../common/warehouse/warehouse.service';
import { LocationInput, StorageLocationsService } from './storage-locations.service';

class LocationDto implements LocationInput {
  @IsString() warehouseId!: string;
  @IsOptional() @IsString() parentId?: string | null;
  @IsOptional() @IsIn(['ZONE', 'AISLE', 'RACK', 'SHELF', 'BIN']) kind?: string;
  @IsOptional() @IsString() @MaxLength(40) code?: string;
  @IsString() nameEn!: string;
  @IsString() nameAr!: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

class MoveStockDto {
  @IsString() fromLocationId!: string;
  @IsString() toLocationId!: string;
  @IsString() itemId!: string;
  @IsOptional() @IsString() batchId?: string | null;
  @IsOptional() quantity!: number | string;
  @IsOptional() @IsString() reason?: string | null;
}

class AssignUnlocatedDto {
  @IsString() warehouseId!: string;
  @IsString() toLocationId!: string;
  @IsString() itemId!: string;
  @IsOptional() @IsString() batchId?: string | null;
  @IsOptional() quantity!: number | string;
  @IsOptional() @IsString() reason?: string | null;
}

class ReconcileUnlocatedDto {
  @IsString() warehouseId!: string;
  @IsString() fromLocationId!: string;
  @IsString() itemId!: string;
  @IsOptional() @IsString() batchId?: string | null;
  @IsOptional() quantity!: number | string;
  @IsString() reason!: string;
}

/**
 * Where inside the warehouse the goods are.
 *
 * Zones contain aisles, aisles contain racks, racks carry shelves, shelves
 * carry bins - or any shorter chain that matches how the building is actually
 * arranged. A move between two of them changes no total: it changes the
 * answer to "where is it?".
 */
@Controller('inventory/locations')
export class StorageLocationsController {
  constructor(private readonly service: StorageLocationsService) {}

  @Get()
  @RequirePermissions('inventory.warehouses.read')
  list(
    @CurrentUser() user: AuthUser,
    @Query() query: { warehouseId?: string; parentId?: string; rootsOnly?: string },
  ) {
    return this.service.list(
      user.companyId,
      {
        warehouseId: query.warehouseId,
        parentId: query.rootsOnly === 'true' ? null : query.parentId,
      },
      warehouseScopeOf(user),
      grantsOf(user)?.filter((grant) => grant.canView).map((grant) => grant.warehouseId),
    );
  }

  @Get('tree/:warehouseId')
  @RequirePermissions('inventory.warehouses.read')
  tree(@CurrentUser() user: AuthUser, @Param('warehouseId') warehouseId: string) {
    assertWarehouseAccess(user, warehouseId, 'view');
    return this.service.tree(
      user.companyId,
      warehouseId,
      warehouseScopeOf(user),
      grantsOf(user)?.filter((grant) => grant.canView).map((grant) => grant.warehouseId),
    );
  }

  @Post()
  @RequirePermissions('inventory.warehouses.manage')
  create(@CurrentUser() user: AuthUser, @Body() dto: LocationDto) {
    assertWarehouseAccess(user, dto.warehouseId, 'view');
    return this.service.create(
      user.companyId,
      user.userId,
      dto,
      warehouseScopeOf(user),
      grantsOf(user)?.filter((grant) => grant.canView).map((grant) => grant.warehouseId),
    );
  }

  @Get('item/:itemId')
  @RequirePermissions('inventory.warehouses.read')
  itemLocations(
    @CurrentUser() user: AuthUser,
    @Param('itemId') itemId: string,
    @Query() query: { warehouseId?: string },
  ) {
    return this.service.itemLocations(
      user.companyId,
      itemId,
      { warehouseId: query.warehouseId },
      warehouseScopeOf(user),
      grantsOf(user)?.filter((grant) => grant.canView).map((grant) => grant.warehouseId),
      (warehouseId: string) => {
        if (!user.isSuperAdmin && !user.permissions.includes('inventory.stock.adjust')) return false;
        const grants = grantsOf(user);
        if (!grants) return true;
        return grants.some((g) => g.warehouseId === warehouseId && g.canView && g.canTransfer);
      },
    );
  }

  @Get('lots-vs-balance')
  @RequirePermissions('inventory.warehouses.read')
  lotsVersusBalance(@CurrentUser() user: AuthUser, @Query() query: { warehouseId?: string }) {
    if (query.warehouseId) assertWarehouseAccess(user, query.warehouseId, 'view');
    return this.service.lotsVersusBalance(
      user.companyId,
      warehouseScopeOf(user),
      grantsOf(user)?.filter((grant) => grant.canView).map((grant) => grant.warehouseId),
      query.warehouseId,
    );
  }

  @Post('assign-unlocated')
  @RequirePermissions('inventory.stock.adjust')
  assignUnlocated(@CurrentUser() user: AuthUser, @Body() dto: AssignUnlocatedDto) {
    return this.service.assignUnlocated(
      user.companyId,
      user.userId,
      dto,
      warehouseScopeOf(user),
      grantsOf(user)?.filter((grant) => grant.canView).map((grant) => grant.warehouseId),
      grantsOf(user)?.filter((grant) => grant.canTransfer).map((grant) => grant.warehouseId),
    );
  }

  @Post('reconcile-unlocated')
  @RequirePermissions('inventory.stock.adjust')
  reconcileUnlocated(@CurrentUser() user: AuthUser, @Body() dto: ReconcileUnlocatedDto) {
    return this.service.reconcileUnlocated(
      user.companyId,
      user.userId,
      dto,
      warehouseScopeOf(user),
      grantsOf(user)?.filter((grant) => grant.canView).map((grant) => grant.warehouseId),
      grantsOf(user)?.filter((grant) => grant.canTransfer).map((grant) => grant.warehouseId),
    );
  }

  @Post('move-stock')
  @RequirePermissions('inventory.stock.adjust')
  moveStock(@CurrentUser() user: AuthUser, @Body() dto: MoveStockDto) {
    return this.service.move(
      user.companyId,
      user.userId,
      dto,
      warehouseScopeOf(user),
      grantsOf(user)?.filter((grant) => grant.canView).map((grant) => grant.warehouseId),
      grantsOf(user)?.filter((grant) => grant.canTransfer).map((grant) => grant.warehouseId),
    );
  }

  @Patch(':id')
  @RequirePermissions('inventory.warehouses.manage')
  update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: Partial<LocationDto>) {
    return this.service.update(
      user.companyId,
      user.userId,
      id,
      dto,
      warehouseScopeOf(user),
      grantsOf(user)?.filter((grant) => grant.canView).map((grant) => grant.warehouseId),
    );
  }

  @Delete(':id')
  @RequirePermissions('inventory.warehouses.manage')
  remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.remove(
      user.companyId,
      user.userId,
      id,
      warehouseScopeOf(user),
      grantsOf(user)?.filter((grant) => grant.canView).map((grant) => grant.warehouseId),
    );
  }
}
