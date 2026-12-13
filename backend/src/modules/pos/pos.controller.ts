import { Body, Controller, Get, Param, Patch, Post, Query, Req } from '@nestjs/common';

import { CurrentUser, type AuthUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { ChangePosDeviceWarehouseDto, PairPosDeviceDto, PosCashierBadgeDto, PosCashierSignInDto, RegisterPosDeviceDto, SyncPosReturnsDto, SyncPosSalesDto } from './dto/pos.dto';
import { PosService, type PosCountInput, type PosTransferInput } from './pos.service';

/// Point of sale.
///
/// Two audiences, two grants. A person configures machines (`pos.devices.manage`)
/// and never sells through this module. A machine holds `pos.device` and can do
/// nothing else: it reads its catalogue, sends the sales it rang, and asks what
/// happened to them.
@Controller('pos')
export class PosController {
  constructor(private readonly service: PosService) {}

  // ────────────────────────────────────────────────── configuration ──

  @Get('devices')
  @RequirePermissions('pos.devices.manage')
  list(@CurrentUser() user: AuthUser) {
    return this.service.list(user.companyId, user.isSuperAdmin ? null : user.branchId);
  }

  @Post('devices')
  @RequirePermissions('pos.devices.manage')
  register(@CurrentUser() user: AuthUser, @Body() dto: RegisterPosDeviceDto) {
    return this.service.register(user.companyId, user.userId, dto);
  }

  /// A fresh pairing code for a till that lost its first one. Same device,
  /// same 30 minutes, one use, and the old code stops working.
  @Post('devices/:id/pairing-code')
  @RequirePermissions('pos.devices.manage')
  reissue(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.reissuePairingCode(user.companyId, user.userId, user.isSuperAdmin ? null : user.branchId, id);
  }

  /// Moving a till to another shelf. Refused while the till still has a sale
  /// or a return the office has not booked, and never onto a shelf another
  /// machine sells from.
  @Patch('devices/:id/warehouse')
  @RequirePermissions('pos.devices.manage')
  changeWarehouse(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: ChangePosDeviceWarehouseDto) {
    return this.service.changeWarehouse(user.companyId, user.userId, id, dto.warehouseId);
  }

  @Post('devices/:id/revoke')
  @RequirePermissions('pos.devices.manage')
  revoke(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.revoke(user.companyId, user.userId, id);
  }

  // ─────────────────────────────────────────────────────── pairing ──

  /// The machine has no session yet, so this route cannot need one. It needs
  /// the one-time code the administrator read off the KAYAN screen instead.
  @Public()
  @Post('pair')
  pair(@Body() dto: PairPosDeviceDto, @Req() request: { ip?: string }) {
    // The caller's address is part of the attempt limit: one address cannot
    // walk through codes for every machine in the company.
    return this.service.pair(dto, request.ip);
  }

  // ──────────────────────────────────────────────────── the till ──

  @Get('bootstrap')
  @RequirePermissions('pos.device')
  bootstrap(@CurrentUser() user: AuthUser, @Query('since') since?: string) {
    return this.service.bootstrap(user.companyId, user.userId, since);
  }

  /// What changed since the revision the till holds. The machine asks this on
  /// its own every ten seconds, and at once when the network comes back or the
  /// program opens: no person presses anything to keep the catalogue live.
  @Get('changes')
  @RequirePermissions('pos.device')
  changes(@CurrentUser() user: AuthUser, @Query('since') since?: string) {
    return this.service.changes(user.companyId, user.userId, since);
  }

  @Post('cashier/sign-in')
  @RequirePermissions('pos.device')
  cashierSignIn(@CurrentUser() user: AuthUser, @Body() dto: PosCashierSignInDto, @Req() request: { ip?: string }) {
    return this.service.cashierSignIn(user.companyId, user.userId, dto, request.ip);
  }

  @Post('cashier/badge')
  @RequirePermissions('pos.device')
  cashierBadge(@CurrentUser() user: AuthUser, @Body() dto: PosCashierBadgeDto) {
    return this.service.cashierBadge(user.companyId, user.userId, dto);
  }

  @Post('sales')
  @RequirePermissions('pos.device')
  sync(@CurrentUser() user: AuthUser, @Body() dto: SyncPosSalesDto) {
    return this.service.syncSales(user.companyId, user.userId, dto);
  }

  /// The returns the machine rang offline. A return names the sale it belongs
  /// to by that sale's key, so it can arrive before the sale and wait.
  @Post('returns')
  @RequirePermissions('pos.device')
  syncReturns(@CurrentUser() user: AuthUser, @Body() dto: SyncPosReturnsDto) {
    return this.service.syncReturns(user.companyId, user.userId, dto);
  }

  /// A stock count the till made on its own shelf. The office records it and a
  /// manager posts it; the till never moves stock (1068 v5, 2.4).
  @Post('counts')
  @RequirePermissions('pos.device')
  counts(@CurrentUser() user: AuthUser, @Body() dto: PosCountInput) {
    return this.service.counts(user.companyId, user.userId, dto);
  }

  /// The till's alert centre: transfers waiting for its warehouse, and what
  /// became of them. Read only - the approval itself is made in the office.
  @Get('notices')
  @RequirePermissions('pos.device')
  notices(@CurrentUser() user: AuthUser) {
    return this.service.notices(user.companyId, user.userId);
  }

  /// A transfer between two warehouses of the office, asked for at the till.
  /// Arriving at the shop store waits for a receipt approval; every other pair
  /// moves at once (1068 v5, 4.1-4.4).
  @Post('transfers')
  @RequirePermissions('pos.device')
  transfers(@CurrentUser() user: AuthUser, @Body() dto: PosTransferInput) {
    return this.service.transfers(user.companyId, user.userId, dto);
  }

  @Get('sales/status')
  @RequirePermissions('pos.device')
  status(@CurrentUser() user: AuthUser, @Query('keys') keys?: string) {
    const list = String(keys ?? '')
      .split(',')
      .map((key) => key.trim())
      .filter(Boolean);
    return this.service.status(user.companyId, user.userId, list);
  }
}
