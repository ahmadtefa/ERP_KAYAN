import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { IsNumber, IsOptional, IsString, MaxLength } from 'class-validator';

import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { assertWarehouseAccess } from '../../common/warehouse/warehouse-access';
import { CostAdjustmentsService } from './cost-adjustments.service';

class CostAdjustmentDto {
  @IsString() warehouseId!: string;
  @IsString() itemId!: string;
  @IsNumber() newUnitCost!: number;
  @IsString() @MaxLength(500) reason!: string;
  @IsOptional() @IsString() date?: string;
}

/**
 * «تسوية تكلفة»: the price of what is already on the shelf, changed on its
 * own.
 *
 * It is not a stock movement, so it does not sit with the vouchers: nothing
 * enters or leaves the warehouse, only the value of what is there. The screen
 * shows the shelf as it stands (quantity, value, average cost), takes the cost
 * it should carry and the reason, and the difference goes to the inventory
 * difference account. Seeing the cost of a warehouse and changing it are both
 * gated: the same permission opens the screen, and the warehouse must be one
 * the user may see the cost of.
 */
@Controller('inventory/cost-adjustments')
export class CostAdjustmentsController {
  constructor(private readonly service: CostAdjustmentsService) {}

  @Get('preview')
  @RequirePermissions('inventory.cost-adjust.manage')
  preview(
    @CurrentUser() user: AuthUser,
    @Query('warehouseId') warehouseId: string,
    @Query('itemId') itemId: string,
  ) {
    assertWarehouseAccess(user, warehouseId, 'cost');
    return this.service.preview(user.companyId, warehouseId, itemId);
  }

  @Get()
  @RequirePermissions('inventory.cost-adjust.manage')
  history(
    @CurrentUser() user: AuthUser,
    @Query('warehouseId') warehouseId: string,
    @Query('itemId') itemId: string,
  ) {
    assertWarehouseAccess(user, warehouseId, 'cost');
    return this.service.history(user.companyId, warehouseId, itemId);
  }

  @Post()
  @RequirePermissions('inventory.cost-adjust.manage')
  post(@CurrentUser() user: AuthUser, @Body() dto: CostAdjustmentDto) {
    assertWarehouseAccess(user, dto.warehouseId, 'cost');
    return this.service.post(user.companyId, user.userId, dto);
  }
}
