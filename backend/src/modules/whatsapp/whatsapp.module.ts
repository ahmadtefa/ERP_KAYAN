import { Global, Module } from '@nestjs/common';

import { PrismaModule } from '../../common/prisma/prisma.module';
import { WhatsappController } from './whatsapp.controller';
import { WhatsappService } from './whatsapp.service';

/// WhatsApp alerts to the shop's own employees.
///
/// Global for the same reason the notification centre is: the centre is what
/// decides an alert is worth raising, and it should not have to import a
/// feature module to hand one over.
@Global()
@Module({
  imports: [PrismaModule],
  controllers: [WhatsappController],
  providers: [WhatsappService],
  exports: [WhatsappService],
})
export class WhatsappModule {}
