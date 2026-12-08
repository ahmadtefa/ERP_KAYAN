import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parseManifest } from './plugin-manifest';

/**
 * The feed mill activity pack as it actually ships.
 *
 * These cases run the package's own manifest and its own code, so a change to
 * the shipped files that breaks the frame's contract - or the one-ton rule -
 * fails here rather than on a customer's installation.
 */
const addonDir = join(__dirname, '..', '..', '..', 'addons', 'feed-mill');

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
    schema: 'plugin_feed_mill',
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

/** A database stand-in that answers the queries the add-on actually writes. */
function fakeDb(state: {
  order?: Record<string, unknown> | null;
  formula?: Record<string, unknown> | null;
  lines?: Record<string, unknown>[];
  percentTotal?: string;
  lineCount?: number;
  existingLine?: boolean;
}) {
  const runs: { text: string; params: unknown[] }[] = [];
  return {
    runs,
    db: {
      rows: async (sql: string) => {
        if (sql.includes('FROM milling_orders o')) return state.order ? [state.order] : [];
        if (sql.includes('FROM formulas WHERE code')) return state.formula ? [state.formula] : [];
        if (sql.includes('FROM formula_lines WHERE formula_id = $1 AND ingredient_item_id')) {
          return state.existingLine ? [{ id: 'line-existing' }] : [];
        }
        if (sql.includes('COALESCE(SUM(percent), 0)::text AS total, COUNT(*)')) {
          return [{ total: state.percentTotal ?? '100', count: state.lineCount ?? 1 }];
        }
        if (sql.includes('COALESCE(SUM(percent), 0)::text AS total FROM formula_lines')) {
          return [{ total: state.percentTotal ?? '100' }];
        }
        if (sql.includes('FROM formula_lines WHERE formula_id = $1 ORDER BY percent DESC')) {
          return state.lines ?? [];
        }
        if (sql.includes('nextval(')) return [{ n: 1 }];
        if (sql.includes('INSERT INTO milling_orders')) {
          return [{ id: 'order-new', number: 'MO-000001', plannedTons: '10.0000', status: 'OPEN' }];
        }
        if (sql.includes('INSERT INTO formulas')) {
          return [{ id: 'formula-new', code: 'F-1', nameAr: 'خلطة' }];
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

function postedJournals() {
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

describe('the feed mill pack as it ships', () => {
  it('declares a manifest the frame accepts, sits on the manufacturing add-on, and has six screens', () => {
    expect(addon.manifest.id).toBe('feed-mill');
    expect(addon.manifest.requires).toEqual(['manufacturing']);
    expect(addon.manifest.coreCapabilities).toEqual(['journal.post']);
    expect(addon.manifest.screens.map((screen) => screen.id)).toEqual([
      'formulas',
      'new-formula',
      'new-formula-line',
      'orders',
      'new-order',
      'complete-order',
    ]);
  });

  it('only routes to permissions its own manifest declares', () => {
    const declared = new Set((addon.manifest.permissions ?? []).map((permission) => permission.code));
    for (const entry of addon.routes) {
      expect(declared.has(entry.permission)).toBe(true);
    }
    expect(addon.routes).toHaveLength(6);
  });

  it('refuses a formula whose percentages do not make one ton', async () => {
    const { db } = fakeDb({ formula: { id: 'formula-1', code: 'F-1' }, percentTotal: '85', lineCount: 3 });

    await expect(
      route('orders').handler({
        db,
        body: { formulaCode: 'F-1', tons: '10' },
        fail,
        logger: { log: () => undefined },
      }),
    ).rejects.toThrow(/85\.00% مش 100%/);
  });

  it('refuses a formula line that would push the formula past one ton', async () => {
    const { db } = fakeDb({ formula: { id: 'formula-1', code: 'F-1' }, percentTotal: '95' });

    await expect(
      route('formula-lines').handler({
        db,
        body: { formulaCode: 'F-1', ingredientItemId: 'item-corn', percent: '10', costPerTon: '9000' },
        fail,
        logger: { log: () => undefined },
      }),
    ).rejects.toThrow(/105\.00%/);
  });

  it('opens an order as MO-000001 on a complete formula', async () => {
    const { db } = fakeDb({ formula: { id: 'formula-1', code: 'F-1' }, percentTotal: '100', lineCount: 2 });

    const result = (await route('orders').handler({
      db,
      body: { formulaCode: 'F-1', tons: '10' },
      fail,
      logger: { log: () => undefined },
    })) as { item: { number: string } };

    expect(result.item.number).toBe('MO-000001');
  });

  it('posts two balanced entries on completion, packs the bags and spreads the waste over the good tons', async () => {
    const { db, runs } = fakeDb({
      order: { id: 'order-1', number: 'MO-000001', formula_id: 'formula-1', planned_tons: '10', status: 'OPEN' },
      lines: [
        { ingredient_item_id: 'item-corn', percent: '60', cost_per_ton: '9000' },
        { ingredient_item_id: 'item-soy', percent: '40', cost_per_ton: '15000' },
      ],
    });
    const { posted, core } = postedJournals();

    const result = (await route('orders/complete').handler({
      db,
      core,
      body: { number: 'MO-000001', producedTons: '9', wasteTons: '1', bagSizeKg: '50' },
      fail,
      logger: { log: () => undefined },
    })) as { item: Record<string, unknown> };

    // One ton: 60% corn at 9,000 + 40% soy at 15,000 = 5,400 + 6,000 = 11,400.
    // Ten planned tons: 114,000. Spread over nine good tons: 12,666.6667.
    expect(posted).toHaveLength(2);
    const [consumption, receipt] = posted;
    expect(consumption.lines).toEqual([
      expect.objectContaining({ accountRole: 'workInProgress', debit: '114000.00' }),
      expect.objectContaining({ accountRole: 'inventory', credit: '114000.00' }),
    ]);
    expect(receipt.lines).toEqual([
      expect.objectContaining({ accountRole: 'finishedGoods', debit: '114000.00' }),
      expect.objectContaining({ accountRole: 'workInProgress', credit: '114000.00' }),
    ]);

    expect(result.item.costPerTon).toBe('11400.0000');
    expect(result.item.tonCost).toBe('12666.6667');
    expect(result.item.wastePercent).toBe('10.0000');
    // Nine good tons of fifty-kilo bags: 180 bags.
    expect(result.item.bags).toBe(180);
    expect(result.item.journalStatus).toBe('POSTED');
    expect(runs.some((run) => run.text.includes('UPDATE milling_orders'))).toBe(true);
    expect(runs.filter((run) => run.text.includes('INSERT INTO milling_order_consumptions'))).toHaveLength(2);
  });

  it('refuses to close an order twice, so the journal cannot be posted twice', async () => {
    const { db } = fakeDb({
      order: { id: 'order-1', number: 'MO-000001', formula_id: 'formula-1', planned_tons: '10', status: 'COMPLETED' },
      lines: [],
    });

    await expect(
      route('orders/complete').handler({
        db,
        core: { postJournal: async () => ({}) },
        body: { number: 'MO-000001', producedTons: '9', bagSizeKg: '50' },
        fail,
        logger: { log: () => undefined },
      }),
    ).rejects.toThrow(/متقفل بالفعل/);
  });

  it('asks for the bag weight rather than guessing it', async () => {
    const { db } = fakeDb({
      order: { id: 'order-1', number: 'MO-000001', formula_id: 'formula-1', planned_tons: '10', status: 'OPEN' },
      lines: [],
    });

    await expect(
      route('orders/complete').handler({
        db,
        core: { postJournal: async () => ({}) },
        body: { number: 'MO-000001', producedTons: '9' },
        fail,
        logger: { log: () => undefined },
      }),
    ).rejects.toThrow(/وزن الشيكارة مطلوب/);
  });
});
