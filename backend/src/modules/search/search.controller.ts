import { branchReadScope } from '../../common/auth/branch-read-scope';
import { Controller, Get, Query } from '@nestjs/common';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';

import {
  AuthUser,
  CurrentUser,
} from '../../common/decorators/current-user.decorator';
import { canReadPurchasePrice, canReadSalePrice } from '../../common/auth/cost-visibility';
import { SearchResult, SearchService } from './search.service';
import { SearchIndexStatusService } from './search-index-status.service';

/// What the search may show: each kind of record needs the permission that opens its own screen.
const TYPE_PERMISSION: Array<[SearchResult['type'], string]> = [
  ['SALES_INVOICE', 'sales.invoices.read'],
  ['PURCHASE_INVOICE', 'purchases.invoices.read'],
  ['CASH_VOUCHER', 'cash.vouchers.read'],
  ['JOURNAL_ENTRY', 'accounting.journal.read'],
  ['CUSTOMER', 'parties.customers.read'],
  ['SUPPLIER', 'parties.suppliers.read'],
  ['ITEM', 'inventory.items.read'],
];

/// The one search box: documents, partners and items answered together.
@Controller('search')
export class SearchController {
  constructor(
    private readonly service: SearchService,
    private readonly indexes: SearchIndexStatusService,
  ) {}

  /// Whether the search boxes are actually indexed on this installation's own
  /// database. Read from the catalogue, not assumed from the migrations having
  /// run: a PostgreSQL without contrib installs cleanly and searches slowly.
  @Get('index-status')
  @RequirePermissions('reports.read')
  indexStatus() {
    return this.indexes.read();
  }

  @Get()
  search(
    @CurrentUser() user: AuthUser,
    @Query('q') q?: string,
    @Query('limit') limit?: string,
  ) {
    return this.service.search(user.companyId, q ?? '', limit && Number.isFinite(Number(limit)) ? Number(limit) : 8, {
      sale: canReadSalePrice(user),
      purchase: canReadPurchasePrice(user),
    }, branchReadScope(user), new Set(
      TYPE_PERMISSION.filter(([, code]) => user.isSuperAdmin || (user.permissions ?? []).includes(code)).map(([type]) => type),
    ));
  }
}
