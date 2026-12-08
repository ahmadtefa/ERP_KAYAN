import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { WhatsappService } from './whatsapp.service';

class SendTestDto {
  @IsString() @MinLength(6) @MaxLength(40) phone!: string;
  @IsOptional() @IsString() @MaxLength(1000) body?: string;
}

/// The WhatsApp side of the notification centre: what was attempted, one test
/// message to prove the provider, and a delivery run on demand.
///
/// Reading the log is the same permission as reading the centre. Sending is a
/// management act: a message that leaves the machine is the shop speaking to
/// its own staff.
@Controller('whatsapp')
export class WhatsappController {
  constructor(private readonly service: WhatsappService) {}

  @Get('messages')
  @RequirePermissions('notifications.read')
  log(@CurrentUser() user: AuthUser, @Query('limit') limit?: string) {
    const parsed = Number(limit);
    return this.service.log(user.companyId, Number.isFinite(parsed) && parsed > 0 ? parsed : 100);
  }

  @Post('test')
  @RequirePermissions('notifications.manage')
  test(@CurrentUser() user: AuthUser, @Body() dto: SendTestDto) {
    const body = dto.body?.trim() || 'رسالة تجريبية من المروه. / A test message from Almarwa.';
    return this.service.sendTest(user.companyId, dto.phone, body);
  }

  @Post('deliver')
  @RequirePermissions('notifications.manage')
  deliver(@CurrentUser() user: AuthUser) {
    return this.service.deliverPending(user.companyId);
  }
}
