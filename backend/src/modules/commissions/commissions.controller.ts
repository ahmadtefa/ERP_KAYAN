import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';

import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { CommissionsService } from './commissions.service';

@Controller('commissions')
export class CommissionsController {
  constructor(private readonly commissions: CommissionsService) {}

  @Get('reps')
  @RequirePermissions('commissions.read')
  reps(@CurrentUser() user: AuthUser) {
    return this.commissions.listReps(user.companyId);
  }

  @Post('reps')
  @RequirePermissions('commissions.manage')
  createRep(
    @CurrentUser() user: AuthUser,
    @Body() body: { nameEn?: string; nameAr?: string; ratePercent?: unknown; monthlyTarget?: unknown },
  ) {
    return this.commissions.createRep(user.companyId, user.userId, body ?? {});
  }

  @Put('reps/:id')
  @RequirePermissions('commissions.manage')
  updateRep(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { nameEn?: string; nameAr?: string; ratePercent?: unknown; monthlyTarget?: unknown; active?: boolean },
  ) {
    return this.commissions.updateRep(user.companyId, user.userId, id, body ?? {});
  }

  /// The achievement bands the settings screen edits: from % of the target to the
  /// commission rate % applied to the whole period.
  @Get('tiers')
  @RequirePermissions('commissions.read')
  tiers(@CurrentUser() user: AuthUser) {
    return this.commissions.listTiers(user.companyId);
  }

  @Post('tiers')
  @RequirePermissions('commissions.manage')
  createTier(@CurrentUser() user: AuthUser, @Body() body: { fromPercent?: unknown; ratePercent?: unknown }) {
    return this.commissions.createTier(user.companyId, user.userId, body ?? {});
  }

  @Put('tiers/:id')
  @RequirePermissions('commissions.manage')
  updateTier(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { fromPercent?: unknown; ratePercent?: unknown },
  ) {
    return this.commissions.updateTier(user.companyId, user.userId, id, body ?? {});
  }

  @Delete('tiers/:id')
  @RequirePermissions('commissions.manage')
  deleteTier(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.commissions.deleteTier(user.companyId, user.userId, id);
  }

  /// What each rep earned in a month, with the band rate that was applied.
  @Get('summary')
  @RequirePermissions('commissions.read')
  summary(@CurrentUser() user: AuthUser, @Query('month') month?: string) {
    return this.commissions.summary(user.companyId, month);
  }

  @Get('entries')
  @RequirePermissions('commissions.read')
  entries(@CurrentUser() user: AuthUser, @Query() query: { repId?: string; status?: string; from?: string; to?: string }) {
    return this.commissions.listEntries(user.companyId, query);
  }

  @Get('unassigned')
  @RequirePermissions('commissions.read')
  unassigned(@CurrentUser() user: AuthUser, @Query() query: { from?: string; to?: string }) {
    return this.commissions.unassigned(user.companyId, query);
  }

  @Post('assign')
  @RequirePermissions('commissions.manage')
  assign(@CurrentUser() user: AuthUser, @Body() body: { salesInvoiceId?: string; repId?: string }) {
    return this.commissions.assign(user.companyId, user.userId, body ?? {});
  }

  @Delete('entries/:id')
  @RequirePermissions('commissions.manage')
  remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.commissions.removeEntry(user.companyId, user.userId, id);
  }

  @Get('payouts')
  @RequirePermissions('commissions.read')
  payouts(@CurrentUser() user: AuthUser, @Query('repId') repId?: string) {
    return this.commissions.listPayouts(user.companyId, repId);
  }

  @Post('payouts')
  @RequirePermissions('commissions.manage')
  pay(
    @CurrentUser() user: AuthUser,
    @Body() body: { repId?: string; from?: string; to?: string; note?: string; expenseAccountId?: string; fundingAccountId?: string },
  ) {
    return this.commissions.payout(user.companyId, user.userId, user.branchId, body ?? {});
  }
}
