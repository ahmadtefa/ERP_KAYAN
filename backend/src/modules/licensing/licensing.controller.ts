import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Post,
  Req,
} from '@nestjs/common';
import { Request } from 'express';

import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { LicenseKeyDto } from './dto/license-key.dto';
import { MaintenanceKeyDto } from './dto/maintenance-key.dto';
import { LicensingService } from './licensing.service';

/**
 * The licence screen's whole conversation with the server.
 *
 * Reading the state and the activation code is open to any signed-in user, so
 * the person at the machine can read the code out over the phone. Changing
 * anything needs a super administrator: a licence is an installation-level
 * fact, not a company setting an accountant may edit.
 */
@Controller('license')
export class LicensingController {
  constructor(private readonly licensing: LicensingService) {}

  @Get()
  status() {
    return this.licensing.status();
  }

  @Get('status')
  statusAlias() {
    return this.licensing.status();
  }

  /// The repair history, read by the licence report tool on this machine.
  /// It carries no keys and no account details, and it is what turns "the
  /// licence is invalid" into "it was refused on this date, for this reason".
  /// The tool runs before anyone signs in, which is the whole point: a licence
  /// that refuses to start the program is exactly when the history is needed.
  @Public()
  @Get('history')
  history() {
    return this.licensing.history(50);
  }

  @Get('request-code')
  requestCode() {
    return this.licensing.requestCode();
  }

  @Get('events')
  async events(@CurrentUser() user: AuthUser) {
    this.superAdmin(user);
    return { items: await this.licensing.events(100) };
  }

  @Post('activate')
  @RequirePermissions('admin.license.manage')
  async activate(
    @CurrentUser() user: AuthUser,
    @Body() dto: LicenseKeyDto,
    @Req() request: Request,
  ) {
    this.superAdmin(user);
    return this.licensing.activate(dto.key, this.actor(user, request));
  }

  @Post('renew')
  @RequirePermissions('admin.license.manage')
  async renew(
    @CurrentUser() user: AuthUser,
    @Body() dto: LicenseKeyDto,
    @Req() request: Request,
  ) {
    this.superAdmin(user);
    return this.licensing.renew(dto.key, this.actor(user, request));
  }

  @Post('seats')
  @RequirePermissions('admin.license.manage')
  async seats(
    @CurrentUser() user: AuthUser,
    @Body() dto: LicenseKeyDto,
    @Req() request: Request,
  ) {
    this.superAdmin(user);
    return this.licensing.addSeats(dto.key, this.actor(user, request));
  }

  @Post('company')
  @RequirePermissions('admin.license.manage')
  async company(
    @CurrentUser() user: AuthUser,
    @Body() dto: LicenseKeyDto,
    @Req() request: Request,
  ) {
    this.superAdmin(user);
    return this.licensing.addCompany(dto.key, this.actor(user, request));
  }

  @Post('transfer')
  @RequirePermissions('admin.license.manage')
  async transfer(
    @CurrentUser() user: AuthUser,
    @Body() dto: LicenseKeyDto,
    @Req() request: Request,
  ) {
    this.superAdmin(user);
    return this.licensing.transfer(dto.key, this.actor(user, request));
  }

  /**
   * Repairs this installation with a key the issuer signed: the way a licence
   * row written before proofs existed is brought up to the signed form without
   * the shop pasting a key it may no longer have. The key is the permission and
   * the repair is a closed list, so this cannot be used to change anything the
   * product does not already know how to repair.
   */
  @Post('maintain')
  @RequirePermissions('admin.license.manage')
  async maintain(
    @CurrentUser() user: AuthUser,
    @Body() dto: MaintenanceKeyDto,
    @Req() request: Request,
  ) {
    this.superAdmin(user);
    return this.licensing.applyMaintenance(dto.key, dto.action, this.actor(user, request));
  }

  /**
   * Clears a suspension after the person has corrected the machine's clock.
   * Refused while the clock is still behind, so it cannot be used to wave a
   * rolled-back date through.
   */
  @Post('confirm-clock')
  @RequirePermissions('admin.license.manage')
  async confirmClock(@CurrentUser() user: AuthUser, @Req() request: Request) {
    this.superAdmin(user);
    return this.licensing.confirmClock(this.actor(user, request));
  }

  private superAdmin(user: AuthUser): void {
    if (!user?.isSuperAdmin) {
      throw new ForbiddenException({ code: 'LICENCE_SUPER_ADMIN_ONLY', message: 'Applying a licence key changes the whole installation, so only a super administrator may do it.' });
    }
  }

  private actor(user: AuthUser, request: Request) {
    return {
      userId: user?.userId ?? null,
      ipAddress: request?.ip ?? null,
    };
  }
}
