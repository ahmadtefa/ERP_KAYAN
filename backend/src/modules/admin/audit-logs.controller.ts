import { Controller, Get, Query } from '@nestjs/common';

import { CurrentUser, AuthUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import {
  canReadCost,
  canReadPurchasePrice,
  canReadSalePrice,
} from '../../common/auth/cost-visibility';
import { redactPriceFields } from '../../common/auth/price-redaction';
import { AuditLogsService } from './audit-logs.service';
import { ListAuditLogsDto } from './dto/audit-log.dto';

@Controller('admin/audit-logs')
@RequirePermissions('admin.audit.read')
export class AuditLogsController {
  constructor(private readonly logs: AuditLogsService) {}

  @Get()
  list(@CurrentUser() user: AuthUser, @Query() query: ListAuditLogsDto) {
    // The audit trail is a record of what happened, not a pricing screen:
    // before/after payloads can carry costs and prices, and reading the trail
    // must not hand them to an account the price permissions were kept from.
    return this.logs.list(user.companyId, query).then((result) =>
      redactPriceFields(result, {
        sale: canReadSalePrice(user),
        purchase: canReadPurchasePrice(user),
        cost: canReadCost(user),
      }),
    );
  }
}
