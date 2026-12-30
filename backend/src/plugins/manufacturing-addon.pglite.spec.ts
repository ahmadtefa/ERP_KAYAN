import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { PGlite } from '@electric-sql/pglite';

import { parseManifest } from './plugin-manifest';

/**
 * The manufacturing add-on as it actually ships, against a real PostgreSQL
 * engine and two companies in the same database.
 *
 * The package's own manifest and its own code are loaded from
 * `addons/manufacturing` - not a copy of them - and its migrations run on PGlite,
 * so the SQL the add-on will run on a customer's installation is the SQL
 * exercised here. What is stubbed is the program: the stock door and the item
 * lookup. The stub answers with the shape the real doors answer with and records
 * what it was asked for, so these cases prove the add-on asked the program for
 * the right movement rather than that it computed a number twice.
 *
 * The company comes from the session, exactly as the frame passes it: every
 * table is read through a view filtered on `kayan.company_id`, which is set here
 * the way plugin-db.service sets it per request.
 */
const addonDir = join(__dirname, '..', '..', '..', 'addons', 'manufacturing');

interface Route {
  method: string;
  path: string;
  permission: string;
  handler: (context: unknown) => Promise<unknown>;
}

function loadAddon() {
  const manifest = parseManifest(JSON.parse(readFileSync(join(addonDir, 'manifest.json'), 'utf8')));
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const code = require(join(addonDir, 'plugin.js')) as {
    activate: (context: { pluginId: string; schema: string; logger: { log: () => void } }) => { routes: Route[] };
  };
  const activation = code.activate({
    pluginId: manifest.id,
    schema: 'plugin_manufacturing',
    logger: { log: () => undefined },
  });
  return { manifest, routes: activation.routes };
}

const addon = loadAddon();

function route(path: string, method = 'POST'): Route {
  const found = addon.routes.find((entry) => entry.path === path && entry.method === method);
  if (!found) throw new Error(`the add-on has no ${method} ${path}`);
  return found;
}

const COMPANY_A = '11111111-1111-4111-8111-111111111111';
const COMPANY_B = '22222222-2222-4222-8222-222222222222';

const FINISHED = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const FINISHED_B = 'abababab-abab-4bab-8bab-abababababab';
const RAW_ONE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const RAW_TWO = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const BATCHED = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const NOT_STOCKED = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const STORE_FINISHED = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const STORE_RAW = 'fafafafa-fafa-4faf-8faf-fafafafafafa';

/** The stores the program answers with, by the code a settings screen stores. */
const WAREHOUSES: Record<string, { id: string; code: string; nameAr: string }> = {
  'FG-STORE': { id: STORE_FINISHED, code: 'FG-STORE', nameAr: 'مخزن المنتج النهائي' },
  'RM-STORE': { id: STORE_RAW, code: 'RM-STORE', nameAr: 'مخزن المواد الخام' },
};

interface StubItem {
  code: string;
  nameAr: string;
  isStockTracked: boolean;
  requiresBatch: boolean;
}

const ITEMS: Record<string, StubItem> = {
  [FINISHED]: { code: 'FG-100', nameAr: 'علف تسمين ٢٥٪', isStockTracked: true, requiresBatch: false },
  [FINISHED_B]: { code: 'FG-200', nameAr: 'علف بياض', isStockTracked: true, requiresBatch: false },
  [RAW_ONE]: { code: 'RM-001', nameAr: 'ذرة صفراء', isStockTracked: true, requiresBatch: false },
  [RAW_TWO]: { code: 'RM-002', nameAr: 'كسب فول صويا', isStockTracked: true, requiresBatch: false },
  [BATCHED]: { code: 'FG-300', nameAr: 'علف متابَع بتشغيلة', isStockTracked: true, requiresBatch: true },
  [NOT_STOCKED]: { code: 'SRV-1', nameAr: 'خدمة خلط', isStockTracked: false, requiresBatch: false },
};

/** The program's own valuation of the materials, as the stock door reports it. */
const COSTS: Record<string, string> = {
  [RAW_ONE]: '10.0000',
  [RAW_TWO]: '2.5000',
};

function adapter(db: PGlite) {
  return {
    rows: async (text: string, params: unknown[] = []) => {
      const result = await db.query(text, params);
      return result.rows as Record<string, unknown>[];
    },
    run: async (text: string, params: unknown[] = []) => {
      const result = await db.query(text, params);
      return result.affectedRows ?? 0;
    },
  };
}

describe('the manufacturing add-on on a real database', () => {
  let db: PGlite;
  let query: ReturnType<typeof adapter>;
  let stockCalls: {
    reason: string;
    lines: { itemId: string; quantity: string; unitCost?: string }[];
    idempotencyKey?: string;
    warehouseId?: string;
  }[];
  let refuseNextIncoming: boolean;

  const core = {
    findItem: async (id: string) => {
      const item = ITEMS[id];
      if (!item) throw new Error('الصنف المختار مش موجود في شركة الجلسة الحالية.');
      return {
        id,
        code: item.code,
        nameAr: item.nameAr,
        nameEn: item.code,
        unit: 'كجم',
        salePrice: '0.0000',
        isStockTracked: item.isStockTracked,
        requiresBatch: item.requiresBatch,
      };
    },
    findWarehouse: async (nameOrCode: string) => {
      const found = WAREHOUSES[nameOrCode];
      if (!found) throw new Error(`مفيش مخزن بالاسم أو الكود «${nameOrCode}» في فرعك.`);
      return found;
    },
    adjustStock: async (request: {
      reason: string;
      lines: { itemId: string; quantity: string; unitCost?: string }[];
      idempotencyKey?: string;
      warehouseId?: string;
    }) => {
      stockCalls.push(request);
      const incoming = request.lines.every((line) => Number(line.quantity) > 0);
      if (incoming && refuseNextIncoming) {
        refuseNextIncoming = false;
        throw new Error('البرنامج رفض ترحيل حركة المخزون: الكمية أكبر من الرصيد المتاح.');
      }
      const lines = request.lines.map((line) => {
        const quantity = Math.abs(Number(line.quantity));
        const unitCost = line.unitCost ?? COSTS[line.itemId] ?? '0.0000';
        return {
          itemId: line.itemId,
          unitCost,
          totalCost: (quantity * Number(unitCost)).toFixed(4),
        };
      });
      const value = lines.reduce((total, line) => total + Number(line.totalCost), 0).toFixed(4);
      return {
        documentId: '99999999-9999-4999-8999-999999999999',
        documentNumber: `ADJ-${stockCalls.length}`,
        value,
        lines,
        reclassJournalId: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa',
        reclassJournalNumber: `JV-${stockCalls.length}`,
        reclassStatus: 'posted' as const,
      };
    },
  };

  const fail = (message: string): never => {
    throw new Error(message);
  };

  /** Every call runs for one company, exactly as the frame does it per request. */
  const call = async (
    path: string,
    body: Record<string, unknown> = {},
    companyId = COMPANY_A,
    method = 'POST',
  ): Promise<Record<string, unknown>> => {
    await db.exec(`SET kayan.company_id = '${companyId}'`);
    const handler = route(path, method);
    return (await handler.handler({
      db: query,
      core,
      body,
      query: {},
      params: {},
      companyId,
      user: { userId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' },
      fail,
      logger: { log: () => undefined },
    })) as Record<string, unknown>;
  };

  beforeAll(async () => {
    db = new PGlite();
    await db.exec('CREATE SCHEMA plugin_manufacturing');
    // The frame's own tables, only as far as this add-on's migration reads them.
    await db.exec('CREATE TABLE IF NOT EXISTS public.companies (id uuid PRIMARY KEY, code text)');
    await db.exec('CREATE TABLE IF NOT EXISTS public.users (id uuid PRIMARY KEY, "companyId" uuid)');
    // The program's own warehouses table, as far as a choice list reads it: the
    // store's code, its name, and what it is for.
    await db.exec(
      'CREATE TABLE IF NOT EXISTS public.warehouses (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), "companyId" uuid, code text, "nameAr" text, "isActive" boolean DEFAULT true, "deletedAt" timestamptz, purpose text DEFAULT \'GENERAL\')',
    );
    await db.exec(
      `INSERT INTO public.warehouses ("companyId", code, "nameAr", purpose) VALUES
         ('${COMPANY_A}', 'FG-STORE', 'مخزن المنتج النهائي', 'FINISHED'),
         ('${COMPANY_A}', 'RM-STORE', 'مخزن المواد الخام', 'RAW'),
         ('${COMPANY_A}', 'GEN-STORE', 'مخزن عام', 'GENERAL')`,
    );
    await db.exec(`INSERT INTO public.companies (id, code) VALUES ('${COMPANY_A}', 'A'), ('${COMPANY_B}', 'B')`);
    await db.exec('SET search_path TO plugin_manufacturing, public');
    await db.exec(`SET kayan.company_id = '${COMPANY_A}'`);
    for (const migration of [...addon.manifest.migrations].sort()) {
      await db.exec(readFileSync(join(addonDir, 'migrations', migration), 'utf8'));
    }
    query = adapter(db);
  }, 120_000);

  afterAll(async () => {
    await db.close();
  });

  beforeEach(async () => {
    stockCalls = [];
    refuseNextIncoming = false;
    // Both companies named their stores once, the way a workshop does on the
    // settings screen. A case that needs the empty box clears it itself.
    await db.exec(
      `INSERT INTO plugin_manufacturing.settings_all (company_id, finished_warehouse, default_warehouse)
         VALUES ('${COMPANY_A}', 'FG-STORE', 'RM-STORE'), ('${COMPANY_B}', 'FG-STORE', 'RM-STORE')
       ON CONFLICT (company_id) DO UPDATE
         SET finished_warehouse = EXCLUDED.finished_warehouse,
             default_warehouse = EXCLUDED.default_warehouse`,
    );
  });

  const makeRecipe = async (itemId: string, companyId = COMPANY_A) => {
    await call('recipes', { itemId, notes: 'وصفة اختبار' }, companyId);
    await call('recipes/lines', { itemId, componentItemId: RAW_ONE, qtyPerUnit: '2' }, companyId);
    await call('recipes/lines', { itemId, componentItemId: RAW_TWO, qtyPerUnit: '1' }, companyId);
  };

  it('takes a recipe on the item card, and refuses a second one for the same item', async () => {
    await makeRecipe(FINISHED);
    const listed = (await call('recipes', {}, COMPANY_A, 'GET')) as { items: Record<string, unknown>[] };
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]).toMatchObject({ itemCode: 'FG-100', itemName: 'علف تسمين ٢٥٪', components: 2 });

    await expect(call('recipes', { itemId: FINISHED })).rejects.toThrow(/وصفة مسجلة بالفعل/);
  });

  it('keeps one line per component: adding it again corrects the quantity instead of doubling it', async () => {
    await call('recipes/lines', { itemId: FINISHED, componentItemId: RAW_ONE, qtyPerUnit: '2.5' });
    const lines = (await call('recipes/lines', {}, COMPANY_A, 'GET')) as { items: Record<string, unknown>[] };
    const raw = lines.items.filter((line) => line.componentName === 'ذرة صفراء');
    expect(raw).toHaveLength(1);
    expect(raw[0].qtyPerUnit).toBe('2.500000');
    await call('recipes/lines', { itemId: FINISHED, componentItemId: RAW_ONE, qtyPerUnit: '2' });
  });

  it('produces: materials out at cost, the batch in at that cost, scrap out on its own document', async () => {
    const result = (await call('productions', {
      itemId: FINISHED,
      goodQty: '8',
      wasteQty: '2',
      productionDate: '2026-12-13',
    })) as { item: Record<string, string> };

    // The batch started 10 units, so 10 units of material left the store.
    expect(stockCalls).toHaveLength(3);
    expect(stockCalls[0].lines).toEqual([
      { itemId: RAW_ONE, quantity: '-20.0000' },
      { itemId: RAW_TWO, quantity: '-10.0000' },
    ]);
    // 20 x 10 + 10 x 2.5 = 225 of materials. The ten units that came out are
    // received at 225 / 8 good units = 28.125 each, which is the owner's rule:
    // the scrap is carried by the good units, not left out of the cost.
    expect(stockCalls[1].lines).toEqual([{ itemId: FINISHED, quantity: '10.0000', unitCost: '28.1250' }]);
    // The scrap leaves as a movement of its own, not as a silent difference.
    expect(stockCalls[2].lines).toEqual([{ itemId: FINISHED, quantity: '-2.0000' }]);
    expect(stockCalls[0].idempotencyKey).not.toBe(stockCalls[1].idempotencyKey);
    // Materials leave the raw-materials store and the batch lands in the
    // finished-goods one: one store for both is what put goods on the wrong
    // shelf while the sales screens sold from another.
    expect(stockCalls[0].warehouseId).toBe(STORE_RAW);
    expect(stockCalls[1].warehouseId).toBe(STORE_FINISHED);
    expect(stockCalls[2].warehouseId).toBe(STORE_FINISHED);

    // The owner's rule: the cost of the whole batch over the good units only.
    expect(result.item.materialCost).toBe('225.0000');
    expect(result.item.unitCost).toBe('28.1250');
    expect(result.item.number).toBe('IN-000001');
    expect(result.item.issueDocument).toBe('ADJ-1');
    expect(result.item.receiptDocument).toBe('ADJ-2');
    expect(result.item.wasteDocument).toBe('ADJ-3');

    const stored = await query.rows(
      'SELECT good_qty::text AS good, waste_qty::text AS waste, material_cost::text AS cost, unit_cost::text AS unit FROM productions WHERE number = $1',
      ['IN-000001'],
    );
    expect(stored[0]).toEqual({ good: '8.0000', waste: '2.0000', cost: '225.0000', unit: '28.1250' });

    // The recipe as it was that day is frozen on the run.
    const consumed = await query.rows(
      'SELECT component_code, qty::text AS qty, unit_cost::text AS cost FROM production_lines ORDER BY component_code',
    );
    expect(consumed).toEqual([
      { component_code: 'RM-001', qty: '20.0000', cost: '10.0000' },
      { component_code: 'RM-002', qty: '10.0000', cost: '2.5000' },
    ]);

    const listed = (await call('productions', {}, COMPANY_A, 'GET')) as { items: Record<string, unknown>[] };
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]).toMatchObject({ number: 'IN-000001', itemName: 'علف تسمين ٢٥٪', unitCost: '28.1250' });
  });

  it('refuses a run until the workshop names its finished-goods store, then lands the goods there', async () => {
    await db.exec(
      `UPDATE plugin_manufacturing.settings_all SET finished_warehouse = NULL WHERE company_id = '${COMPANY_A}'`,
    );
    await expect(call('productions', { itemId: FINISHED, goodQty: '2' })).rejects.toThrow(
      /مخزن المنتج النهائي.*إعدادات التصنيع/,
    );
    // Nothing moved: a run that cannot say where its goods land does not start.
    expect(stockCalls).toHaveLength(0);

    // The screen saves the store; the next run lands in it.
    const saved = (await call('settings', { finishedWarehouse: 'FG-STORE', defaultWarehouse: 'RM-STORE' })) as {
      item: Record<string, string>;
    };
    expect(saved.item).toMatchObject({ finishedWarehouse: 'FG-STORE', defaultWarehouse: 'RM-STORE' });

    await call('productions', { itemId: FINISHED, goodQty: '2', productionDate: '2026-12-15' });
    expect(stockCalls[0].warehouseId).toBe(STORE_RAW);
    expect(stockCalls[1].warehouseId).toBe(STORE_FINISHED);

    // Only the run this case made is cleared - the one dated today's case date -
    // so the cases after it count exactly what they made themselves.
    await db.exec(
      `DELETE FROM plugin_manufacturing.production_lines
         WHERE production_id IN (SELECT id FROM plugin_manufacturing.productions
                                  WHERE company_id = '${COMPANY_A}' AND production_date = '2026-12-15')`,
    );
    await db.exec(
      `DELETE FROM plugin_manufacturing.productions
         WHERE company_id = '${COMPANY_A}' AND production_date = '2026-12-15'`,
    );
  });

  it('offers the raw stores to a materials issue and the finished stores to a production', async () => {
    const raw = (await call('choices/raw-warehouses', {}, COMPANY_A, 'GET')) as {
      items: { id: string; nameAr: string }[];
    };
    const finished = (await call('choices/finished-warehouses', {}, COMPANY_A, 'GET')) as {
      items: { id: string; nameAr: string }[];
    };
    // The general store is in neither list: an issue screen must not offer the
    // store the goods are waiting in, and a production must not land in the
    // store the materials leave from.
    expect(raw.items.map((row) => row.id)).toEqual(['RM-STORE']);
    expect(finished.items.map((row) => row.id)).toEqual(['FG-STORE']);
  });

  it('refuses before anything moves when the item cannot be produced into stock', async () => {
    await expect(call('productions', { itemId: BATCHED, goodQty: '5' })).rejects.toThrow(/بتشغيلة/);
    await expect(call('productions', { itemId: NOT_STOCKED, goodQty: '5' })).rejects.toThrow(/مش صنف مخزون/);
    await expect(call('productions', { itemId: FINISHED_B, goodQty: '5' })).rejects.toThrow(/من غير وصفة/);
    await expect(call('productions', { itemId: FINISHED, goodQty: '0' })).rejects.toThrow(/أكبر من صفر/);
    expect(stockCalls).toHaveLength(0);
  });

  it('says exactly what moved when the program refuses the receipt after the materials left', async () => {
    refuseNextIncoming = true;
    await expect(
      call('productions', { itemId: FINISHED, goodQty: '4', productionDate: '2026-12-14' }),
    ).rejects.toThrow(/اتصرف المخزون في مستند «ADJ-1»/);
    // Nothing half-written: no run row for a run that did not finish.
    const runs = await query.rows('SELECT number FROM productions');
    expect(runs).toHaveLength(1);
  });

  it('numbers every company from one, and shows each company only its own work', async () => {
    // Company B has no recipe of its own, so company A's recipe is not visible
    // to it - the refusal is the proof, not a guess.
    await expect(call('productions', { itemId: FINISHED, goodQty: '1' }, COMPANY_B)).rejects.toThrow(/من غير وصفة/);
    expect((await call('recipes', {}, COMPANY_B, 'GET')) as { items: unknown[] }).toEqual({ items: [] });

    await makeRecipe(FINISHED_B, COMPANY_B);
    const b = (await call('productions', { itemId: FINISHED_B, goodQty: '3' }, COMPANY_B)) as {
      item: Record<string, string>;
    };
    // The first run in company B is number one, not number two.
    expect(b.item.number).toBe('IN-000001');

    const listA = (await call('productions', {}, COMPANY_A, 'GET')) as { items: Record<string, unknown>[] };
    const listB = (await call('productions', {}, COMPANY_B, 'GET')) as { items: Record<string, unknown>[] };
    expect(listA.items.map((row) => row.itemName)).toEqual(['علف تسمين ٢٥٪']);
    expect(listB.items.map((row) => row.itemName)).toEqual(['علف بياض']);

    // A run in one company cannot be read from the other, even by its number.
    await db.exec(`SET kayan.company_id = '${COMPANY_B}'`);
    const crossRead = await query.rows('SELECT number FROM productions WHERE number = $1', ['IN-000001']);
    expect(crossRead).toHaveLength(1);
    expect(crossRead[0].number).toBe('IN-000001');
    const aOnly = await query.rows(
      'SELECT count(*)::int AS n FROM productions WHERE item_id = $1::uuid',
      [FINISHED],
    );
    expect(aOnly[0].n).toBe(0);
  });
});
