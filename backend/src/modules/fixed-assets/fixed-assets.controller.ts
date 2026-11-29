import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';

import { branchReadScope } from '../../common/auth/branch-read-scope';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { BranchReportScopeGuard } from '../../common/auth/branch-report-scope.guard';
import {
  ActivateFixedAssetDto,
  CreateFixedAssetDto,
  DisposeFixedAssetDto,
  ListDepreciationRunsDto,
  ListFixedAssetsDto,
  RunDepreciationDto,
  UpdateFixedAssetDto,
} from './dto/fixed-asset.dto';
import { FixedAssetsService } from './fixed-assets.service';

@Controller('fixed-assets')
export class FixedAssetsController {
  constructor(private readonly service: FixedAssetsService) {}

  // Named routes first: ':id' below must never swallow them.

  @Post('depreciation-runs')
  @RequirePermissions('accounting.fixedassets.depreciate')
  runDepreciation(@CurrentUser() user: AuthUser, @Body() dto: RunDepreciationDto) {
    return this.service.runDepreciation(user.companyId, user.branchId, user.userId, dto);
  }

  @Post('depreciation-runs/:id/reverse')
  @RequirePermissions('accounting.fixedassets.depreciate')
  async reverseRun(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    await this.service.assertRunInScope(user.companyId, id, branchReadScope(user));
    return this.service.reverseRun(user.companyId, user.userId, id);
  }

  @Get('depreciation-runs')
  @UseGuards(BranchReportScopeGuard)
  @RequirePermissions('accounting.fixedassets.read')
  listRuns(@CurrentUser() user: AuthUser, @Query() query: ListDepreciationRunsDto) {
    return this.service.listRuns(user.companyId, query);
  }

  @Get('reports/summary')
  @UseGuards(BranchReportScopeGuard)
  @RequirePermissions('accounting.fixedassets.read')
  summary(@CurrentUser() user: AuthUser, @Query('branchId') branchId?: string) {
    return this.service.summary(
      user.companyId,
      user.isSuperAdmin ? undefined : branchId,
    );
  }

  @Get('purchase-lines')
  @RequirePermissions('accounting.fixedassets.read')
  purchaseLines(@CurrentUser() user: AuthUser) {
    return this.service.purchaseLines(user.companyId, branchReadScope(user));
  }

  @Get()
  @RequirePermissions('accounting.fixedassets.read')
  findAll(@CurrentUser() user: AuthUser, @Query() query: ListFixedAssetsDto) {
    return this.service.findAll(user.companyId, query, branchReadScope(user));
  }

  @Post()
  @RequirePermissions('accounting.fixedassets.manage')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateFixedAssetDto) {
    return this.service.create(user.companyId, user.branchId, user.userId, dto);
  }

  @Get(':id')
  @RequirePermissions('accounting.fixedassets.read')
  findOne(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.findOne(user.companyId, id, branchReadScope(user));
  }

  @Patch(':id')
  @RequirePermissions('accounting.fixedassets.manage')
  async update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateFixedAssetDto,
  ) {
    await this.service.assertAssetInScope(user.companyId, id, branchReadScope(user));
    return this.service.update(user.companyId, user.userId, id, dto);
  }

  @Delete(':id')
  @RequirePermissions('accounting.fixedassets.manage')
  async remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.service.assertAssetInScope(user.companyId, id, branchReadScope(user));
    return this.service.remove(user.companyId, user.userId, id);
  }

  @Post(':id/activate')
  @RequirePermissions('accounting.fixedassets.manage')
  async activate(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ActivateFixedAssetDto,
  ) {
    await this.service.assertAssetInScope(user.companyId, id, branchReadScope(user));
    return this.service.activate(user.companyId, user.userId, id, dto);
  }

  @Post(':id/dispose')
  @RequirePermissions('accounting.fixedassets.manage')
  async dispose(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DisposeFixedAssetDto,
  ) {
    await this.service.assertAssetInScope(user.companyId, id, branchReadScope(user));
    return this.service.dispose(user.companyId, user.userId, id, dto);
  }
}
