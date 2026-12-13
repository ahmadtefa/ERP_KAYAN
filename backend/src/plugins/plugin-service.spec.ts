import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { mintPluginKey } from './plugin-activation-key';
import { PluginManifest } from './plugin-manifest';
import { writePluginPackage } from './plugin-package';
import { PluginService } from './plugin.service';
import { InstalledPlugin } from './plugin-store';

/**
 * The frame's promises, at the level a person meets them: what is installed,
 * what a company may use, and what is refused with which words.
 *
 * The registry and the code loader are faked here so the scenarios stay about
 * decisions; the SQL side (a schema per add-on, migrations applied once) is
 * covered where it belongs, against a real database.
 */

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const PUBLIC_PEM = publicKey.export({ format: 'pem', type: 'spki' }).toString();
const PRIVATE_PEM = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();

function manifestFor(id: string, extra: Partial<PluginManifest> = {}): PluginManifest {
  return {
    id,
    nameAr: id === 'manufacturing' ? 'التصنيع' : 'حزمة العلف',
    nameEn: id === 'manufacturing' ? 'Manufacturing' : 'Feed pack',
    version: '1.0.0',
    pluginApi: 1,
    coreMin: '0.0.1',
    permissions: [{ code: `plugin.${id}.view`, nameAr: 'عرض', nameEn: 'View' }],
    requires: [],
    migrations: ['0001_init.sql'],
    screens: [{ id: 'main', titleAr: `شاشة ${id}`, type: 'list', endpoint: 'items' }],
    ...extra,
  };
}

function packageFor(manifest: PluginManifest): Buffer {
  return writePluginPackage(manifest, {
    'plugin.js': `module.exports = { activate: () => ({ routes: [{ method: 'GET', path: 'items', permission: 'plugin.${manifest.id}.view', handler: () => [] }] }) };`,
    'migrations/0001_init.sql': 'CREATE TABLE IF NOT EXISTS items (id uuid primary key);',
  });
}

class FakeStore {
  plugins: InstalledPlugin[] = [];

  async list(): Promise<InstalledPlugin[]> {
    return this.plugins.map((plugin) => ({ ...plugin, companies: [...plugin.companies] }));
  }
  async get(id: string) {
    return (await this.list()).find((plugin) => plugin.id === id) ?? null;
  }
  async recordInstalled(manifest: PluginManifest) {
    const existing = this.plugins.find((plugin) => plugin.id === manifest.id);
    if (existing) {
      existing.version = manifest.version;
      existing.manifest = manifest;
      return;
    }
    this.plugins.push({
      id: manifest.id,
      nameAr: manifest.nameAr,
      nameEn: manifest.nameEn,
      version: manifest.version,
      pluginApi: manifest.pluginApi,
      coreMin: manifest.coreMin,
      manifest,
      isActive: true,
      installedAt: new Date(),
      companies: [],
    });
  }
  async setActive(id: string, isActive: boolean) {
    const plugin = this.plugins.find((row) => row.id === id);
    if (plugin) plugin.isActive = isActive;
  }
  async forget(id: string) {
    this.plugins = this.plugins.filter((plugin) => plugin.id !== id);
  }
  async dependantsOf(id: string) {
    return this.plugins.filter((plugin) => (plugin.manifest.requires ?? []).includes(id)).map((plugin) => plugin.id);
  }
  async enableForCompany(id: string, companyId: string, details: { expiresAt: Date | null }) {
    const plugin = this.plugins.find((row) => row.id === id);
    if (!plugin) return;
    const row = plugin.companies.find((company) => company.companyId === companyId);
    if (row) {
      row.enabled = true;
      row.expiresAt = details.expiresAt;
      return;
    }
    plugin.companies.push({ companyId, enabled: true, activatedAt: new Date(), expiresAt: details.expiresAt });
  }
  async disableForCompany(id: string, companyId: string) {
    const plugin = this.plugins.find((row) => row.id === id);
    const row = plugin?.companies.find((company) => company.companyId === companyId);
    if (row) row.enabled = false;
  }
  async enabledForCompany(companyId: string, now: Date = new Date()) {
    return (await this.list()).filter((plugin) => {
      if (!plugin.isActive) return false;
      const row = plugin.companies.find((company) => company.companyId === companyId);
      if (!row || !row.enabled) return false;
      return !row.expiresAt || row.expiresAt.getTime() >= now.getTime();
    });
  }
  async isEnabledForCompany(id: string, companyId: string, now: Date = new Date()) {
    return (await this.enabledForCompany(companyId, now)).some((plugin) => plugin.id === id);
  }
}

class FakeRuntime {
  loaded: string[] = [];
  unloaded: string[] = [];
  load(plugin: InstalledPlugin) {
    this.loaded.push(plugin.id);
    return [];
  }
  unload(id: string) {
    this.unloaded.push(id);
  }
  isLoaded(id: string) {
    return this.loaded.includes(id) && !this.unloaded.includes(id);
  }
}

class FakeDatabase {
  migrations: { pluginId: string; names: string[] }[] = [];
  dropped: string[] = [];
  async applyMigrations(pluginId: string, migrations: { name: string }[]) {
    this.migrations.push({ pluginId, names: migrations.map((migration) => migration.name) });
    return { applied: migrations.map((migration) => migration.name), skipped: [] };
  }
  async dropSchema(pluginId: string) {
    this.dropped.push(pluginId);
  }
}

class FakePrisma {
  permissions = new Set<string>();
  permission = {
    upsert: async ({ where }: { where: { code: string } }) => {
      this.permissions.add(where.code);
      return {};
    },
    deleteMany: async ({ where }: { where: { code: { startsWith: string } } }) => {
      for (const code of [...this.permissions]) {
        if (code.startsWith(where.code.startsWith)) this.permissions.delete(code);
      }
      return { count: 1 };
    },
  };
}

function build() {
  const store = new FakeStore();
  const runtime = new FakeRuntime();
  const database = new FakeDatabase();
  const prisma = new FakePrisma();
  const service = new PluginService(
    store as never,
    runtime as never,
    database as never,
    { trustedIssuerPems: () => [PUBLIC_PEM] } as never,
    prisma as never,
  );
  return { store, runtime, database, prisma, service };
}

describe('the add-on frame', () => {
  let home: string;
  let inbox: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'kayan-plugins-'));
    inbox = mkdtempSync(join(tmpdir(), 'kayan-addons-inbox-'));
    process.env.KAYAN_PLUGINS_DIR = home;
    process.env.KAYAN_ADDONS_INBOX = inbox;
  });

  afterEach(() => {
    delete process.env.KAYAN_PLUGINS_DIR;
    delete process.env.KAYAN_ADDONS_INBOX;
    rmSync(home, { recursive: true, force: true });
    rmSync(inbox, { recursive: true, force: true });
  });

  it('installs the package an add-on Setup left in the inbox, with nobody signed in', async () => {
    const { service, store, database } = build();
    writeFileSync(join(inbox, 'manufacturing-1.0.0.kplugin'), packageFor(manifestFor('manufacturing')));

    const result = await service.reconcileInbox();

    expect(result.installed).toEqual([{ file: 'manufacturing-1.0.0.kplugin', id: 'manufacturing', version: '1.0.0' }]);
    expect((await store.list()).map((plugin) => plugin.id)).toEqual(['manufacturing']);
    expect(database.migrations).toEqual([{ pluginId: 'manufacturing', names: ['0001_init.sql'] }]);
    // The package leaves the inbox, so the next start does not install it twice.
    expect(existsSync(join(inbox, 'manufacturing-1.0.0.kplugin'))).toBe(false);
    expect(existsSync(join(inbox, 'installed', 'manufacturing-1.0.0.kplugin'))).toBe(true);
  });

  it('puts a refused package aside with the reason it was refused, in the words the screen uses', async () => {
    const { service, store } = build();
    writeFileSync(join(inbox, 'feed-pack-1.0.0.kplugin'), packageFor(manifestFor('feed-pack', { requires: ['manufacturing'] })));

    const result = await service.reconcileInbox();

    expect(result.installed).toEqual([]);
    expect(result.failed.map((item) => item.file)).toEqual(['feed-pack-1.0.0.kplugin']);
    expect(await store.list()).toEqual([]);
    const reason = readFileSync(join(inbox, 'failed', 'feed-pack-1.0.0.kplugin.reason.txt'), 'utf8');
    expect(reason).toContain('محتاجة إضافة «manufacturing»');
    // It is not retried on every start: a package that cannot install would
    // otherwise write the same warning on every boot for ever.
    expect(existsSync(join(inbox, 'failed', 'feed-pack-1.0.0.kplugin'))).toBe(true);
    expect(existsSync(join(inbox, 'feed-pack-1.0.0.kplugin'))).toBe(false);
  });

  it('starts normally when there is no inbox at all', async () => {
    const { service } = build();
    rmSync(inbox, { recursive: true, force: true });
    await expect(service.onModuleInit()).resolves.toBeUndefined();
    expect(await service.reconcileInbox()).toEqual({ installed: [], failed: [] });
  });

  it('installs two add-ons side by side, each in its own folder and its own schema', async () => {
    const { service, database } = build();

    await service.install(packageFor(manifestFor('manufacturing')), 'owner');
    await service.install(packageFor(manifestFor('feed-pack', { requires: ['manufacturing'] })), 'owner');

    expect(existsSync(join(home, 'manufacturing', 'plugin.js'))).toBe(true);
    expect(existsSync(join(home, 'feed-pack', 'plugin.js'))).toBe(true);
    expect(readFileSync(join(home, 'feed-pack', 'migrations', '0001_init.sql'), 'utf8')).toContain('CREATE TABLE');
    // Each add-on's migrations run under its own id, which is what selects the
    // schema: two add-ons can both create a table called `items`.
    expect(database.migrations).toEqual([
      { pluginId: 'manufacturing', names: ['0001_init.sql'] },
      { pluginId: 'feed-pack', names: ['0001_init.sql'] },
    ]);
  });

  it('refuses an add-on whose requirement is not installed, and says which one to install', async () => {
    const { service } = build();
    await expect(service.install(packageFor(manifestFor('feed-pack', { requires: ['manufacturing'] })), 'owner')).rejects.toThrow(
      /محتاجة إضافة «manufacturing» تكون مركبة/,
    );
  });

  it('refuses a package built for a newer program and leaves nothing behind', async () => {
    const { service, store } = build();
    await expect(
      service.install(packageFor(manifestFor('manufacturing', { coreMin: '99.0.0' })), 'owner'),
    ).rejects.toThrow(/الإصلاح: حدّث البرنامج/);
    expect(await store.list()).toEqual([]);
    expect(existsSync(join(home, 'manufacturing'))).toBe(false);
  });

  it('enables an add-on for one company only, and shows its screens to that company alone', async () => {
    const { service } = build();
    await service.install(packageFor(manifestFor('manufacturing')), 'owner');
    const key = mintPluginKey({ v: 1, kind: 'PLUGIN', plugin: 'manufacturing', company: 'company-a' }, PRIVATE_PEM);

    await service.activate('manufacturing', 'company-a', key, 'owner');

    expect((await service.screensForCompany('company-a')).map((screen) => screen.pluginId)).toEqual(['manufacturing']);
    expect(await service.screensForCompany('company-b')).toEqual([]);
  });

  it('sends each screen\'s own permission to the shell, and null when the add-on gates the whole screen', async () => {
    const { service } = build();
    await service.install(
      packageFor(
        manifestFor('manufacturing', {
          screens: [
            { id: 'boms', titleAr: 'قوائم المواد', type: 'list', endpoint: 'boms', permission: 'plugin.manufacturing.view' },
            { id: 'reports', titleAr: 'تقارير التصنيع', type: 'list', endpoint: 'reports' },
          ],
        }),
      ),
      'owner',
    );
    await service.activate(
      'manufacturing',
      'company-a',
      mintPluginKey({ v: 1, kind: 'PLUGIN', plugin: 'manufacturing', company: 'company-a' }, PRIVATE_PEM),
      'owner',
    );

    const screens = await service.screensForCompany('company-a');
    expect(screens.map((screen) => [screen.id, screen.permission])).toEqual([
      ['boms', 'plugin.manufacturing.view'],
      ['reports', null],
    ]);
  });

  it('sends the actions each list screen declares, so the shell can draw them as buttons', async () => {
    const { service } = build();
    await service.install(
      packageFor(
        manifestFor('manufacturing', {
          screens: [
            {
              id: 'orders',
              titleAr: 'أوامر التصنيع',
              type: 'list',
              endpoint: 'orders',
              columns: [{ key: 'number', labelAr: 'الرقم' }],
              actions: ['new-order'],
              rowActions: [{ screen: 'change-status', field: 'number', from: 'number' }],
            },
            { id: 'new-order', titleAr: 'أمر جديد', type: 'form', endpoint: 'orders', fields: [{ key: 'qty', labelAr: 'الكمية', type: 'number' }] },
            {
              id: 'change-status',
              titleAr: 'تغيير الحالة',
              type: 'form',
              endpoint: 'orders',
              fields: [{ key: 'number', labelAr: 'الرقم', type: 'text' }],
            },
          ],
        }),
      ),
      'owner',
    );
    await service.activate(
      'manufacturing',
      'company-a',
      mintPluginKey({ v: 1, kind: 'PLUGIN', plugin: 'manufacturing', company: 'company-a' }, PRIVATE_PEM),
      'owner',
    );

    const screens = await service.screensForCompany('company-a');
    expect(screens[0].actions).toEqual(['new-order']);
    expect(screens[0].rowActions).toEqual([
      { screen: 'change-status', field: 'number', from: 'number' },
    ]);
    // A form declares no actions of its own: it is one.
    expect(screens[1].actions).toBeUndefined();
  });

  it('refuses to activate a pack whose requirement is not enabled for the same company', async () => {
    const { service } = build();
    await service.install(packageFor(manifestFor('manufacturing')), 'owner');
    await service.install(packageFor(manifestFor('feed-pack', { requires: ['manufacturing'] })), 'owner');
    const key = mintPluginKey({ v: 1, kind: 'PLUGIN', plugin: 'feed-pack', company: 'company-a' }, PRIVATE_PEM);

    await expect(service.activate('feed-pack', 'company-a', key, 'owner')).rejects.toThrow(
      /محتاجة إضافة «التصنيع» تكون مفعّلة لنفس الشركة/,
    );
  });

  it('activates the pack once its requirement is enabled, and then both work', async () => {
    const { service } = build();
    await service.install(packageFor(manifestFor('manufacturing')), 'owner');
    await service.install(packageFor(manifestFor('feed-pack', { requires: ['manufacturing'] })), 'owner');
    await service.activate(
      'manufacturing',
      'company-a',
      mintPluginKey({ v: 1, kind: 'PLUGIN', plugin: 'manufacturing', company: 'company-a' }, PRIVATE_PEM),
      'owner',
    );
    await service.activate(
      'feed-pack',
      'company-a',
      mintPluginKey({ v: 1, kind: 'PLUGIN', plugin: 'feed-pack', company: 'company-a' }, PRIVATE_PEM),
      'owner',
    );

    expect((await service.screensForCompany('company-a')).map((screen) => screen.pluginId)).toEqual([
      'feed-pack',
      'manufacturing',
    ]);
  });

  it('refuses a key signed for another company', async () => {
    const { service } = build();
    await service.install(packageFor(manifestFor('manufacturing')), 'owner');
    const key = mintPluginKey({ v: 1, kind: 'PLUGIN', plugin: 'manufacturing', company: 'company-b' }, PRIVATE_PEM);
    await expect(service.activate('manufacturing', 'company-a', key, 'owner')).rejects.toThrow(/صادر لشركة تانية/);
  });

  it('refuses to remove an add-on another installed add-on requires', async () => {
    const { service } = build();
    await service.install(packageFor(manifestFor('manufacturing')), 'owner');
    await service.install(packageFor(manifestFor('feed-pack', { requires: ['manufacturing'] })), 'owner');

    await expect(service.remove('manufacturing', { dropData: false }, 'owner')).rejects.toThrow(
      /محتاجاها.*ابدأ بإزالة/s,
    );
  });

  it('keeps an add-on\'s data on removal unless the administrator asks for it to go', async () => {
    const { service, database } = build();
    await service.install(packageFor(manifestFor('manufacturing')), 'owner');

    await service.remove('manufacturing', { dropData: false }, 'owner');
    expect(database.dropped).toEqual([]);

    await service.install(packageFor(manifestFor('manufacturing')), 'owner');
    await service.remove('manufacturing', { dropData: true }, 'owner');
    expect(database.dropped).toEqual(['manufacturing']);
  });

  it('gives two add-ons the same screen id without a collision: each is named by its own add-on', async () => {
    const { service } = build();
    await service.install(packageFor(manifestFor('manufacturing')), 'owner');
    await service.install(packageFor(manifestFor('pos-extra')), 'owner');
    for (const id of ['manufacturing', 'pos-extra']) {
      await service.activate(id, 'company-a', mintPluginKey({ v: 1, kind: 'PLUGIN', plugin: id, company: 'company-a' }, PRIVATE_PEM), 'owner');
    }

    const screens = await service.screensForCompany('company-a');
    expect(screens.map((screen) => `${screen.pluginId}/${screen.id}`)).toEqual([
      'manufacturing/main',
      'pos-extra/main',
    ]);
  });

  it('writes the add-on\'s permissions into the catalogue, and takes them away with it', async () => {
    const { service, prisma } = build();
    await service.install(packageFor(manifestFor('manufacturing')), 'owner');
    expect([...prisma.permissions]).toEqual(['plugin.manufacturing.view']);

    await service.remove('manufacturing', { dropData: false }, 'owner');
    expect([...prisma.permissions]).toEqual([]);
  });
});
