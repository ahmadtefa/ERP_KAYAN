import { Controller, ForbiddenException, Get, Query } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { branchReadScope } from '../../common/auth/branch-read-scope';
import { ReportsService } from '../reports/reports.service';

/**
 * The two sides and the closing balance for every customer or supplier, in one
 * grouped read.
 *
 * The figures come from the balances report, which reads the same documents the
 * partner's statement reads, so a number on the list and the same number on the
 * statement cannot disagree. The list screen needs them for every row at once,
 * which is why this is not a call per partner.
 *
 * `debit` and `credit` are the two sides of the partner's account and `balance`
 * is the closing balance the statement shows. For a customer the balance is
 * debit minus credit; for a supplier it sits on the credit side, so it is credit
 * minus debit - what the company still owes.
 */
@Controller('parties')
export class PartyBalancesController {
  constructor(private readonly reports: ReportsService) {}

  @Get('balances/customers')
  @RequirePermissions('parties.customers.read')
  customers(
    @CurrentUser() user: AuthUser,
    @Query('asOf') asOf?: string,
    @Query('branchId') branchId?: string,
  ) {
    return this.build(user, 'customer', asOf, branchId);
  }

  @Get('balances/suppliers')
  @RequirePermissions('parties.suppliers.read')
  suppliers(
    @CurrentUser() user: AuthUser,
    @Query('asOf') asOf?: string,
    @Query('branchId') branchId?: string,
  ) {
    return this.build(user, 'supplier', asOf, branchId);
  }

  private async build(
    user: AuthUser,
    kind: 'customer' | 'supplier',
    asOf?: string,
    branchId?: string,
  ) {
    // A branch filter is allowed only inside the user's own branch scope, the
    // same rule the statement applies.
    const scope = branchReadScope(user);
    if (branchId && scope !== null && !scope.includes(branchId)) {
      throw new ForbiddenException({
        code: 'BRANCH_OUTSIDE_ASSIGNMENT',
        message:
          'That branch is outside your assignment. / هذا الفرع خارج الفروع المسندة إليك.',
      });
    }
    const data =
      kind === 'customer'
        ? await this.reports.customerBalances(user.companyId, {
            asOf,
            branchId,
            showZero: true,
          })
        : await this.reports.supplierBalances(user.companyId, {
            asOf,
            branchId,
            showZero: true,
          });
    const rows = data.rows as unknown as Array<Record<string, string>>;
    const items = rows.map((row) => {
      const charged = new Prisma.Decimal(row.invoiced ?? '0')
        .minus(row.notes ?? '0')
        .plus(row.openingBalance ?? '0');
      const settled = new Prisma.Decimal(row.paid ?? '0').plus(row.onAccount ?? '0');
      const debit = kind === 'customer' ? charged : settled;
      const credit = kind === 'customer' ? settled : charged;
      return {
        id: row.customerId ?? row.supplierId,
        debit: debit.toFixed(4),
        credit: credit.toFixed(4),
        balance: row.netBalance ?? row.balance ?? '0.0000',
      };
    });
    const total = (key: 'debit' | 'credit' | 'balance') =>
      items
        .reduce((sum, item) => sum.plus(item[key]), new Prisma.Decimal(0))
        .toFixed(4);
    return {
      asOf: data.asOf,
      items,
      totals: {
        debit: total('debit'),
        credit: total('credit'),
        balance: total('balance'),
      },
    };
  }
}
