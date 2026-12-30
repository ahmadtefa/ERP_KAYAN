import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parseManifest } from './plugin-manifest';

/**
 * The manufacturing add-on's contract with the frame, as it actually ships.
 *
 * These cases run the package's own manifest and its own code, not a copy of
 * them, so a change to the shipped files that breaks the frame's contract fails
 * here rather than on a customer's installation. What the add-on *does* - the
 * stock it moves and the numbers it keeps - is proved on a real database in
 * manufacturing-addon.pglite.spec.ts.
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

describe('the manufacturing add-on as it ships', () => {
  it('is the simple shape the owner asked for: a recipe on the item card and one production screen', () => {
    expect(addon.manifest.id).toBe('manufacturing');
    expect(addon.manifest.screens.map((screen) => screen.id)).toEqual([
      'recipes',
      'recipe-set',
      'recipe-line',
      'recipe-lines',
      'produce',
      'productions',
      // Where the run's goods land and where its materials leave from: the
      // workshop names both once instead of choosing a store at every run.
      'settings',
    ]);
    // No production orders, no stages, no overhead allocation: producing is one
    // form that names the item, the good quantity and the scrap.
    const produce = addon.manifest.screens.find((screen) => screen.id === 'produce');
    expect(produce?.type).toBe('form');
    expect((produce?.fields ?? []).map((field) => field.key)).toEqual([
      'itemId',
      'goodQty',
      'wasteQty',
      'productionDate',
    ]);
  });

  it('asks the program only for what it uses, and never posts a journal of its own', () => {
    expect(addon.manifest.coreCapabilities).toEqual(['masterdata.read', 'stock.adjust']);
    expect(addon.manifest.coreCapabilities).not.toContain('journal.post');
    expect(addon.manifest.migrations).toEqual([
      '0001_init.sql',
      '0002_simple_recipe.sql',
      '0003_settings.sql',
    ]);
  });

  it('only routes to permissions its own manifest declares', () => {
    const declared = new Set((addon.manifest.permissions ?? []).map((permission) => permission.code));
    for (const entry of addon.routes) {
      expect(declared.has(entry.permission)).toBe(true);
    }
  });

  it('has a route for every screen, on the method that screen needs', () => {
    for (const screen of addon.manifest.screens) {
      if (!screen.permission) continue;
      const method = screen.type === 'form' ? 'POST' : 'GET';
      expect(
        addon.routes.some((entry) => entry.path === screen.endpoint && entry.method === method),
      ).toBe(true);
    }
  });

  it('refuses to run at all without a company in the session', async () => {
    const list = addon.routes.find((entry) => entry.path === 'recipes' && entry.method === 'GET');
    const db = { rows: async () => [], run: async () => 0 };
    await expect(
      list!.handler({ db, companyId: '', query: {}, params: {}, body: {}, user: {}, fail: () => { throw new Error('x'); } }),
    ).rejects.toThrow(/شركة/);
  });
});
