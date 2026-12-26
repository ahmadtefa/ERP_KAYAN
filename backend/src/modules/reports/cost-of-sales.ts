import { AccountType } from '@prisma/client';

import { loadAccountCodeScheme } from '../accounting/account-code-scheme';
import { accountCodesFor } from '../accounting/account-map.service';

/// Which expense accounts are cost of sales.
///
/// The income statement splits expenses in two: the cost of the goods sold
/// (which produces the gross profit) and everything the business spends to run
/// itself. The split is not a setting buried in the code - it is read from the
/// company's own chart of accounts:
///
///   1. The account the sales invoices post their cost to is found by its role
///      (5101 in the old chart, 05010101 in the eight digit one), and so is the
///      inventory difference account.
///   2. The section that account sits in - the outermost group under the
///      expenses heading, «تكلفة المبيعات» in the starter chart - becomes the
///      cost of sales section, and every account under it is cost of sales.
///
/// So the classification follows the chart: moving an account under
/// «تكلفة المبيعات» in the chart of accounts makes it cost of sales, moving it
/// out makes it an operating expense, and no code changes. A chart with no such
/// group (every expense sitting straight under «المصروفات») falls back to the
/// posting accounts alone, which is where the cost of a sale is actually
/// booked - never to guessing by name.
export type CostOfSalesBasis = 'chart-group' | 'mapped-accounts' | 'none';

export interface CostOfSalesAccountRef {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string;
}

export interface CostOfSalesResolution {
  /// The accounts whose movement belongs to the cost of sales section.
  accountIds: Set<string>;
  /// The same accounts as codes, for callers that work in SQL.
  codes: string[];
  /// The section the classification was read from, when the chart has one.
  group: CostOfSalesAccountRef | null;
  basis: CostOfSalesBasis;
}

interface AccountRow {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string;
  type: AccountType;
  parentId: string | null;
  isPostable: boolean;
}

interface AccountReader {
  account: {
    findMany: (args: unknown) => Promise<AccountRow[]>;
  };
  $queryRaw?: unknown;
}

/// The name a company might have given its cost of sales section, for a chart
/// whose cost of goods account was renumbered away from the role code.
const COST_OF_SALES_NAME = /cost\s+of\s+(goods\s+sold|sales|goods)/i;
const COST_OF_SALES_NAME_AR = /تكلفة\s+(المبيعات|البضاعة|البيع)/;

export async function resolveCostOfSalesAccounts(
  prisma: AccountReader,
  companyId: string,
): Promise<CostOfSalesResolution> {
  const accounts = await prisma.account.findMany({
    where: { companyId, deletedAt: null },
    select: {
      id: true,
      code: true,
      nameEn: true,
      nameAr: true,
      type: true,
      parentId: true,
      isPostable: true,
    },
  });

  const expenses = accounts.filter((a) => a.type === AccountType.EXPENSE);
  if (expenses.length === 0) {
    return { accountIds: new Set(), codes: [], group: null, basis: 'none' };
  }

  const codes = accountCodesFor(await loadAccountCodeScheme(prisma as never, companyId));

  const anchor =
    expenses.find((a) => a.code === codes.costOfGoodsSold) ??
    expenses.find((a) => COST_OF_SALES_NAME.test(a.nameEn) || COST_OF_SALES_NAME_AR.test(a.nameAr)) ??
    null;

  const byId = new Map(accounts.map((a) => [a.id, a]));
  const chainOf = (account: AccountRow): AccountRow[] => {
    const chain: AccountRow[] = [];
    let cursor = account.parentId ? byId.get(account.parentId) : undefined;
    // A chart is a tree; the guard only stops a corrupt parent link from looping.
    for (let depth = 0; cursor && depth < 32; depth += 1) {
      chain.push(cursor);
      cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
    }
    return chain;
  };

  let group: AccountRow | null = null;
  if (anchor) {
    const expenseChain = chainOf(anchor).filter((a) => a.type === AccountType.EXPENSE);
    // Nearest first: [«تكلفة البضاعة», «تكلفة المبيعات», «المصروفات»]. The
    // outermost group under the expenses heading is the section; with nothing
    // between the account and the heading there is no section to read.
    if (expenseChain.length >= 2) {
      const candidate = expenseChain[expenseChain.length - 2];
      if (candidate.code !== expenseChain[expenseChain.length - 1].code) group = candidate;
    }
  }

  const accountIds = new Set<string>();
  if (anchor) accountIds.add(anchor.id);
  const inventoryDifference = expenses.find((a) => a.code === codes.inventoryDifference);
  if (inventoryDifference) accountIds.add(inventoryDifference.id);
  if (group) {
    for (const account of expenses) {
      // Only a posting account carries a figure; the groups inside the section
      // are headings and never appear as a line of their own.
      if (!account.isPostable) continue;
      if (chainOf(account).some((ancestor) => ancestor.id === group!.id)) accountIds.add(account.id);
    }
  }

  const codesInSection = accounts
    .filter((a) => accountIds.has(a.id))
    .map((a) => a.code)
    .sort();

  return {
    accountIds,
    codes: codesInSection,
    group: group
      ? { id: group.id, code: group.code, nameEn: group.nameEn, nameAr: group.nameAr }
      : null,
    basis: group ? 'chart-group' : anchor ? 'mapped-accounts' : 'none',
  };
}
