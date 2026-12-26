import { ConflictException, Logger } from '@nestjs/common';

/**
 * The accounts an add-on posts to, filled in when it is switched on.
 *
 * An add-on keeps its own settings row, and the posting accounts in it started
 * life empty: the customer activated an add-on, opened its settings screen, and
 * found five boxes reading «غير محدد» with no idea which account to type. The
 * transfer then either refused to post or posted nothing, and the add-on looked
 * broken. The add-on cannot know a company's chart of accounts; the program can.
 *
 * So activation fills the row from the company's own chart, by role - never by a
 * hard-coded account id, which would be wrong in the next company. It writes
 * only what is still empty: a company that has already tuned its accounts keeps
 * them, and the screen stays the place to change them later.
 */
export type AccountRole =
  | 'inventory'
  | 'cogs'
  | 'labor'
  | 'utilities'
  | 'maintenance'
  | 'otherExpense'
  | 'revenue';

interface RoleRule {
  /// Codes tried first, in order: the program's own eight-digit chart.
  codes: string[];
  /// A name fragment that identifies the account in a chart that uses other codes.
  names: string[];
  /// The type an account of this role must have when it has to be created.
  type: 'ASSET' | 'LIABILITY' | 'EQUITY' | 'REVENUE' | 'EXPENSE';
}

const ROLES: Record<AccountRole, RoleRule> = {
  inventory: { codes: ['01010301', '010103'], names: ['المخزون', 'مخزون'], type: 'ASSET' },
  cogs: { codes: ['05010101'], names: ['تكلفة المبيعات', 'تكلفة البضاعة'], type: 'EXPENSE' },
  labor: { codes: ['05020101'], names: ['الرواتب', 'الأجور', 'العمالة'], type: 'EXPENSE' },
  utilities: { codes: ['05020107', '05020106'], names: ['المياه', 'الكهرباء', 'المرافق'], type: 'EXPENSE' },
  maintenance: { codes: ['05020111'], names: ['الصيانة'], type: 'EXPENSE' },
  otherExpense: { codes: ['05020114'], names: ['متنوعة', 'أخرى'], type: 'EXPENSE' },
  revenue: { codes: ['04010101'], names: ['المبيعات', 'الإيرادات'], type: 'REVENUE' },
};

export interface ChartAccount {
  id: string;
  code: string;
  nameAr: string;
  type: string;
  isPostable: boolean;
}

/// A name with the Arabic article dropped, so «إيرادات الورشة» answers to the
/// revenue role the same way «الإيرادات» does: a chart that writes the name
/// without the article is still the same account.
const bare = (name: string): string => name.trim().replace(/^ال/, '');

/// Picks the account a role means in this company's chart, or null.
export function resolveAccountByRole(
  role: AccountRole,
  accounts: ChartAccount[],
): ChartAccount | null {
  const rule = ROLES[role];
  const postable = accounts.filter((account) => account.isPostable);
  for (const code of rule.codes) {
    const exact = postable.find((account) => account.code === code);
    if (exact) return exact;
  }
  for (const fragment of rule.names) {
    const named = postable.find(
      (account) =>
        account.type === rule.type && bare(account.nameAr).includes(bare(fragment)),
    );
    if (named) return named;
  }
  return null;
}

/// Which settings column of which add-on holds which role.
export const ADDON_ACCOUNT_FIELDS: Record<string, Record<string, AccountRole>> = {
  agriculture: {
    labor_account: 'labor',
    water_account: 'utilities',
    equipment_account: 'maintenance',
    seeds_account: 'inventory',
    other_account: 'otherExpense',
  },
  'manufacturing-pro': {
    labor_account: 'labor',
    overhead_account: 'otherExpense',
  },
};

export const logger = new Logger('PluginSettings');

/// Thrown when a role the add-on needs has no account in this company's chart.
export function missingAccount(pluginNameAr: string, roles: AccountRole[]): ConflictException {
  const names = roles.map((role) => {
    const rule = ROLES[role];
    return `${rule.names[0]} (${rule.codes[0] ?? rule.type})`;
  });
  return new ConflictException({
    code: 'ADDON_ACCOUNT_MISSING',
    message:
      `الإضافة «${pluginNameAr}» محتاجة حسابات مش موجودة في دليل حسابات الشركة: ${names.join('، ')}. ` +
      'البرنامج مش بيسيب الترحيل بإعداد فاضي: أضف الحسابات دي في دليل الحسابات (أو صحّح أسماءها) وبعدها فعّل الإضافة تاني. / ' +
      `The add-on "${pluginNameAr}" posts to accounts this company's chart does not have: ${names.join(', ')}. ` +
      'Add them to the chart of accounts, then activate the add-on again.',
  });
}

export { ROLES };
