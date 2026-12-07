import { Injectable } from '@nestjs/common';

import { AuthUser } from '../common/decorators/current-user.decorator';
import { PrismaService } from '../common/prisma/prisma.service';
import { ACCOUNT_CODES, AccountKey, AccountMapService } from '../modules/accounting/account-map.service';
import { CreateJournalEntryDto } from '../modules/accounting/dto/create-journal-entry.dto';
import { JournalEntriesService } from '../modules/accounting/journal-entries.service';
import { PluginFailure } from './plugin-runtime';
import { InstalledPlugin } from './plugin-store';

/**
 * The core operations an add-on may ask the program to perform.
 *
 * An add-on's own queries run inside its own schema, which is what keeps its
 * data apart from the books. The other half of that promise is here: when an
 * add-on genuinely needs something from the core - posting the journal entry a
 * completed production order produces - it asks the program to do it, and the
 * program applies every rule the ledger already has: balance, postable and
 * active accounts, control accounts, closed periods, approval policy.
 *
 * Two gates before anything runs. The add-on must have declared the capability
 * in its manifest, and the person signed in must hold the core permission the
 * operation needs. An add-on cannot widen either one at runtime.
 */
export interface PluginJournalLine {
  /** A role from the core account map, e.g. `workInProgress`. */
  accountRole?: string;
  /** Or an explicit code from this company's chart, e.g. `1106`. */
  accountCode?: string;
  debit?: string;
  credit?: string;
  description?: string;
}

export interface PluginJournalRequest {
  entryDate: string;
  description?: string;
  lines: PluginJournalLine[];
}

export interface PluginJournalResult {
  id: string;
  number: string;
  status: 'posted' | 'draft';
  /** True when the company's policy keeps the entry waiting for approval. */
  needsApproval: boolean;
  totalDebit: string;
  totalCredit: string;
}

export interface PluginCoreApi {
  postJournal: (request: PluginJournalRequest) => Promise<PluginJournalResult>;
}

@Injectable()
export class PluginCore {
  constructor(
    private readonly prisma: PrismaService,
    private readonly journals: JournalEntriesService,
    private readonly accounts: AccountMapService,
  ) {}

  /**
   * The operations [plugin] may call for [user]. Calling one it did not declare
   * refuses with the words the administrator can act on, rather than an
   * unexplained failure inside the add-on.
   */
  apiFor(plugin: InstalledPlugin, user: AuthUser): PluginCoreApi {
    const declared = new Set(plugin.manifest.coreCapabilities ?? []);
    return {
      postJournal: async (request) => {
        if (!declared.has('journal.post')) {
          throw new PluginFailure(
            403,
            `الإضافة «${plugin.id}» بتحاول تعمل قيد محاسبي من غير ما تعلن إنها محتاجة الصلاحية دي في ملف تعريفها. الإصلاح: اطلب من المورّد نسخة معدّلة، أو راجع ملف الإضافة.`,
          );
        }
        return this.postJournal(user, request);
      },
    };
  }

  private async postJournal(user: AuthUser, request: PluginJournalRequest): Promise<PluginJournalResult> {
    if (!user.isSuperAdmin && !(user.permissions ?? []).includes('accounting.journal.create')) {
      throw new PluginFailure(
        403,
        'الإضافة بتحاول تسجّل قيداً محاسبياً، وحسابك مش معاه صلاحية إنشاء القيود. الإصلاح: اطلب من مدير النظام منحك صلاحية إنشاء قيد محاسبي، أو راجع الإعدادات.',
      );
    }
    if (!user.branchId) {
      throw new PluginFailure(
        400,
        'حسابك مش مربوط بفرع، فمش ممكن يتسجل قيد محاسبي. الإصلاح: اربط حسابك بفرع من شاشة المستخدمين ثم أعد المحاولة.',
      );
    }
    const lines = Array.isArray(request?.lines) ? request.lines : [];
    if (lines.length < 2) {
      throw new PluginFailure(400, 'القيد المحاسبي لازم يكون فيه سطرين على الأقل.');
    }
    if (!request?.entryDate) {
      throw new PluginFailure(400, 'تاريخ القيد مطلوب.');
    }

    const roles = [...new Set(lines.map((line) => line.accountRole).filter((role): role is string => !!role))];
    const known = new Set<string>(Object.keys(ACCOUNT_CODES));
    for (const role of roles) {
      if (!known.has(role)) {
        throw new PluginFailure(
          400,
          `الإضافة طلبت حساباً بالدور «${role}» وهو مش من أدوار دليل الحسابات المعروفة. الإصلاح: استخدم دوراً معروفاً أو كود حساب صريح.`,
        );
      }
    }
    const resolved: Record<string, string> = roles.length
      ? await this.accounts.resolve(this.prisma as never, user.companyId, roles as AccountKey[])
      : {};

    const dto = {
      entryDate: request.entryDate,
      description: request.description,
      lines: await Promise.all(
        lines.map(async (line) => {
          let accountId: string | undefined;
          if (line.accountRole) accountId = resolved[line.accountRole];
          else if (line.accountCode) {
            const account = await this.prisma.account.findFirst({
              where: { companyId: user.companyId, code: line.accountCode, deletedAt: null },
              select: { id: true },
            });
            if (!account) {
              throw new PluginFailure(
                400,
                `الإضافة طلبت حساباً بالكود «${line.accountCode}» وهو مش موجود في دليل حسابات الشركة. الإصلاح: صحّح كود الحساب في الإضافة.`,
              );
            }
            accountId = account.id;
          }
          if (!accountId) {
            throw new PluginFailure(400, 'كل سطر في القيد لازم يحدد حساباً بدوره أو بكوده.');
          }
          return {
            accountId,
            debit: line.debit,
            credit: line.credit,
            description: line.description,
          };
        }),
      ),
    } as CreateJournalEntryDto;

    const created = await this.journals.create(user.companyId, user.branchId, user.userId, dto);
    // The entry exists as a draft the moment it is written, so a company that
    // requires approval keeps its rule: the add-on is told the truth about
    // what happened instead of the entry being forced through.
    try {
      const posted = await this.journals.post(user.companyId, user.userId, created.id);
      return {
        id: created.id,
        number: created.entryNumber,
        status: 'posted',
        needsApproval: false,
        totalDebit: posted.totalDebit,
        totalCredit: posted.totalCredit,
      };
    } catch (error) {
      const code = (error as { response?: { code?: string } })?.response?.code;
      if (code === 'JOURNAL_NEEDS_APPROVAL' || code === 'JOURNAL_SEPARATION') {
        return {
          id: created.id,
          number: created.entryNumber,
          status: 'draft',
          needsApproval: true,
          totalDebit: created.totalDebit,
          totalCredit: created.totalCredit,
        };
      }
      throw error;
    }
  }
}
