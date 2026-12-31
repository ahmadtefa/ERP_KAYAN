import { BadRequestException } from '@nestjs/common';
import { AccountType, Prisma } from '@prisma/client';

import { loadAccountCodeScheme } from '../accounting/account-code-scheme';
import { AccountMapService, type AccountKey } from '../accounting/account-map.service';

/**
 * The two accounts counting what arrived needs, and why they are not in the
 * starter chart.
 *
 * Every company's chart carries the accounts automatic postings use, so a
 * purchase invoice can be posted the day the company is created. These two are
 * different: they exist only for a company that counts what arrived. Adding
 * them to the starter chart would put "بضاعة بانتظار الاستلام" and "فروق استلام
 * المشتريات" in front of every company that never counts anything - two zero
 * lines in the trial balance and two accounts to wonder about - which is exactly
 * what turning counting off is supposed to prevent. So they are created the
 * first time an invoice is posted with counting on, under the same parents as
 * the accounts they stand beside, and never before.
 */
export const RECEIPT_ACCOUNT_CODES = {
  goodsAwaitingReceipt: { LEGACY: '1108', EIGHT_DIGIT: '01010304' },
  purchaseReceiptDifference: { LEGACY: '5108', EIGHT_DIGIT: '05010103' },
} as const;

export type ReceiptAccountKey = keyof typeof RECEIPT_ACCOUNT_CODES;

const DEFINITIONS: Record<
  ReceiptAccountKey,
  { nameEn: string; nameAr: string; type: AccountType; beside: AccountKey }
> = {
  goodsAwaitingReceipt: {
    nameEn: 'Goods awaiting receipt',
    nameAr: 'بضاعة بانتظار الاستلام',
    type: AccountType.ASSET,
    // Same group as inventory: the goods are the company's, they are just not
    // in the store yet.
    beside: 'inventory',
  },
  purchaseReceiptDifference: {
    nameEn: 'Purchase receipt differences',
    nameAr: 'فروق استلام المشتريات',
    type: AccountType.EXPENSE,
    beside: 'inventoryDifference',
  },
};

/**
 * The ids of the receipt accounts, created if this company has not counted
 * anything yet. Runs inside the caller's transaction so the accounts and the
 * entry that uses them commit together.
 */
export async function ensureReceiptAccounts(
  tx: Prisma.TransactionClient,
  companyId: string,
  accounts: AccountMapService,
  userId: string | null,
  keys: ReceiptAccountKey[],
): Promise<Record<ReceiptAccountKey, string>> {
  const scheme = await loadAccountCodeScheme(tx as never, companyId);
  const wanted = keys.map((key) => ({
    key,
    code: RECEIPT_ACCOUNT_CODES[key][scheme],
    def: DEFINITIONS[key],
  }));

  const existing = await tx.account.findMany({
    where: { companyId, code: { in: wanted.map((w) => w.code) }, deletedAt: null },
    select: { id: true, code: true, isPostable: true, isActive: true },
  });

  const result = {} as Record<ReceiptAccountKey, string>;
  for (const w of wanted) {
    const found = existing.find((a) => a.code === w.code);
    if (found) {
      if (!found.isPostable || !found.isActive) {
        throw new BadRequestException({
          code: 'ACCOUNT_MAP_GROUPING',
          message:
            `الحساب ${w.code} (${w.def.nameAr}) موجود لكنه لا يستقبل قيودًا أو موقوف، ` +
            `فلا يمكن ترحيل استلام بالعدّ عليه. / Account ${w.code} (${w.def.nameEn}) exists but ` +
            'cannot receive postings, so a counted receipt cannot use it.',
          params: { code: w.code, key: w.key },
        });
      }
      result[w.key] = found.id;
      continue;
    }

    // Beside the account it belongs with, so it lands in the right group of the
    // chart instead of at the top level.
    const neighbourId = (await accounts.resolve(tx, companyId, [w.def.beside]))[w.def.beside];
    const neighbour = await tx.account.findUnique({
      where: { id: neighbourId },
      select: { parentId: true },
    });

    const created = await tx.account.create({
      data: {
        companyId,
        code: w.code,
        nameEn: w.def.nameEn,
        nameAr: w.def.nameAr,
        type: w.def.type,
        parentId: neighbour?.parentId ?? null,
        isPostable: true,
        isActive: true,
        createdBy: userId,
      },
      select: { id: true },
    });
    result[w.key] = created.id;
  }
  return result;
}
