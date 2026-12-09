import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { AccountMapService } from '../accounting/account-map.service';

/** «أعمال تحت التنفيذ»: the account a station's cost sits in until it is invoiced. */
export const WIP_ACCOUNT_NAME_AR = 'أعمال تحت التنفيذ';
export const WIP_ACCOUNT_NAME_EN = 'Work in progress - contracting';

/**
 * The account contracting work in progress posts to.
 *
 * An account the owner already added under that name is used as it is. If the
 * chart has none, the add-on adds one beside the inventory account - same
 * group, same type - the first time it needs it. Refusing is the last resort
 * and it says why, because posting a station's cost to a wrong account is
 * worse than not posting it at all.
 */
@Injectable()
export class ContractingWipAccount {
  constructor(
    private readonly prisma: PrismaService,
    private readonly accounts: AccountMapService,
  ) {}

  /** Read-only: the account if the chart already has one, otherwise null. */
  async findId(
    client: Pick<Prisma.TransactionClient, '$queryRaw'>,
    companyId: string,
  ): Promise<string | null> {
    const rows = await client.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT id FROM accounts
       WHERE "companyId" = ${companyId}::uuid AND "deletedAt" IS NULL
         AND "nameAr" = ${WIP_ACCOUNT_NAME_AR} AND "isPostable" = true AND "isActive" = true
       ORDER BY code LIMIT 1`);
    return rows[0]?.id ?? null;
  }

  /** The account, created if the chart has none. */
  async ensure(companyId: string, userId: string | null): Promise<string> {
    return this.prisma.$transaction((tx) => this.ensureIn(tx, companyId, userId), { maxWait: 10000, timeout: 30000 });
  }

  async ensureIn(tx: Prisma.TransactionClient, companyId: string, userId: string | null): Promise<string> {
    const existing = await this.findId(tx, companyId);
    if (existing) return existing;

    const named = await tx.$queryRaw<{ id: string; code: string; isPostable: boolean; isActive: boolean }[]>(Prisma.sql`
      SELECT id, code, "isPostable", "isActive" FROM accounts
       WHERE "companyId" = ${companyId}::uuid AND "deletedAt" IS NULL AND "nameAr" = ${WIP_ACCOUNT_NAME_AR}
       ORDER BY code LIMIT 1`);
    if (named[0]) {
      throw this.refusal(`الحساب «${WIP_ACCOUNT_NAME_AR}» موجود في شجرة الحسابات بس مش حساب ترحيل أو موقوف.`);
    }

    const map = await this.accounts.resolve(tx, companyId, ['inventory']);
    const inventory = await tx.account.findFirst({
      where: { id: map.inventory, companyId },
      select: { code: true, parentId: true, type: true },
    });
    if (!inventory) throw this.refusal('مفيش حساب مخزون مربوط في شجرة حسابات الشركة.');

    const siblings = await tx.account.findMany({
      where: { companyId, parentId: inventory.parentId ?? null, deletedAt: null },
      select: { code: true },
    });
    const width = inventory.code.length;
    let highest = 0;
    for (const sibling of siblings) {
      if (sibling.code.length !== width) continue;
      const numeric = Number(sibling.code);
      if (Number.isInteger(numeric) && numeric > highest) highest = numeric;
    }
    if (highest === 0) throw this.refusal('مش لاقي مجموعة حسابات مناسبة أحط فيها «أعمال تحت التنفيذ» جنب حساب المخزون.');
    const code = String(highest + 1).padStart(width, '0');
    const clash = await tx.account.findFirst({ where: { companyId, code }, select: { id: true } });
    if (clash) throw this.refusal(`الكود ${code} محجوز في شجرة الحسابات لحساب تاني.`);

    const created = await tx.account.create({
      data: {
        companyId,
        code,
        nameAr: WIP_ACCOUNT_NAME_AR,
        nameEn: WIP_ACCOUNT_NAME_EN,
        type: inventory.type,
        parentId: inventory.parentId ?? null,
        isPostable: true,
        isActive: true,
        createdBy: userId,
      },
      select: { id: true },
    });
    return created.id;
  }

  private refusal(why: string): BadRequestException {
    return new BadRequestException({
      code: 'CONTRACTING_WIP_ACCOUNT_FAILED',
      message:
        `مش قادر أجهّز حساب «${WIP_ACCOUNT_NAME_AR}» في شجرة الحسابات. ${why} ` +
        'الإصلاح: راجع شجرة الحسابات (لازم يكون فيها حساب مخزون وحساب «أعمال تحت التنفيذ» قابل للترحيل).',
    });
  }
}
