import { Module } from '@nestjs/common';
import { AuditModule } from '../../common/audit/audit.module';
import { PrismaModule } from '../../common/prisma/prisma.module';
import { AccountingModule } from '../accounting/accounting.module';
import { ReportsModule } from '../reports/reports.module';
import { CustomersController } from './customers.controller';
import { PartyBalancesController } from './party-balances.controller';
import { PartiesService } from './parties.service';
import { PartyOffsetsController } from './party-offsets.controller';
import { PartyOffsetsService } from './party-offsets.service';
import { SuppliersController } from './suppliers.controller';

@Module({
  imports: [AuditModule, PrismaModule, AccountingModule, ReportsModule],
  controllers: [CustomersController, SuppliersController, PartyOffsetsController, PartyBalancesController],
  providers: [PartiesService, PartyOffsetsService],
  exports: [PartiesService, PartyOffsetsService],
})
export class PartiesModule {}
