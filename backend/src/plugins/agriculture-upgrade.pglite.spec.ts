import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { PGlite } from '@electric-sql/pglite';

/**
 * The agriculture add-on's upgrade path and its data, on a real PostgreSQL engine.
 *
 * Two things are proved here, and both need a database of their own: that an
 * installation already running 1.2.0 with its own data upgrades without a single
 * figure moving, and that a backup of that data restores into a database that
 * still reads the same.
 *
 * They live in their own file because each case opens a second database beside
 * the first, and one process holding all of them at once is more memory than the
 * job needs.
 */
const addonDir = join(__dirname, '..', '..', '..', 'addons', 'agriculture');
const COMPANY_A = '11111111-1111-4111-8111-111111111111';
const WHEAT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const migrationsOf = (manifest: { migrations: string[] }) =>
  [...manifest.migrations].sort().map((name) => readFileSync(join(addonDir, 'migrations', name), 'utf8'));

function migrations(): string[] {
  const manifest = JSON.parse(readFileSync(join(addonDir, 'manifest.json'), 'utf8')) as { migrations: string[] };
  return migrationsOf(manifest);
}

describe('the agriculture add-on on an installation that already has data', () => {
  it('upgrades an installed 1.2.0 with its own data: the old cycles take the land area, and cost and harvest stay as they were', async () => {
    const old = new PGlite();
    try {
      await old.exec('CREATE SCHEMA plugin_agriculture');
      await old.exec('SET search_path TO plugin_agriculture, public');
      await old.exec(`SET kayan.company_id = '${COMPANY_A}'`);
      // Exactly the two migrations a 1.2.0 installation has.
      for (const migration of ['0001_init.sql', '0002_harvest_cost.sql']) {
        await old.exec(readFileSync(join(addonDir, 'migrations', migration), 'utf8'));
      }
      await old.exec(
        `INSERT INTO lands_all (company_id, name_ar, area, area_unit) VALUES ('${COMPANY_A}', 'أرض قديمة', 8, 'فدان')`,
      );
      await old.exec(
        `INSERT INTO cycles_all (company_id, number, land_id, land_name, crop_item_id, crop_name,
                                 planted_on, total_cost, harvested_qty, unit_cost)
         SELECT '${COMPANY_A}', 'AG-000001', id, 'أرض قديمة', '${WHEAT}', 'قمح',
                '2026-01-01', 6000, 300, 20
           FROM lands_all`,
      );
      // A labour expense the way 1.2.0 records it: no type of labour, and no
      // harvest behind it.
      await old.exec(
        `INSERT INTO cycle_expenses_all (company_id, cycle_id, kind, description, amount, expense_date)
         SELECT '${COMPANY_A}', id, 'LABOR', 'عمالة قديمة', 900, '2026-02-01' FROM cycles_all`,
      );
      const before = (await old.query(
        `SELECT total_cost::text AS cost, harvested_qty::text AS qty, unit_cost::text AS unit FROM cycles`,
      )) as { rows: Record<string, string>[] };

      // The upgrade, all three migrations in the order an installation applies them.
      for (const migration of migrations().filter((_, index) => index > 1)) {
        await old.exec(migration);
      }

      const after = await old.query(
        `SELECT planted_area::text AS area, planted_area_unit AS unit,
                total_cost::text AS cost, harvested_qty::text AS qty, unit_cost::text AS unit_cost
           FROM cycles`,
      );
      expect(after.rows[0]).toEqual({
        area: '8.0000',
        unit: 'فدان',
        cost: before.rows[0].cost,
        qty: before.rows[0].qty,
        unit_cost: before.rows[0].unit,
      });
      // Running it twice changes nothing: an upgrade that is repeated must not
      // overwrite an area somebody typed after it.
      await old.exec(`UPDATE cycles_all SET planted_area = 2, planted_area_unit = 'قيراط'`);
      await old.exec(readFileSync(join(addonDir, 'migrations', '0003_planted_area.sql'), 'utf8'));
      const again = await old.query(`SELECT planted_area::text AS area, planted_area_unit AS unit FROM cycles`);
      expect(again.rows[0]).toEqual({ area: '2.0000', unit: 'قيراط' });

      // The old labour expense is untouched: no type of labour to name, no
      // harvest to point at, and the labour report files it under «بدون نوع»
      // instead of dropping it or failing.
      const labour = await old.query(
        `SELECT COALESCE(labor_kind, 'بدون نوع') AS kind, harvest_id, amount::text AS amount
           FROM cycle_expenses
          WHERE kind = 'LABOR'`,
      );
      expect(labour.rows[0]).toEqual({ kind: 'بدون نوع', harvest_id: null, amount: '900.0000' });
      const reported = await old.query(
        `SELECT COALESCE(e.labor_kind, 'بدون نوع') AS kind, SUM(e.amount)::numeric(19, 4)::text AS amount
           FROM cycle_expenses e
           JOIN cycles c ON c.id = e.cycle_id AND c.company_id = e.company_id
          WHERE e.company_id = '${COMPANY_A}' AND e.kind = 'LABOR'
          GROUP BY COALESCE(e.labor_kind, 'بدون نوع')`,
      );
      expect(reported.rows[0]).toEqual({ kind: 'بدون نوع', amount: '900.0000' });
    } finally {
      await old.close();
    }
  }, 60_000);

  it('upgrades an installed 1.3.0 - the version the farm runs today - without moving a figure', async () => {
    const old = new PGlite();
    try {
      await old.exec('CREATE SCHEMA plugin_agriculture');
      await old.exec('SET search_path TO plugin_agriculture, public');
      await old.exec(`SET kayan.company_id = '${COMPANY_A}'`);
      // The five migrations a 1.3.0 installation has.
      const all = migrations();
      for (const sql of all.slice(0, 5)) {
        await old.exec(sql);
      }
      await old.exec(
        `INSERT INTO lands_all (company_id, name_ar, area, area_unit) VALUES ('${COMPANY_A}', 'أرض ١.٣', 10, 'فدان')`,
      );
      await old.exec(
        `INSERT INTO cycles_all (company_id, number, land_id, land_name, crop_item_id, crop_name, planted_on,
                                 planted_area, planted_area_unit, harvested_qty, total_cost, unit_cost)
         SELECT '${COMPANY_A}', 'AG-000001', id, 'أرض ١.٣', '${WHEAT}', 'قمح', '2026-11-01',
                4, 'فدان', 400, 6000, 15
           FROM lands_all`,
      );
      await old.exec(
        `INSERT INTO cycle_expenses_all (company_id, cycle_id, kind, labor_kind, description, amount, expense_date)
         SELECT '${COMPANY_A}', id, 'LABOR', 'حصاد', 'عمالة حصاد', 2000, '2027-03-01' FROM cycles_all`,
      );
      await old.exec(
        `INSERT INTO cycle_harvests_all (company_id, cycle_id, item_id, item_name, quantity, harvest_date)
         SELECT '${COMPANY_A}', id, '${WHEAT}', 'قمح', 400, '2027-03-01' FROM cycles_all`,
      );
      const before = (await old.query(
        `SELECT number, planted_area::text AS area, planted_area_unit AS unit, harvested_qty::text AS qty,
                total_cost::text AS cost, unit_cost::text AS unit_cost FROM cycles`,
      )) as { rows: Record<string, string>[] };

      // The two migrations 1.4.0 adds.
      for (const sql of all.slice(5)) {
        await old.exec(sql);
      }

      const after = (await old.query(
        `SELECT number, planted_area::text AS area, planted_area_unit AS unit, harvested_qty::text AS qty,
                total_cost::text AS cost, unit_cost::text AS unit_cost,
                supplies_cost::text AS supplies FROM cycles`,
      )) as { rows: Record<string, string>[] };
      expect(after.rows[0]).toEqual({ ...before.rows[0], supplies: '0.0000' });

      // The new tables are there and empty: the upgrade adds room, it does not
      // invent a supply or a rent the farm never recorded.
      const supplies = (await old.query('SELECT count(*)::int AS n FROM cycle_supplies')) as { rows: { n: number }[] };
      const rents = (await old.query('SELECT count(*)::int AS n FROM land_rents')) as { rows: { n: number }[] };
      const moves = (await old.query('SELECT count(*)::int AS n FROM cycle_supply_moves')) as { rows: { n: number }[] };
      expect([supplies.rows[0].n, rents.rows[0].n, moves.rows[0].n]).toEqual([0, 0, 0]);
    } finally {
      await old.close();
    }
  }, 60_000);

  it('upgrades an installed 1.4.0 with its own five labour types: the figures stay, the settings arrive at their defaults', async () => {
    const old = new PGlite();
    try {
      await old.exec('CREATE SCHEMA plugin_agriculture');
      await old.exec('SET search_path TO plugin_agriculture, public');
      await old.exec(`SET kayan.company_id = '${COMPANY_A}'`);
      // The seven migrations a 1.4.0 installation has.
      const all = migrations();
      for (const sql of all.slice(0, 7)) {
        await old.exec(sql);
      }
      // A farm that has been running: a land, a cycle, a labour expense with one of
      // the five types 1.4.0 seeded, a rent and a supply that left the store.
      await old.exec(
        `INSERT INTO lands_all (company_id, name_ar, area, area_unit) VALUES ('${COMPANY_A}', 'أرض ١.٤', 10, 'فدان')`,
      );
      await old.exec(
        `INSERT INTO cycles_all (company_id, number, land_id, land_name, crop_item_id, crop_name, planted_on,
                                 planted_area, planted_area_unit, harvested_qty, total_cost, unit_cost)
         SELECT '${COMPANY_A}', 'AG-000001', id, 'أرض ١.٤', '${WHEAT}', 'قمح', '2026-11-01',
                4, 'فدان', 400, 6000, 15
           FROM lands_all`,
      );
      await old.exec(
        `INSERT INTO cycle_expenses_all (company_id, cycle_id, kind, labor_kind, description, amount, expense_date)
         SELECT '${COMPANY_A}', id, 'LABOR', 'نقل', 'نقل محصول', 750, '2027-03-01' FROM cycles_all`,
      );
      await old.exec(
        `INSERT INTO labor_kinds_all (company_id, name_ar, sort_order, is_active)
         VALUES ('${COMPANY_A}', 'زراعة', 10, true), ('${COMPANY_A}', 'حصاد', 20, true),
                ('${COMPANY_A}', 'ري', 30, true), ('${COMPANY_A}', 'نقل', 40, true),
                ('${COMPANY_A}', 'أخرى', 50, true)`,
      );
      // A farm that had opened the add-on's settings before 1.4.2 and told it where
      // harvest cost goes.
      await old.exec(
        `INSERT INTO settings_all (company_id, harvest_at_cost, labor_account, water_account)
         VALUES ('${COMPANY_A}', true, '5210', '5220')`,
      );
      const before = (await old.query(
        `SELECT number, planted_area::text AS area, harvested_qty::text AS qty,
                total_cost::text AS cost, unit_cost::text AS unit_cost FROM cycles`,
      )) as { rows: Record<string, string>[] };
      const expensesBefore = (await old.query(
        `SELECT kind, labor_kind AS "laborKind", amount::text AS amount FROM cycle_expenses ORDER BY amount`,
      )) as { rows: Record<string, string>[] };

      // The one migration 1.4.2 adds.
      for (const sql of all.slice(7)) {
        await old.exec(sql);
      }

      const after = (await old.query(
        `SELECT number, planted_area::text AS area, harvested_qty::text AS qty,
                total_cost::text AS cost, unit_cost::text AS unit_cost FROM cycles`,
      )) as { rows: Record<string, string>[] };
      expect(after.rows).toEqual(before.rows);
      const expensesAfter = (await old.query(
        `SELECT kind, labor_kind AS "laborKind", amount::text AS amount FROM cycle_expenses ORDER BY amount`,
      )) as { rows: Record<string, string>[] };
      // The expense keeps the type it was written with, old list and all.
      expect(expensesAfter.rows).toEqual(expensesBefore.rows);
      expect(expensesAfter.rows[0].laborKind).toBe('نقل');

      // The five types the farm already had are still the five it has.
      const kinds = (await old.query(
        `SELECT name_ar AS "nameAr" FROM labor_kinds ORDER BY sort_order`,
      )) as { rows: { nameAr: string }[] };
      expect(kinds.rows.map((row) => row.nameAr)).toEqual(['زراعة', 'حصاد', 'ري', 'نقل', 'أخرى']);

      // The new settings are there, and every one of them is the value the add-on
      // already behaved with: nothing the farm looks at changes by upgrading.
      const settings = (await old.query(
        `SELECT harvest_at_cost AS "atCost", labor_account AS "laborAccount",
                water_account AS "waterAccount", area_unit AS "areaUnit",
                default_warehouse AS "defaultWarehouse", rent_method AS "rentMethod",
                overhead_monthly::text AS monthly, overhead_percent::text AS percent,
                report_period AS "period", harvest_alert_days AS "alertDays"
           FROM settings_all`,
      )) as { rows: Record<string, unknown>[] };
      expect(settings.rows).toEqual([
        {
          atCost: true,
          laborAccount: '5210',
          waterAccount: '5220',
          areaUnit: 'فدان',
          defaultWarehouse: null,
          rentMethod: 'AREA_DAYS',
          monthly: '0.0000',
          percent: '0.0000',
          period: 'ALL',
          alertDays: 0,
        },
      ]);
    } finally {
      await old.close();
    }
  }, 60_000);

  it('upgrades an installed 1.4.1 with the four labour types: the figures stay and the settings arrive at their defaults', async () => {
    const old = new PGlite();
    try {
      await old.exec('CREATE SCHEMA plugin_agriculture');
      await old.exec('SET search_path TO plugin_agriculture, public');
      await old.exec(`SET kayan.company_id = '${COMPANY_A}'`);
      // 1.4.1 added no migration: its schema is 1.4.0's seven.
      const all = migrations();
      for (const sql of all.slice(0, 7)) {
        await old.exec(sql);
      }
      await old.exec(
        `INSERT INTO lands_all (company_id, name_ar, area, area_unit) VALUES ('${COMPANY_A}', 'أرض ١.٤.١', 6, 'فدان')`,
      );
      await old.exec(
        `INSERT INTO cycles_all (company_id, number, land_id, land_name, crop_item_id, crop_name, planted_on,
                                 planted_area, planted_area_unit, harvested_qty, total_cost, unit_cost)
         SELECT '${COMPANY_A}', 'AG-000001', id, 'أرض ١.٤.١', '${WHEAT}', 'قمح', '2026-11-15',
                3, 'فدان', 120, 1800, 15
           FROM lands_all`,
      );
      await old.exec(
        `INSERT INTO labor_kinds_all (company_id, name_ar, sort_order, is_active)
         VALUES ('${COMPANY_A}', 'زراعة', 10, true), ('${COMPANY_A}', 'عزيق', 20, true),
                ('${COMPANY_A}', 'حصاد', 30, true), ('${COMPANY_A}', 'أخرى', 40, true)`,
      );
      await old.exec(
        `INSERT INTO cycle_expenses_all (company_id, cycle_id, kind, labor_kind, description, amount, expense_date)
         SELECT '${COMPANY_A}', id, 'LABOR', 'عزيق', 'عزيق أول', 600, '2027-01-10' FROM cycles_all`,
      );
      await old.exec(
        `INSERT INTO settings_all (company_id, harvest_at_cost, labor_account) VALUES ('${COMPANY_A}', false, '5210')`,
      );
      const before = (await old.query(
        `SELECT number, planted_area::text AS area, total_cost::text AS cost, unit_cost::text AS unit_cost FROM cycles`,
      )) as { rows: Record<string, string>[] };

      for (const sql of all.slice(7)) {
        await old.exec(sql);
      }

      const after = (await old.query(
        `SELECT number, planted_area::text AS area, total_cost::text AS cost, unit_cost::text AS unit_cost FROM cycles`,
      )) as { rows: Record<string, string>[] };
      expect(after.rows).toEqual(before.rows);
      const kinds = (await old.query(`SELECT name_ar AS "nameAr" FROM labor_kinds ORDER BY sort_order`)) as {
        rows: { nameAr: string }[];
      };
      expect(kinds.rows.map((row) => row.nameAr)).toEqual(['زراعة', 'عزيق', 'حصاد', 'أخرى']);
      const expense = (await old.query(`SELECT labor_kind AS "laborKind", amount::text AS amount FROM cycle_expenses`)) as {
        rows: { laborKind: string; amount: string }[];
      };
      expect(expense.rows).toEqual([{ laborKind: 'عزيق', amount: '600.0000' }]);
      const settings = (await old.query(
        `SELECT harvest_at_cost AS "atCost", labor_account AS "laborAccount",
                area_unit AS "areaUnit", default_warehouse AS "defaultWarehouse",
                rent_method AS "rentMethod", overhead_monthly::text AS monthly,
                overhead_percent::text AS percent, report_period AS "period",
                harvest_alert_days AS "alertDays"
           FROM settings_all`,
      )) as { rows: Record<string, unknown>[] };
      expect(settings.rows).toEqual([
        {
          atCost: false,
          laborAccount: '5210',
          areaUnit: 'فدان',
          defaultWarehouse: null,
          rentMethod: 'AREA_DAYS',
          monthly: '0.0000',
          percent: '0.0000',
          period: 'ALL',
          alertDays: 0,
        },
      ]);
    } finally {
      await old.close();
    }
  }, 60_000);

  it('keeps the planted area, the labour type and the harvest cost through a backup and a restore', async () => {
    const source = new PGlite();
    let restored: PGlite | null = null;
    try {
      await source.exec('CREATE SCHEMA plugin_agriculture');
      await source.exec('SET search_path TO plugin_agriculture, public');
      await source.exec(`SET kayan.company_id = '${COMPANY_A}'`);
      for (const sql of migrations()) {
        await source.exec(sql);
      }
      await source.exec(
        `INSERT INTO lands_all (company_id, name_ar, area, area_unit) VALUES ('${COMPANY_A}', 'أرض النسخة', 12, 'فدان')`,
      );
      await source.exec(
        `INSERT INTO cycles_all (company_id, number, land_id, land_name, crop_item_id, crop_name,
                                 planted_on, planted_area, planted_area_unit)
         SELECT '${COMPANY_A}', 'AG-000001', id, 'أرض النسخة', '${WHEAT}', 'قمح',
                '2026-10-01', 3.5, 'هكتار'
           FROM lands_all`,
      );
      await source.exec(
        `INSERT INTO cycle_harvests_all (company_id, cycle_id, item_id, item_name, quantity, harvest_date)
         SELECT '${COMPANY_A}', id, '${WHEAT}', 'قمح', 40, '2027-02-01' FROM cycles_all`,
      );
      await source.exec(
        `INSERT INTO cycle_expenses_all (company_id, cycle_id, kind, labor_kind, description, amount, expense_date, harvest_id)
         SELECT '${COMPANY_A}', c.id, 'LABOR', 'حصاد', 'عمالة حصاد AG-000001', 500, '2027-02-01', h.id
           FROM cycles_all c JOIN cycle_harvests_all h ON h.cycle_id = c.id`,
      );
      const before = (await source.query(
        `SELECT number, planted_area::text AS area, planted_area_unit AS unit FROM cycles`,
      )) as { rows: Record<string, string>[] };

      // The backup, and the restore into a database that has never seen this data.
      const dump = await source.dumpDataDir();
      restored = new PGlite({ loadDataDir: dump });
      await restored.exec('SET search_path TO plugin_agriculture, public');
      await restored.exec(`SET kayan.company_id = '${COMPANY_A}'`);

      const cycles = (await restored.query(
        `SELECT number, planted_area::text AS area, planted_area_unit AS unit FROM cycles`,
      )) as { rows: Record<string, string>[] };
      expect(cycles.rows).toEqual(before.rows);

      const expenses = (await restored.query(
        `SELECT kind, labor_kind, amount::text AS amount FROM cycle_expenses`,
      )) as { rows: Record<string, string>[] };
      expect(expenses.rows).toEqual([{ kind: 'LABOR', labor_kind: 'حصاد', amount: '500.0000' }]);

      const kinds = (await restored.query('SELECT count(*)::int AS n FROM labor_kinds')) as { rows: { n: number }[] };
      expect(kinds.rows[0].n).toBe(0);
    } finally {
      if (restored) await restored.close();
      await source.close();
    }
  }, 60_000);
});
