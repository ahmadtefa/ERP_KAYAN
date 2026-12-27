import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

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
  account('01010303', 'مخزون الإنتاج التام', 'ASSET'),
  account('01010101', 'النقدية بالصندوق', 'ASSET'),
  account('05020121', 'أعلاف المزرعة', 'EXPENSE'),
  account('05020122', 'أدوية ولقاحات', 'EXPENSE'),
  account('05020123', 'تقاوي وأسمدة', 'EXPENSE'),
  account('02030101', 'مصروفات مستحقة', 'LIABILITY'),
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

  it('sends a farm\'s seed and fertiliser cost to an expense, never to the goods inventory', () => {
    // A purchase debited to the inventory account with no stock document behind
    // it sits in stock forever and never reaches the profit statement, so the
    // column is an expense of the season.
    expect(ADDON_ACCOUNT_FIELDS.agriculture.seeds_account).toBe('seeds');
    const resolved = resolveAccountByRole('seeds', chart);
    expect(resolved?.code).toBe('05020123');
    expect(resolved?.type).toBe('EXPENSE');
    // A chart with no seed account leaves the box empty rather than falling back
    // to the inventory account.
    const withoutSeeds = chart.filter((account) => account.code !== '05020123');
    expect(resolveAccountByRole('seeds', withoutSeeds)).toBeNull();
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

  it('fills the dairy farm\'s eleven accounts from a chart that has them', () => {
    const fields = ADDON_ACCOUNT_FIELDS.dairy;
    // Ten the farm posts through, the account its expenses are paid from, and
    // the liability an accrued expense waits in.
    expect(Object.keys(fields)).toHaveLength(12);
    const empty = Object.entries(fields)
      .filter(([, role]) => resolveAccountByRole(role, chart) === null)
      .map(([column]) => column);
    expect(empty).toEqual([]);
  });

  it('leaves no add-on with account columns out of the seed list', () => {
    // The add-ons' own migrations say which columns they post through; a column
    // the seed list does not know is a box that stays empty after activation.
    const root = join(__dirname, '..', '..', '..', 'addons');
    const declared: Record<string, string[]> = {};
    for (const id of readdirSync(root, { withFileTypes: true })) {
      if (!id.isDirectory()) continue;
      const migrations = join(root, id.name, 'migrations');
      let files: string[] = [];
      try {
        files = readdirSync(migrations);
      } catch {
        continue;
      }
      const columns = new Set<string>();
      for (const file of files.filter((name) => name.endsWith('.sql'))) {
        const sql = readFileSync(join(migrations, file), 'utf8');
        // Only the add-on's own settings row counts. Reading every `*_account`
        // in the migration let `cost_account` - a column of a work centre, not
        // of settings - pass as a settings column, and activation then wrote to
        // a column the table does not have and answered 500 on a real install.
        const settingsBlocks = [
          ...sql.matchAll(/CREATE TABLE IF NOT EXISTS settings_all\s*\(([\s\S]*?)\n\);/g),
          ...sql.matchAll(/ALTER TABLE settings_all\s+ADD COLUMN IF NOT EXISTS ([a-z][a-z_]*_account)\b/g),
        ];
        for (const block of settingsBlocks) {
          for (const match of block[1].matchAll(/\b([a-z][a-z_]*_account)\b/g)) columns.add(match[1]);
        }
      }
      if (columns.size > 0) declared[id.name] = [...columns].sort();
    }
    expect(Object.keys(declared).sort()).toEqual(
      ['agriculture', 'dairy', 'manufacturing-pro'].sort(),
    );
    for (const [plugin, columns] of Object.entries(declared)) {
      const seeded = Object.keys(ADDON_ACCOUNT_FIELDS[plugin] ?? {}).sort();
      expect({ plugin, seeded }).toEqual({ plugin, seeded: columns });
    }
  });
});
