import { Module } from '@nestjs/common';

import { AuditModule } from '../../common/audit/audit.module';
import { PrismaModule } from '../../common/prisma/prisma.module';
import { AccountingModule } from '../accounting/accounting.module';
import { ContractingInvoicesService } from './contracting-invoices.service';
import { ContractingController } from './contracting.controller';
import { ContractingGate } from './contracting.gate';
import { ContractingService } from './contracting.service';
import { ContractingWipAccount } from './contracting-wip.service';

/**
 * The contracting add-on («المقاولات»).
 *
 * Its routes and tables are its own; the program's sales invoice, chart of
 * accounts and reports are untouched. The one place the program knows about it
 * is the stock voucher posting path, which asks whether the voucher belongs to
 * a contract before it decides where the counterpart of the movement goes.
 */
@Module({
  imports: [PrismaModule, AuditModule, AccountingModule],
  controllers: [ContractingController],
  providers: [ContractingService, ContractingInvoicesService, ContractingWipAccount, ContractingGate],
})
export class ContractingModule {}
