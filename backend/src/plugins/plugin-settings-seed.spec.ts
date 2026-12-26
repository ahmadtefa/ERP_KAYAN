import {
  ADDON_ACCOUNT_FIELDS,
  ChartAccount,
  ROLES,
  missingAccount,
  resolveAccountByRole,
} from './plugin-settings-seed';

const account = (
  code: string,
  nameAr: string,
  type: string,
  isPostable = true,
): ChartAccount => ({ id: `id-${code}`, code, nameAr, type, isPostable });

/** A chart shaped like the program's own: eight-digit codes, Arabic names. */
const chart: ChartAccount[] = [
  account('01010301', 'المخزون - مستودع رئيسي', 'ASSET'),
  account('05010101', 'تكلفة المبيعات', 'EXPENSE'),
  account('05020101', 'الرواتب والأجور', 'EXPENSE'),
  account('05020107', 'المياه', 'EXPENSE'),
  account('05020111', 'الصيانة والإصلاحات', 'EXPENSE'),
  account('05020114', 'مصروفات متنوعة', 'EXPENSE'),
  account('04010101', 'المبيعات', 'REVENUE'),
  // A heading account: it appears in the chart but nothing may post to it.
  account('0101', 'الأصول المتداولة', 'ASSET', false),
];

describe('the accounts an add-on posts to', () => {
  it('takes the program\'s own code when the chart has it', () => {
    expect(resolveAccountByRole('inventory', chart)?.code).toBe('01010301');
    expect(resolveAccountByRole('revenue', chart)?.code).toBe('04010101');
  });

  it('finds the account by its name in a chart that numbers differently', () => {
    const custom = [
      account('1100', 'مخزون قطع الغيار', 'ASSET'),
      account('4100', 'إيرادات الورشة', 'REVENUE'),
    ];
    expect(resolveAccountByRole('inventory', custom)?.code).toBe('1100');
    expect(resolveAccountByRole('revenue', custom)?.code).toBe('4100');
  });

  it('never posts to a heading account, even when its name matches', () => {
    const headingsOnly = [account('0101', 'المخزون', 'ASSET', false)];
    expect(resolveAccountByRole('inventory', headingsOnly)).toBeNull();
  });

  it('does not take an account of the wrong type for the role', () => {
    // «المبيعات» is a revenue account; it must not answer for the cost of sales.
    const wrong = [account('04010101', 'المبيعات', 'REVENUE')];
    expect(resolveAccountByRole('cogs', wrong)).toBeNull();
  });

  it('names every missing account, with its code, when the chart cannot serve', () => {
    const error = missingAccount('الزراعة', ['labor', 'utilities']);
    const body = error.getResponse() as { code: string; message: string };
    expect(body.code).toBe('ADDON_ACCOUNT_MISSING');
    expect(body.message).toContain('الزراعة');
    expect(body.message).toContain(ROLES.labor.codes[0]);
    expect(body.message).toContain(ROLES.utilities.codes[0]);
    expect(body.message).toContain('دليل الحسابات');
  });

  it('maps every add-on column to a role that exists', () => {
    for (const [plugin, fields] of Object.entries(ADDON_ACCOUNT_FIELDS)) {
      for (const [column, role] of Object.entries(fields)) {
        expect(Object.keys(ROLES)).toContain(role);
        expect(column).toMatch(/_account$/);
        expect(plugin.length).toBeGreaterThan(0);
      }
    }
  });

  it('fills every agriculture column from a chart shaped like the program\'s own', () => {
    const fields = ADDON_ACCOUNT_FIELDS.agriculture;
    const filled = Object.entries(fields).map(([column, role]) => [
      column,
      resolveAccountByRole(role, chart)?.code ?? null,
    ]);
    // No column of the agriculture add-on is left empty on a complete chart.
    expect(filled.every(([, code]) => code !== null)).toBe(true);
  });
});
