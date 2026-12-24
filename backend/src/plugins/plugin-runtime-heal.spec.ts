import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { PluginManifest } from './plugin-manifest';
import { InstalledPlugin } from './plugin-store';
import { PluginRuntime } from './plugin-runtime';

/**
 * The add-on that a company is paying for, on a program that could not run its
 * code when it was installed.
 *
 * The registry keeps the add-on and says it is stopped; the company's row says
 * enabled. Before this, that combination drew no menu and said nothing about
 * why: the shop saw "مفعلة لهذه الشركة" and no screens. On every start the code
 * is now tried again, so a program upgrade is all it takes for the menus to
 * come back.
 */
const manifest = (id: string): PluginManifest =>
  ({
    id,
    nameAr: 'مزرعة الحلاب',
    nameEn: 'Dairy farm',
    version: '1.0.0',
    pluginApi: 1,
    coreMin: '0.1.0',
    permissions: [{ code: `plugin.${id}.view`, nameAr: 'عرض', nameEn: 'View' }],
    requires: [],
    migrations: [],
    screens: [{ id: 'herd', titleAr: 'القطيع', type: 'list', endpoint: 'herd' }],
  }) as PluginManifest;

function pluginRow(id: string, isActive: boolean, enabled: boolean): InstalledPlugin {
  return {
    id,
    nameAr: 'مزرعة الحلاب',
    nameEn: 'Dairy farm',
    version: '1.0.0',
    pluginApi: 1,
    coreMin: '0.1.0',
    manifest: manifest(id),
    isActive,
    unsigned: false,
    installedAt: new Date(),
    companies: [{ companyId: 'company-a', enabled, activatedAt: new Date(), expiresAt: null }],
  };
}

class Store {
  plugins: InstalledPlugin[];
  constructor(plugins: InstalledPlugin[]) {
    this.plugins = plugins;
  }
  async list() {
    return this.plugins;
  }
  async setActive(id: string, isActive: boolean) {
    const plugin = this.plugins.find((row) => row.id === id);
    if (plugin) plugin.isActive = isActive;
  }
}

const database = {} as never;
const core = {} as never;

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'kayan-plugins-'));
  process.env.KAYAN_PLUGINS_DIR = home;
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  delete process.env.KAYAN_PLUGINS_DIR;
});

function writeCode(id: string, source: string) {
  const directory = join(home, id);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'plugin.js'), source, 'utf8');
}

const GOOD_CODE = `module.exports = { activate: () => ({ routes: [
  { method: 'GET', path: 'herd', permission: 'plugin.dairy.view', handler: () => [] },
] }) };`;

const BAD_CODE = `module.exports = { activate: () => { throw new Error('هذه النسخة تحتاج وظيفة غير موجودة في البرنامج'); } };`;

describe('an add-on that was stopped comes back when the program can run it', () => {
  it('marks it active again on start and draws its menus for the company that pays for it', async () => {
    writeCode('dairy', GOOD_CODE);
    const store = new Store([pluginRow('dairy', false, true)]);
    const runtime = new PluginRuntime(store as never, database, core);

    await runtime.onModuleInit();

    expect(runtime.isLoaded('dairy')).toBe(true);
    expect(store.plugins[0].isActive).toBe(true);
  });

  it('leaves it stopped when the program still cannot run it, and says why in the log', async () => {
    writeCode('dairy', BAD_CODE);
    const store = new Store([pluginRow('dairy', false, true)]);
    const runtime = new PluginRuntime(store as never, database, core);

    await runtime.onModuleInit();

    expect(runtime.isLoaded('dairy')).toBe(false);
    expect(store.plugins[0].isActive).toBe(false);
  });

  it('does not wake an add-on no company has enabled', async () => {
    writeCode('dairy', GOOD_CODE);
    const store = new Store([pluginRow('dairy', false, false)]);
    const runtime = new PluginRuntime(store as never, database, core);

    await runtime.onModuleInit();

    expect(runtime.isLoaded('dairy')).toBe(false);
    expect(store.plugins[0].isActive).toBe(false);
  });
});
