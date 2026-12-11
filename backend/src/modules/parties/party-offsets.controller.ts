import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import {
  CreatePartyOffsetDto,
  ListPartyOffsetsDto,
  PreviewPartyOffsetDto,
  ReversePartyOffsetDto,
} from './dto/party-offset.dto';
import { PartyOffsetsService } from './party-offsets.service';

/// Settling a firm the shop sells to against the same firm it buys from. The
/// document posts one entry and settles the oldest open invoices first, so the
/// two subledgers and the two control accounts keep agreeing.
@Controller('parties/offsets')
export class PartyOffsetsController {
  constructor(private readonly service: PartyOffsetsService) {}

  @Get()
  @RequirePermissions('parties.suppliers.read')
  findAll(@CurrentUser() user: AuthUser, @Query() query: ListPartyOffsetsDto) {
    return this.service.list(user.companyId, query);
  }

  // What the pair still holds on each side, and the most the settlement may
  // take. Declared before ':id' so 'preview' is never read as an identifier.
  @Get('preview')
  @RequirePermissions('parties.suppliers.read')
  preview(@CurrentUser() user: AuthUser, @Query() query: PreviewPartyOffsetDto) {
    return this.service.preview(user.companyId, query);
  }

  @Get(':id')
  @RequirePermissions('parties.suppliers.read')
  findOne(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.findOne(user.companyId, id);
  }

  @Post()
  @RequirePermissions('parties.suppliers.update')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreatePartyOffsetDto) {
    return this.service.create(user.companyId, user.userId, dto);
  }

  @Post(':id/post')
  @RequirePermissions('accounting.journal.post')
  post(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.post(user.companyId, user.userId, id);
  }

  @Post(':id/reverse')
  @RequirePermissions('accounting.journal.post')
  reverse(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: ReversePartyOffsetDto) {
    return this.service.reverse(user.companyId, user.userId, id, dto.reason ?? null);
  }
}
