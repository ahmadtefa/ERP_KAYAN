import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parseManifest } from './plugin-manifest';

/**
 * The manufacturing add-on as it actually ships.
 *
 * These cases run the package's own manifest and its own code, not a copy of
 * them, so a change to the shipped files that breaks the frame's contract
 * fails here rather than on a customer's installation.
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

/** A database stand-in that answers the queries the add-on actually writes. */
function fakeDb(state: { order: Record<string, unknown>; components: Record<string, unknown>[] }) {
  const runs: { text: string; params: unknown[] }[] = [];
  return {
    runs,
    db: {
      rows: async (sql: string) => {
        if (sql.includes('FROM production_orders o') && sql.includes('JOIN boms b')) return [state.order];
        if (sql.includes('FROM bom_components WHERE bom_id')) return state.components;
        return [];
      },
      run: async (sql: string, params: unknown[]) => {
        runs.push({ text: sql, params });
        return 1;
      },
    },
  };
}

describe('the manufacturing add-on as it ships', () => {
  it('declares a manifest the frame accepts, with its journal capability and six screens', () => {
    expect(addon.manifest.id).toBe('manufacturing');
    expect(addon.manifest.coreCapabilities).toEqual(['journal.post']);
    expect(addon.manifest.screens.map((screen) => screen.id)).toEqual([
      'boms',
      'new-bom',
      'new-component',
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
    expect(addon.routes.length).toBeGreaterThanOrEqual(6);
  });

  it('posts two balanced entries on completion and spreads the waste over the good units', async () => {
    const { db, runs } = fakeDb({
      order: {
        id: 'order-1',
        number: 'PO-000001',
        bom_id: 'bom-1',
        bom_code: 'BOM-1',
        bom_output_qty: '10',
        planned_qty: '10',
        status: 'OPEN',
      },
      components: [{ component_item_id: 'item-a', qty: '2', unit_cost: '50' }],
    });
    const posted: { lines: { accountRole: string; debit?: string; credit?: string }[] }[] = [];
    const core = {
      postJournal: async (request: { lines: { accountRole: string; debit?: string; credit?: string }[] }) => {
        posted.push(request);
        return {
          id: `entry-${posted.length}`,
          number: `JV-${posted.length}`,
          status: 'posted' as const,
          needsApproval: false,
          totalDebit: '1000.00',
          totalCredit: '1000.00',
        };
      },
    };

    const result = (await route('orders/complete').handler({
      db,
      core,
      body: { number: 'PO-000001', producedQty: '9', wasteQty: '1' },
      fail: (message: string): never => {
        throw new Error(message);
      },
      logger: { log: () => undefined },
    })) as { item: Record<string, unknown> };

    // Material: the BOM makes 10 units out of 2 × 50 = 100 of components, so
    // one unit carries 10; ten planned units carry 100 in total.
    expect(posted).toHaveLength(2);
    const [consumption, receipt] = posted;
    expect(consumption.lines).toEqual([
      expect.objectContaining({ accountRole: 'workInProgress', debit: '100.00' }),
      expect.objectContaining({ accountRole: 'inventory', credit: '100.00' }),
    ]);
    expect(receipt.lines).toEqual([
      expect.objectContaining({ accountRole: 'finishedGoods', debit: '100.00' }),
      expect.objectContaining({ accountRole: 'workInProgress', credit: '100.00' }),
    ]);

    // Waste is absorbed: the same 100 spread over 9 good units, not 10.
    expect(result.item.unitCost).toBe('11.1111');
    expect(result.item.wastePercent).toBe('10.0000');
    expect(result.item.journalStatus).toBe('POSTED');
    expect(runs.some((run) => run.text.includes('UPDATE production_orders'))).toBe(true);
    expect(runs.filter((run) => run.text.includes('INSERT INTO order_consumptions'))).toHaveLength(1);
  });

  it('refuses to close an order twice, so the journal cannot be posted twice', async () => {
    const { db } = fakeDb({
      order: {
        id: 'order-1',
        number: 'PO-000001',
        bom_id: 'bom-1',
        bom_output_qty: '10',
        planned_qty: '10',
        status: 'COMPLETED',
      },
      components: [],
    });

    await expect(
      route('orders/complete').handler({
        db,
        core: { postJournal: async () => ({}) },
        body: { number: 'PO-000001', producedQty: '9' },
        fail: (message: string): never => {
          throw new Error(message);
        },
        logger: { log: () => undefined },
      }),
    ).rejects.toThrow(/متقفل بالفعل/);
  });
});
