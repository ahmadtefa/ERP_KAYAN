import { PGlite } from '@electric-sql/pglite';

import {
  countRawRows,
  deleteRawRows,
  discoverRawPlan,
  insertRawRows,
  readRawRows,
} from './backup-raw-tables';

/**
 * Add-on data in a company's backup, on a real PostgreSQL engine.
 *
 * An add-on keeps its rows in its own schema (`plugin_<id>`), which is why the
 * company backup used to leave them behind: it only looked at the public schema.
 * These cases build the two schemas the way the program and an add-on build
 * them, put two companies' rows in, and prove the export selects one company's
 * rows, the clear removes only those, and the write puts them back - with the
 * other company's rows untouched at every step.
 */
const COMPANY_A = '11111111-1111-4111-8111-111111111111';
const COMPANY_B = '22222222-2222-4222-8222-222222222222';

function adapter(db: PGlite) {
  return {
    $queryRawUnsafe: async (text: string, ...values: unknown[]) => {
      const result = await db.query(text, values);
      return result.rows as unknown[];
    },
    $executeRawUnsafe: async (text: string, ...values: unknown[]) => {
      const result = await db.query(text, values);
      return result.affectedRows ?? 0;
    },
  };
}

describe('an add-on table in a company backup, on a real database', () => {
  let db: PGlite;
  let client: ReturnType<typeof adapter>;

  beforeAll(async () => {
    db = new PGlite();
    await db.exec('CREATE SCHEMA plugin_agriculture');
    await db.exec('CREATE SCHEMA plugin_manufacturing');
    await db.exec(`
      CREATE TABLE public.companies (id uuid PRIMARY KEY);
      CREATE TABLE public.widgets (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "companyId" uuid NOT NULL,
        name text
      );
      -- The shape an add-on's schema has: base tables with company_id, and a
      -- view of the same name that the add-on itself queries.
      CREATE TABLE plugin_agriculture.lands_all (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        company_id uuid NOT NULL,
        name_ar text NOT NULL,
        area numeric(18, 4) NOT NULL
      );
      CREATE VIEW plugin_agriculture.lands AS
        SELECT * FROM plugin_agriculture.lands_all WHERE company_id = current_setting('kayan.company_id')::uuid;
      CREATE TABLE plugin_agriculture.cycles_all (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        company_id uuid NOT NULL,
        land_id uuid NOT NULL REFERENCES plugin_agriculture.lands_all (id),
        number text NOT NULL
      );
      -- A second add-on with a table of the same name: the backup must not
      -- confuse the two.
      CREATE TABLE plugin_manufacturing.number_series_all (
        company_id uuid NOT NULL,
        name text NOT NULL,
        last_value bigint NOT NULL DEFAULT 0,
        PRIMARY KEY (company_id, name)
      );
      INSERT INTO public.companies (id) VALUES ('${COMPANY_A}'), ('${COMPANY_B}');
      INSERT INTO public.widgets ("companyId", name) VALUES ('${COMPANY_A}', 'A widget'), ('${COMPANY_B}', 'B widget');
      INSERT INTO plugin_agriculture.lands_all (company_id, name_ar, area)
        VALUES ('${COMPANY_A}', 'أرض أ', 12), ('${COMPANY_B}', 'أرض ب', 3);
      INSERT INTO plugin_agriculture.cycles_all (company_id, land_id, number)
        SELECT company_id, id, 'AG-000001' FROM plugin_agriculture.lands_all;
      INSERT INTO plugin_manufacturing.number_series_all (company_id, name, last_value)
        VALUES ('${COMPANY_A}', 'production', 4), ('${COMPANY_B}', 'production', 1);
    `);
    await db.exec('SET search_path TO public');
    client = adapter(db);
  }, 120_000);

  afterAll(async () => {
    await db.close();
  });

  it('finds the add-on tables by their schema, and the company column they use', async () => {
    const { plan, skipped } = await discoverRawPlan(client as never);
    const names = plan.map((entry) => entry.table);

    expect(names).toContain('plugin_agriculture.lands_all');
    expect(names).toContain('plugin_agriculture.cycles_all');
    expect(names).toContain('plugin_manufacturing.number_series_all');
    expect(names).toContain('widgets');
    // The add-on's view is not a table: it is not exported, its rows are.
    expect(names).not.toContain('plugin_agriculture.lands');
    expect(skipped).toEqual([]);

    const lands = plan.find((entry) => entry.table === 'plugin_agriculture.lands_all');
    expect(lands?.companyColumn).toBe('company_id');
    expect(lands?.where).toContain('"company_id"');
    // The program's own table keeps its own column name.
    expect(plan.find((entry) => entry.table === 'widgets')?.companyColumn).toBe('companyId');
  });

  it('exports, clears and writes back one company\'s add-on rows without touching the other', async () => {
    const { plan } = await discoverRawPlan(client as never);
    const lands = plan.find((entry) => entry.table === 'plugin_agriculture.lands_all')!;
    const cycles = plan.find((entry) => entry.table === 'plugin_agriculture.cycles_all')!;
    const series = plan.find((entry) => entry.table === 'plugin_manufacturing.number_series_all')!;

    const exportedLands = await readRawRows(client as never, lands, COMPANY_A);
    const exportedCycles = await readRawRows(client as never, cycles, COMPANY_A);
    expect(exportedLands).toHaveLength(1);
    expect(exportedLands[0].name_ar).toBe('أرض أ');
    expect(exportedCycles).toHaveLength(1);
    expect(exportedCycles[0].number).toBe('AG-000001');
    // Numbers survive the JSON trip as text, so money and counters do not round.
    expect((await readRawRows(client as never, series, COMPANY_A))[0].last_value).toBe('4');

    // Clearing the company's own rows leaves the other company's alone. The
    // restore clears children first, in the reverse of the write order, so a
    // foreign key never points at a row that is already gone.
    expect(await countRawRows(client as never, lands, COMPANY_A)).toBe(1);
    await deleteRawRows(client as never, cycles, COMPANY_A);
    await deleteRawRows(client as never, lands, COMPANY_A);
    expect(await countRawRows(client as never, lands, COMPANY_A)).toBe(0);
    expect(await countRawRows(client as never, lands, COMPANY_B)).toBe(1);

    // Writing them back restores exactly what was exported.
    const written = await insertRawRows(client as never, lands.table, exportedLands);
    expect(written).toBe(1);
    await insertRawRows(client as never, cycles.table, exportedCycles);
    const restored = await readRawRows(client as never, lands, COMPANY_A);
    expect(restored).toEqual(exportedLands);

    // The other company's rows are still its own, untouched by any of it.
    const b = await readRawRows(client as never, lands, COMPANY_B);
    expect(b).toHaveLength(1);
    expect(b[0].name_ar).toBe('أرض ب');
  });

  it('restores a child table after its parent, so the foreign key holds', async () => {
    const { plan } = await discoverRawPlan(client as never);
    const order = plan.map((entry) => entry.table);
    // Parents come first: a child written before its parent would break the key.
    expect(order.indexOf('plugin_agriculture.lands_all')).toBeLessThan(
      order.indexOf('plugin_agriculture.cycles_all'),
    );
  });
});
