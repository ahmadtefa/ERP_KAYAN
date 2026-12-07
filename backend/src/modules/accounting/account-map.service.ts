import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { loadAccountCodeScheme, type AccountCodeScheme } from './account-code-scheme';

/**
 * The accounts that automatic postings use.
 *
 * These are conventional defaults for a trading company. They are looked up by
 * code so a company that renumbers its chart of accounts only has to change
 * this map, not the posting logic.
 *
 * REQUIRES BUSINESS DECISION: the chart of accounts mapping, and whether VAT
 * applies at all. Nothing here is a legal opinion on tax treatment.
 */
export const ACCOUNT_CODES = {
  accountsReceivable: '1103',
  accountsPayable: '2101',
  inventory: '1104',
  workInProgress: '1106',
  finishedGoods: '1107',
  vatReceivable: '1105',
  vatPayable: '2103',
  salesRevenue: '4101',
  salesReturns: '4102',
  costOfGoodsSold: '5101',
  inventoryDifference: '5107',
  retainedEarnings: '3102',
  openingBalanceEquity: '3103',
  // Disposal results land in other income (4103) by default — a credit for
  // a gain, a debit for a loss — until the company maps dedicated accounts.
  // A single disposal can always name its own gain/loss account instead.
  assetDisposalGain: '4103',
  assetDisposalLoss: '4103',
  // Realised exchange differences also land in other income (a credit for a gain, a debit
  // for a loss) until the company maps dedicated accounts.
  exchangeGain: '4103',
  exchangeLoss: '4103',
} as const;

export type AccountKey = keyof typeof ACCOUNT_CODES;

/**
 * The same roles in the eight digit chart (2/4/6/8 digits, posting on 8).
 * The role keys are the stable identity; only the code differs by scheme.
 */
export const EIGHT_DIGIT_ACCOUNT_CODES: Record<AccountKey, string> = {
  accountsReceivable: '01010201',
  accountsPayable: '02010101',
  inventory: '01010301',
  workInProgress: '01010302',
  finishedGoods: '01010303',
  vatReceivable: '01010401',
  vatPayable: '02010301',
  salesRevenue: '04010101',
  salesReturns: '04010102',
  costOfGoodsSold: '05010101',
  inventoryDifference: '05010102',
  retainedEarnings: '03010201',
  openingBalanceEquity: '03010301',
  assetDisposalGain: '04020101',
  assetDisposalLoss: '04020101',
  exchangeGain: '04020101',
  exchangeLoss: '04020101',
};

export function accountCodesFor(scheme: AccountCodeScheme): Record<AccountKey, string> {
  return scheme === 'EIGHT_DIGIT' ? EIGHT_DIGIT_ACCOUNT_CODES : ACCOUNT_CODES;
}

/** Both schemes' codes for a role, for reads that must work on any company. */
export function anySchemeCodes(key: AccountKey): string[] {
  return [...new Set([ACCOUNT_CODES[key], EIGHT_DIGIT_ACCOUNT_CODES[key]])];
}

export const CONTROL_ACCOUNT_CODES: string[] = [
  ...anySchemeCodes('accountsReceivable'),
  ...anySchemeCodes('accountsPayable'),
];

@Injectable()
export class AccountMapService {
  /**
   * Resolves the codes to account ids inside the caller's transaction, so the
   * lookup sees exactly the same snapshot as the posting that uses it.
   */
  async resolve(
    tx: Prisma.TransactionClient,
    companyId: string,
    keys: AccountKey[],
  ): Promise<Record<AccountKey, string>> {
    const map = accountCodesFor(await loadAccountCodeScheme(tx as never, companyId));
    const codes = keys.map((k) => map[k]);
    const accounts = await tx.account.findMany({
      where: { companyId, code: { in: codes }, deletedAt: null },
      select: { id: true, code: true, isPostable: true, isActive: true },
    });

    const result = {} as Record<AccountKey, string>;
    for (const key of keys) {
      const code = map[key];
      const account = accounts.find((a) => a.code === code);
      if (!account) {
        throw new BadRequestException({ code: 'ACCOUNT_MAP_MISSING', message: `Required account ${code} (${key}) does not exist in this company's chart of accounts`, params: { code: code, key: key } });
      }
      if (!account.isPostable) {
        throw new BadRequestException({ code: 'ACCOUNT_MAP_GROUPING', message: `Account ${code} cannot receive postings`, params: { code: code } });
      }
      if (!account.isActive) {
        throw new BadRequestException({ code: 'ACCOUNT_MAP_INACTIVE', message: `Account ${code} is inactive`, params: { code: code } });
      }
      result[key] = account.id;
    }
    return result;
  }
}

/**
 * The code of one role for this company, by its scheme. Reports use this
 * instead of a literal so an eight digit company is read correctly.
 */
export async function roleCodeFor(
  client: { $queryRaw: (...args: never[]) => unknown },
  companyId: string,
  key: AccountKey,
): Promise<string> {
  return accountCodesFor(await loadAccountCodeScheme(client, companyId))[key];
}

/**
 * SQL fragment for "the code of this role in this company", so a report query
 * stays one statement: the company's own scheme picks the code.
 */
export function roleCodeSql(key: AccountKey, companyId: string): Prisma.Sql {
  return Prisma.sql`(SELECT CASE WHEN c."accountCodeScheme" = 'EIGHT_DIGIT'
      THEN ${EIGHT_DIGIT_ACCOUNT_CODES[key]} ELSE ${ACCOUNT_CODES[key]} END
    FROM companies c WHERE c.id = ${companyId}::uuid)`;
}
