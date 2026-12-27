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
  | 'seeds'
  | 'revenue'
  | 'feed'
  | 'health'
  | 'production'
  | 'cash'
  | 'accrual';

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
  // What a farm sows and spreads: seed and fertiliser are used up by the season,
  // so they are an expense of it. They are not the goods inventory - a purchase
  // debited there would sit in stock with no document behind it and never reach
  // the profit statement.
  seeds: { codes: ['05020123'], names: ['تقاوي', 'أسمدة', 'بذور'], type: 'EXPENSE' },
  revenue: { codes: ['04010101'], names: ['المبيعات', 'الإيرادات'], type: 'REVENUE' },
  // A farm's own two expenses. The program's starter chart has neither, so the
  // role is found by name only - and a chart that has not opened them yet
  // leaves the box empty for the settings screen to show.
  feed: { codes: [], names: ['الأعلاف', 'العلف', 'التغذية'], type: 'EXPENSE' },
  health: { codes: [], names: ['الأدوية', 'البيطري', 'التحصينات'], type: 'EXPENSE' },
  // Finished goods: what a production's cost lands in before a sale moves it on.
  production: { codes: ['01010303'], names: ['الإنتاج التام'], type: 'ASSET' },
  // What an operating expense is paid from: the cash box or the bank.
  cash: { codes: ['01010101', '01010102'], names: ['النقدية', 'الصندوق', 'البنك'], type: 'ASSET' },
  // A cost the farm has used up but not yet paid: it waits here until the
  // payment voucher closes it. The starter chart has none, so it is found by
  // name, and a chart without one leaves the box for the settings screen.
  accrual: { codes: [], names: ['مصروفات مستحقة', 'مستحقة الدفع', 'الدائنون'], type: 'LIABILITY' },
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
    seeds_account: 'seeds',
    other_account: 'otherExpense',
    cash_account: 'cash',
    accrual_account: 'accrual',
  },
  // Two columns, not three: `cost_account` belongs to a work centre, not to the
  // add-on's settings row, and seeding a column the table does not have made
  // activation answer 500 on a real installation.
  'manufacturing-pro': {
    labor_account: 'labor',
    overhead_account: 'otherExpense',
  },
  // The dairy farm's ten, in the order its settings screen lists them.
  dairy: {
    inventory_account: 'inventory',
    cogs_account: 'cogs',
    labor_account: 'labor',
    utilities_account: 'utilities',
    feed_account: 'feed',
    health_account: 'health',
    maintenance_account: 'maintenance',
    other_expense_account: 'otherExpense',
    revenue_account: 'revenue',
    production_account: 'production',
    cash_account: 'cash',
    accrual_account: 'accrual',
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
