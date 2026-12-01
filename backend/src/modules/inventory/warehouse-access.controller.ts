import { Body, Controller, ForbiddenException, Get, Param, Put } from '@nestjs/common';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsOptional,
  IsString,
  ValidateNested,
} from 'class-validator';

import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { warehouseScopeOf } from '../../common/warehouse/warehouse.service';
import { WarehouseAccessService, WarehouseGrantInput } from './warehouse-access.service';

class WarehouseGrantDto implements WarehouseGrantInput {
  @IsString() warehouseId!: string;
  @IsOptional() @IsBoolean() canView?: boolean;
  @IsOptional() @IsBoolean() canReceive?: boolean;
  @IsOptional() @IsBoolean() canIssue?: boolean;
  @IsOptional() @IsBoolean() canTransfer?: boolean;
  @IsOptional() @IsBoolean() canCount?: boolean;
  @IsOptional() @IsBoolean() canApprove?: boolean;
  @IsOptional() @IsBoolean() canSeeCost?: boolean;
}

class SetAccessDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => WarehouseGrantDto)
  grants!: WarehouseGrantDto[];
}

/**
 * Per-user warehouse rights.
 *
 * Reading who may enter which shelf is its own permission; changing it is a
 * narrower one still, because this is the control that decides who can post
 * stock into which room.
 */
@Controller('inventory/warehouse-access')
export class WarehouseAccessController {
  constructor(private readonly service: WarehouseAccessService) {}

  /// The list of every person and what they may do on each shelf is the
  /// company's access map, not a read: it needs the permission that grants
  /// warehouse access. The read code reaches every role through the '.read'
  /// wildcard, so it must not be the only bar here.
  @Get('users')
  @RequirePermissions('inventory.warehouse.access.read')
  usersForAccess(@CurrentUser() user: AuthUser) {
    this.assertMaySeeEveryone(user);
    return this.service.usersForAccess(user.companyId, warehouseScopeOf(user));
  }

  /// A person may always read their own grants - that is how the screens tell
  /// them what they may do. Reading somebody else's needs the same permission
  /// as the list.
  @Get(':userId')
  @RequirePermissions('inventory.warehouse.access.read')
  forUser(@CurrentUser() user: AuthUser, @Param('userId') userId: string) {
    if (userId !== user.userId) this.assertMaySeeEveryone(user);
    return this.service.forUser(user.companyId, userId, warehouseScopeOf(user));
  }

  private assertMaySeeEveryone(user: AuthUser): void {
    if (user.isSuperAdmin || (user.permissions ?? []).includes('inventory.warehouse.access.manage')) return;
    throw new ForbiddenException({
      code: 'WAREHOUSE_ACCESS_LIST_FORBIDDEN',
      message: 'Listing every user\'s warehouse access needs the permission that grants warehouse access (inventory.warehouse.access.manage). / عرض صلاحيات المخازن لكل المستخدمين يتطلب صلاحية إدارة صلاحيات المخازن. اطلب من مدير النظام منحها لدورك.',
      params: { permission: 'inventory.warehouse.access.manage' },
    });
  }

  @Put(':userId')
  @RequirePermissions('inventory.warehouse.access.manage')
  setForUser(
    @CurrentUser() user: AuthUser,
    @Param('userId') userId: string,
    @Body() dto: SetAccessDto,
  ) {
    return this.service.setForUser(
      user.companyId,
      user.userId,
      userId,
      dto.grants ?? [],
      warehouseScopeOf(user),
    );
  }
}
