import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module';
import { CashModule } from '../cash/cash.module';
import { InventoryModule } from '../inventory/inventory.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ReturnsModule } from '../returns/returns.module';
import { SalesModule } from '../sales/sales.module';
import { PosController } from './pos.controller';
import { PosService } from './pos.service';

/// Point of sale. A sale from a till is a sales invoice, so this module owns
/// no accounting of its own: it decides which device a machine is, what the
/// company allows it to do, and hands the document to the services that
/// already know how to raise and post it.
@Module({
  imports: [AuthModule, CashModule, SalesModule, ReturnsModule, InventoryModule, NotificationsModule],
  controllers: [PosController],
  providers: [PosService],
  exports: [PosService],
})
export class PosModule {}
