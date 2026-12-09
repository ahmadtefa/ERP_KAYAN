import { ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';

/**
 * Whether the contracting add-on is on for a company.
 *
 * This is the only place in the program that answers that question, and every
 * route, posting path and figure of the add-on goes through it. Keeping it in
 * one function is deliberate: the add-on is switched on today by a row this
 * table holds, and if it is ever sold as a licensed add-on the signed key is
 * checked here, in this function, without anything else moving.
 *
 * A company that has never switched it on has no row, and no row means off.
 */
export interface ContractingState {
  enabled: boolean;
  /// The «أعمال تحت التنفيذ» account this company's contracting posts to.
  wipAccountId: string | null;
}

export const CONTRACTING_OFF: ContractingState = { enabled: false, wipAccountId: null };

@Injectable()
export class ContractingGate {
  /// Short, because the check runs on every add-on request; a change made
  /// through the add-ons screen clears it at once in this process.
  private static readonly TTL_MS = 5000;
  private readonly cache = new Map<string, { state: ContractingState; until: number }>();

  constructor(private readonly prisma: PrismaService) {}

  /** Reads the add-on row. Pass a transaction client to see its own snapshot. */
  async stateIn(
    client: Pick<Prisma.TransactionClient, '$queryRaw'>,
    companyId: string,
  ): Promise<ContractingState> {
    const rows = await client.$queryRaw<{ enabled: boolean; wipAccountId: string | null }[]>(Prisma.sql`
      SELECT "enabled", "wipAccountId" FROM "contracting_addon" WHERE "companyId" = ${companyId}::uuid`);
    if (!rows[0]) return CONTRACTING_OFF;
    return { enabled: rows[0].enabled === true, wipAccountId: rows[0].wipAccountId ?? null };
  }

  async stateOf(companyId: string): Promise<ContractingState> {
    const hit = this.cache.get(companyId);
    if (hit && hit.until > Date.now()) return hit.state;
    const state = await this.stateIn(this.prisma, companyId);
    this.cache.set(companyId, { state, until: Date.now() + ContractingGate.TTL_MS });
    return state;
  }

  /** Throws the refusal the screens show when the add-on is off. */
  async require(companyId: string): Promise<ContractingState> {
    const state = await this.stateOf(companyId);
    if (!state.enabled) {
      throw new ForbiddenException({
        code: 'CONTRACTING_ADDON_OFF',
        message:
          'إضافة المقاولات مقفولة للشركة دي، فمفيش أعمال مقاولات ولا فاتورة توريد وتركيب. ' +
          'الإصلاح: افتح شاشة الإضافات وفعّل «المقاولات».',
      });
    }
    return state;
  }

  forget(companyId?: string): void {
    if (companyId) this.cache.delete(companyId);
    else this.cache.clear();
  }
}
