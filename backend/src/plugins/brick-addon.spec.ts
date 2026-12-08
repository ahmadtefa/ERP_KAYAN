import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parseManifest } from './plugin-manifest';

/**
 * The brick factory activity pack as it actually ships.
 *
 * The cases that matter here are the two stages: green bricks sit in work in
 * progress, and an order cannot jump from mixing to finished goods.
 */
const addonDir = join(__dirname, '..', '..', '..', 'addons', 'brick');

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
    schema: 'plugin_brick',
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

function fail(message: string): never {
  throw new Error(message);
}

function fakeDb(state: {
  order?: Record<string, unknown> | null;
  recipe?: Record<string, unknown> | null;
  lines?: Record<string, unknown>[];
  recipeLines?: number;
}) {
  const runs: { text: string; params: unknown[] }[] = [];
  return {
    runs,
    db: {
      rows: async (sql: string) => {
        if (sql.includes('FROM brick_orders o')) return state.order ? [state.order] : [];
        if (sql.includes('FROM recipes WHERE code')) return state.recipe ? [state.recipe] : [];
        if (sql.includes('FROM recipe_lines WHERE recipe_id = $1')) {
          return state.lines ?? [];
        }
        if (sql.includes('SELECT id FROM recipe_lines WHERE recipe_id')) {
          return Array.from({ length: state.recipeLines ?? 1 }, (_, index) => ({ id: `line-${index}` }));
        }
        if (sql.includes('nextval(')) return [{ n: 1 }];
        if (sql.includes('INSERT INTO brick_orders')) {
          return [{ id: 'order-new', number: 'BO-000001', plannedThousands: '100.0000', stage: 'MIXING' }];
        }
        return [];
      },
      run: async (sql: string, params: unknown[]) => {
        runs.push({ text: sql, params });
        return 1;
      },
    },
  };
}

function journals() {
  const posted: { description?: string; lines: { accountRole?: string; debit?: string; credit?: string }[] }[] = [];
  return {
    posted,
    core: {
      postJournal: async (request: { description?: string; lines: { accountRole?: string; debit?: string; credit?: string }[] }) => {
        posted.push(request);
        return {
          id: `entry-${posted.length}`,
          number: `JV-00000${posted.length}`,
          status: 'posted' as const,
          needsApproval: false,
          totalDebit: '0.00',
          totalCredit: '0.00',
        };
      },
    },
  };
}

describe('the brick pack as it ships', () => {
  it('declares a manifest the frame accepts, sits on the manufacturing add-on, and has seven screens', () => {
    expect(addon.manifest.id).toBe('brick');
    expect(addon.manifest.requires).toEqual(['manufacturing']);
    expect(addon.manifest.coreCapabilities).toEqual(['journal.post']);
    expect(addon.manifest.screens.map((screen) => screen.id)).toEqual([
      'recipes',
      'new-recipe',
      'new-recipe-line',
      'orders',
      'new-order',
      'to-curing',
      'complete-order',
    ]);
  });

  it('only routes to permissions its own manifest declares', () => {
    const declared = new Set((addon.manifest.permissions ?? []).map((permission) => permission.code));
    for (const entry of addon.routes) {
      expect(declared.has(entry.permission)).toBe(true);
    }
    expect(addon.routes).toHaveLength(7);
  });

  it('moves the material into work in progress when the bricks go to curing', async () => {
    const { db, runs } = fakeDb({
      order: { id: 'order-1', number: 'BO-000001', recipe_id: 'recipe-1', planned_thousands: '100', stage: 'MIXING' },
      lines: [
        { material_item_id: 'item-cement', qty_per_thousand: '0.5', unit_cost: '2000' },
        { material_item_id: 'item-sand', qty_per_thousand: '1', unit_cost: '300' },
      ],
    });
    const { posted, core } = journals();

    const result = (await route('orders/to-curing').handler({
      db,
      core,
      body: { number: 'BO-000001' },
      fail,
      logger: { log: () => undefined },
    })) as { item: Record<string, unknown> };

    // One thousand bricks: 0.5 × 2,000 + 1 × 300 = 1,300. A hundred thousand: 130,000.
    expect(posted).toHaveLength(1);
    expect(posted[0].lines).toEqual([
      expect.objectContaining({ accountRole: 'workInProgress', debit: '130000.00' }),
      expect.objectContaining({ accountRole: 'inventory', credit: '130000.00' }),
    ]);
    expect(result.item.stage).toBe('CURING');
    expect(result.item.materialCost).toBe('130000.0000');
    expect(runs.some((run) => run.text.includes("stage = 'CURING'"))).toBe(true);
    expect(runs.filter((run) => run.text.includes('INSERT INTO brick_order_consumptions'))).toHaveLength(2);
  });

  it('refuses to complete an order that is still mixing and pressing', async () => {
    const { db } = fakeDb({
      order: { id: 'order-1', number: 'BO-000001', recipe_id: 'recipe-1', planned_thousands: '100', stage: 'MIXING' },
      lines: [],
    });

    await expect(
      route('orders/complete').handler({
        db,
        core: { postJournal: async () => ({}) },
        body: { number: 'BO-000001', producedThousands: '95' },
        fail,
        logger: { log: () => undefined },
      }),
    ).rejects.toThrow(/لسه في الخلط والكبس/);
  });

  it('receives the bricks as finished goods after curing and spreads the broken ones over the good thousands', async () => {
    const { db } = fakeDb({
      order: {
        id: 'order-1',
        number: 'BO-000001',
        recipe_id: 'recipe-1',
        planned_thousands: '100',
        stage: 'CURING',
        consumption_journal_number: 'JV-000001',
      },
      lines: [
        { material_item_id: 'item-cement', qty_per_thousand: '0.5', unit_cost: '2000' },
        { material_item_id: 'item-sand', qty_per_thousand: '1', unit_cost: '300' },
      ],
    });
    const { posted, core } = journals();

    const result = (await route('orders/complete').handler({
      db,
      core,
      body: { number: 'BO-000001', producedThousands: '95', brokenThousands: '5' },
      fail,
      logger: { log: () => undefined },
    })) as { item: Record<string, unknown> };

    expect(posted).toHaveLength(1);
    expect(posted[0].lines).toEqual([
      expect.objectContaining({ accountRole: 'finishedGoods', debit: '130000.00' }),
      expect.objectContaining({ accountRole: 'workInProgress', credit: '130000.00' }),
    ]);
    // 130,000 over 95 good thousands: 1,368.4211.
    expect(result.item.costPerThousand).toBe('1368.4211');
    expect(result.item.wastePercent).toBe('5.0000');
    expect(result.item.journals).toEqual(['JV-000001', 'JV-000001']);
    expect(result.item.journalStatus).toBe('POSTED');
  });

  it('refuses to close an order twice, so the journal cannot be posted twice', async () => {
    const { db } = fakeDb({
      order: { id: 'order-1', number: 'BO-000001', recipe_id: 'recipe-1', planned_thousands: '100', stage: 'COMPLETED' },
      lines: [],
    });

    await expect(
      route('orders/complete').handler({
        db,
        core: { postJournal: async () => ({}) },
        body: { number: 'BO-000001', producedThousands: '95' },
        fail,
        logger: { log: () => undefined },
      }),
    ).rejects.toThrow(/متقفل مرتين|مكتمل بالفعل/);
  });
});
