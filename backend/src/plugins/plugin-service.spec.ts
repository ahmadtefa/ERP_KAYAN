import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { mintPluginKey } from './plugin-activation-key';
import { PluginManifest } from './plugin-manifest';
import { writePluginPackage } from './plugin-package';
import { signPluginPackage } from './plugin-signature';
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

const PACKAGE_FILES = (manifest: PluginManifest) => ({
  'plugin.js': `module.exports = { activate: () => ({ routes: [{ method: 'GET', path: 'items', permission: 'plugin.${manifest.id}.view', handler: () => [] }] }) };`,
  'migrations/0001_init.sql': 'CREATE TABLE IF NOT EXISTS items (id uuid primary key);',
});

/** A package signed by the vendor key the service trusts. */
function packageFor(manifest: PluginManifest): Buffer {
  const files = PACKAGE_FILES(manifest);
  const signature = signPluginPackage(manifest, files, privateKey, `pkg_${manifest.id}`);
  return writePluginPackage(manifest, files, signature);
}

/** A package built before signing existed. */
function unsignedPackageFor(manifest: PluginManifest): Buffer {
  return writePluginPackage(manifest, PACKAGE_FILES(manifest));
}

class FakeStore {
  plugins: InstalledPlugin[] = [];

  async list(): Promise<InstalledPlugin[]> {
    return this.plugins.map((plugin) => ({ ...plugin, companies: [...plugin.companies] }));
  }
  async get(id: string) {
    return (await this.list()).find((plugin) => plugin.id === id) ?? null;
  }
  async recordInstalled(manifest: PluginManifest, unsigned = false) {
    const existing = this.plugins.find((plugin) => plugin.id === manifest.id);
    if (existing) {
      existing.version = manifest.version;
      existing.manifest = manifest;
      existing.unsigned = unsigned;
      return;
    }
    this.plugins.push({
      id: manifest.id,
      unsigned,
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
  /// The add-ons whose code the program cannot run: a package built for a newer
  /// program, or a build that changed what the loader accepts.
  refuses = new Set<string>();
  load(plugin: InstalledPlugin) {
    if (this.refuses.has(plugin.id)) {
      throw new Error(`الإضافة «${plugin.id}» بتحتاج وظيفة مش موجودة في نسخة البرنامج دي`);
    }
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
  /** The add-on settings rows, by company: what an activation wrote. */
  settings = new Map<string, Record<string, unknown>>();
  async applyMigrations(pluginId: string, migrations: { name: string }[]) {
    this.migrations.push({ pluginId, names: migrations.map((migration) => migration.name) });
    return { applied: migrations.map((migration) => migration.name), skipped: [] };
  }
  async dropSchema(pluginId: string) {
    this.dropped.push(pluginId);
  }
  /**
   * The add-on's own schema, as the settings seed sees it: one settings row per
   * company, written with the columns it resolved.
   */
  async withSchema<T>(
    _pluginId: string,
    companyId: string,
    work: (query: {
      rows: (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;
      run: (sql: string, params?: unknown[]) => Promise<unknown>;
    }) => Promise<T>,
  ): Promise<T> {
    const settings = this.settings;
    const query = {
      rows: async (sql: string, params: unknown[] = []) => {
        if (!sql.includes('settings_all')) return [];
        const row = settings.get(String(params[0] ?? companyId));
        return row ? [row] : [];
      },
      run: async (sql: string, params: unknown[] = []) => {
        const row = { ...(settings.get(String(params[0])) ?? {}) };
        if (sql.includes('INSERT INTO settings_all')) {
          const named = sql
            .slice(sql.indexOf('settings_all (') + 'settings_all ('.length, sql.indexOf(')'))
            .split(',')
            .map((name) => name.trim());
          named.forEach((column, index) => {
            row[column] = params[index];
          });
        } else {
          const columns = [...sql.matchAll(/([a-z_]+) = \$\d+/g)].map((match) => match[1]);
          columns.forEach((column, index) => {
            row[column] = params[index + 1];
          });
        }
        settings.set(String(params[0]), row);
        return { rowCount: 1 };
      },
    };
    return work(query);
  }
}

interface FakeRole {
  id: string;
  companyId: string | null;
  code: string;
  nameAr: string;
  nameEn: string;
  isActive: boolean;
  isSystem: boolean;
  deletedAt: Date | null;
  permissions: string[];
}

class FakePrisma {
  /// The core codes this build ships. The real catalogue always holds them, so
  /// a role may name them without an add-on writing them first.
  static readonly core = new Set<string>([
    'inventory.items.read',
    'inventory.stock.adjust',
    'parties.customers.read',
    'sales.invoices.create',
    'sales.invoices.post',
  ]);

  /// The company's chart of accounts, as the settings seed reads it.
  accounts: {
    id: string;
    code: string;
    nameAr: string;
    type: string;
    isPostable: boolean;
  }[] = [];
  account = {
    findMany: async () => this.accounts,
  };

  /// What the add-ons wrote into the catalogue.
  permissions = new Set<string>();
  roles: FakeRole[] = [];
  private nextRole = 1;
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
    // The catalogue is what a role is built from; the id is the code here so a
    // test can read a role's permissions as the codes it holds.
    // A code the catalogue does not know is not returned, exactly as in the
    // real table: a role built from it would silently hold less than declared.
    findMany: async ({ where }: { where: { code: { in: string[] } } }) =>
      where.code.in
        .filter((code) => FakePrisma.core.has(code) || this.permissions.has(code))
        .map((code) => ({ id: code, code })),
  };
  role = {
    findFirst: async ({ where }: { where: { companyId: string; code: string } }) =>
      this.roles.find((role) => role.companyId === where.companyId && role.code === where.code) ?? null,
    create: async ({ data }: { data: Record<string, unknown> }) => {
      const create = (data.rolePermissions as { create?: { permissionId: string }[] })?.create ?? [];
      const role: FakeRole = {
        id: `role-${this.nextRole++}`,
        companyId: (data.companyId as string) ?? null,
        code: String(data.code),
        nameAr: String(data.nameAr),
        nameEn: String(data.nameEn),
        isActive: data.isActive !== false,
        isSystem: data.isSystem === true,
        deletedAt: null,
        permissions: create.map((grant) => grant.permissionId),
      };
      this.roles.push(role);
      return role;
    },
    updateMany: async ({
      where,
      data,
    }: {
      where: { companyId?: string; code?: { in: string[] }; isSystem?: boolean; isActive?: boolean; deletedAt?: null };
      data: { isActive: boolean };
    }) => {
      let count = 0;
      for (const role of this.roles) {
        if (where.companyId !== undefined && role.companyId !== where.companyId) continue;
        if (where.code?.in && !where.code.in.includes(role.code)) continue;
        if (where.isSystem === false && role.isSystem) continue;
        if (where.isActive === true && !role.isActive) continue;
        if (where.deletedAt === null && role.deletedAt !== null) continue;
        role.isActive = data.isActive;
        count += 1;
      }
      return { count };
    },
  };
}


/**
 * A maintenance package carrying its roles.
 *
 * The capabilities are declared because a role may only hand out the core
 * permissions those capabilities need: reading an item and raising an invoice.
 */
function maintenanceManifest(): PluginManifest {
  return manifestFor('maintenance', {
    coreCapabilities: ['masterdata.read', 'sales.invoice.create'],
    roles: maintenanceRoles(),
  });
}

/** The roles a maintenance package declares, as the manifest parser would hand them over. */
function maintenanceRoles(): PluginManifest['roles'] {
  return [
    {
      code: 'MAINTENANCE_TECHNICIAN',
      nameAr: 'فني صيانة',
      nameEn: 'Maintenance technician',
      permissions: ['plugin.maintenance.view', 'inventory.items.read'],
    },
    {
      code: 'MAINTENANCE_MANAGER',
      nameAr: 'مدير صيانة',
      nameEn: 'Maintenance manager',
      permissions: ['plugin.maintenance.view', 'sales.invoices.post'],
    },
  ];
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

describe('add-on package signatures at install', () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'kayan-plugins-sign-'));
    process.env.KAYAN_PLUGINS_DIR = home;
  });
  afterEach(() => {
    delete process.env.KAYAN_PLUGINS_DIR;
    rmSync(home, { recursive: true, force: true });
  });

  it('installs a package signed by the vendor key without asking anything', async () => {
    const { service, store } = build();
    const result = await service.install(packageFor(manifestFor('manufacturing')), 'owner');
    expect(result.unsignedAccepted).toBe(false);
    const [installed] = await store.list();
    expect(installed.id).toBe('manufacturing');
    // The screen has to say which add-ons came from a signed package and which did not.
    expect(installed.unsigned).toBe(false);
  });

  it('refuses an unsigned package by default and installs nothing', async () => {
    const { service, store } = build();
    await expect(service.install(unsignedPackageFor(manifestFor('manufacturing')), 'owner')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'PLUGIN_SIGNATURE_MISSING' }),
    });
    expect(await store.list()).toEqual([]);
  });

  it('installs an unsigned package when the owner confirmed that one file', async () => {
    const { service, store } = build();
    const result = await service.install(unsignedPackageFor(manifestFor('manufacturing')), 'owner', {
      allowUnsigned: true,
    });
    expect(result.unsignedAccepted).toBe(true);
    const [installed] = await store.list();
    expect(installed.id).toBe('manufacturing');
    expect(installed.unsigned).toBe(true); // recorded, so the add-ons screen shows it
  });

  it('never installs a package signed by another key, even when confirmed', async () => {
    const { service, store } = build();
    const other = generateKeyPairSync('ed25519');
    const manifest = manifestFor('manufacturing');
    const files = PACKAGE_FILES(manifest);
    const signature = signPluginPackage(manifest, files, other.privateKey, 'pkg_stranger');
    await expect(
      service.install(writePluginPackage(manifest, files, signature), 'owner', { allowUnsigned: true }),
    ).rejects.toMatchObject({ response: expect.objectContaining({ code: 'PLUGIN_SIGNATURE_INVALID' }) });
    expect(await store.list()).toEqual([]);
  });

  it('refuses a package whose bytes were changed after signing', async () => {
    const { service, store } = build();
    const manifest = manifestFor('manufacturing');
    const files = PACKAGE_FILES(manifest);
    const signature = signPluginPackage(manifest, files, privateKey, 'pkg_manufacturing');
    const tampered = { ...files, 'plugin.js': `${files['plugin.js']}\n// added later` };
    await expect(
      service.install(writePluginPackage(manifest, tampered, signature), 'owner', { allowUnsigned: true }),
    ).rejects.toMatchObject({ response: expect.objectContaining({ code: 'PLUGIN_SIGNATURE_INVALID' }) });
    expect(await store.list()).toEqual([]);
  });
});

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

  it('refuses to enable an add-on whose code this program cannot run, and says why', async () => {
    const { service, store, runtime } = build();
    await service.install(packageFor(manifestFor('manufacturing')), 'owner');
    // What a restart leaves behind when the program cannot run the add-on's
    // code: the registry says stopped, and the code is not loaded.
    await store.setActive('manufacturing', false);
    runtime.unload('manufacturing');
    runtime.refuses.add('manufacturing');
    const key = mintPluginKey({ v: 1, kind: 'PLUGIN', plugin: 'manufacturing', company: 'company-a' }, PRIVATE_PEM);

    await expect(service.activate('manufacturing', 'company-a', key, 'owner')).rejects.toThrow(
      /مش بيشتغل على نسخة البرنامج دي/,
    );

    // Nothing was enabled, so the screen cannot claim it was, and no menu is
    // promised for a company that would never see one.
    expect(await store.enabledForCompany('company-a')).toEqual([]);
    expect(await service.screensForCompany('company-a')).toEqual([]);
    expect((await store.get('manufacturing'))?.isActive).toBe(false);
  });

  it('brings a stopped add-on back when its code loads again, and then shows its screens', async () => {
    const { service, store, runtime } = build();
    await service.install(packageFor(manifestFor('manufacturing')), 'owner');
    await store.setActive('manufacturing', false);
    runtime.unload('manufacturing');
    const key = mintPluginKey({ v: 1, kind: 'PLUGIN', plugin: 'manufacturing', company: 'company-a' }, PRIVATE_PEM);

    await service.activate('manufacturing', 'company-a', key, 'owner');

    expect((await store.get('manufacturing'))?.isActive).toBe(true);
    expect((await service.screensForCompany('company-a')).map((screen) => screen.pluginId)).toEqual(['manufacturing']);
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

  it('creates the roles the add-on brings when it is activated, with exactly the permissions it declared', async () => {
    const { service, prisma } = build();
    await service.install(packageFor(maintenanceManifest()), 'owner');
    const activated = await service.activate(
      'maintenance',
      'company-a',
      mintPluginKey({ v: 1, kind: 'PLUGIN', plugin: 'maintenance', company: 'company-a' }, PRIVATE_PEM),
      'owner',
    );

    expect(activated.roles).toEqual(['MAINTENANCE_TECHNICIAN', 'MAINTENANCE_MANAGER']);
    expect(prisma.roles.map((role) => [role.companyId, role.code, role.nameAr, role.isActive])).toEqual([
      ['company-a', 'MAINTENANCE_TECHNICIAN', 'فني صيانة', true],
      ['company-a', 'MAINTENANCE_MANAGER', 'مدير صيانة', true],
    ]);
    expect(prisma.roles[0].permissions).toEqual(['plugin.maintenance.view', 'inventory.items.read']);
    // The company's own role, not a system one: it may be renamed or tuned.
    expect(prisma.roles.every((role) => role.isSystem === false)).toBe(true);
  });

  it('creates nothing the second time: activation is idempotent', async () => {
    const { service, prisma } = build();
    await service.install(packageFor(maintenanceManifest()), 'owner');
    const key = mintPluginKey({ v: 1, kind: 'PLUGIN', plugin: 'maintenance', company: 'company-a' }, PRIVATE_PEM);
    await service.activate('maintenance', 'company-a', key, 'owner');
    const second = await service.activate('maintenance', 'company-a', key, 'owner');

    expect(second.roles).toEqual([]);
    expect(prisma.roles).toHaveLength(2);
  });

  it('switches the roles off when the add-on is switched off, without deleting them', async () => {
    const { service, prisma } = build();
    await service.install(packageFor(maintenanceManifest()), 'owner');
    const key = mintPluginKey({ v: 1, kind: 'PLUGIN', plugin: 'maintenance', company: 'company-a' }, PRIVATE_PEM);
    await service.activate('maintenance', 'company-a', key, 'owner');

    const off = await service.deactivate('maintenance', 'company-a', 'owner');

    expect(off.rolesStopped).toBe(2);
    expect(prisma.roles.map((role) => role.isActive)).toEqual([false, false]);
    // Off, not deleted: the people who held them keep their assignment.
    expect(prisma.roles).toHaveLength(2);
  });

  it('gives an upgrade\'s new roles to a company that already has the add-on on', async () => {
    const { service, prisma } = build();
    // The version the company installed first declared no roles.
    await service.install(packageFor(manifestFor('maintenance', { version: '1.0.0' })), 'owner');
    await service.activate(
      'maintenance',
      'company-a',
      mintPluginKey({ v: 1, kind: 'PLUGIN', plugin: 'maintenance', company: 'company-a' }, PRIVATE_PEM),
      'owner',
    );
    expect(prisma.roles).toHaveLength(0);

    // The upgrade arrives with the roles, and nobody has to switch the add-on
    // off and on again to be offered them.
    const upgraded = await service.install(
      packageFor(
        manifestFor('maintenance', {
          version: '1.1.0',
          coreCapabilities: ['masterdata.read', 'sales.invoice.create'],
          roles: maintenanceRoles(),
        }),
      ),
      'owner',
    );

    expect(upgraded.rolesCreated).toBe(2);
    expect(prisma.roles.map((role) => role.code)).toEqual(['MAINTENANCE_TECHNICIAN', 'MAINTENANCE_MANAGER']);
  });

  it('an upgrade writes the permissions the new roles need before it builds them', async () => {
    const { service, prisma } = build();
    // The version the company runs knows nothing about the two report rights.
    await service.install(packageFor(manifestFor('maintenance', { version: '1.0.0' })), 'owner');
    await service.activate(
      'maintenance',
      'company-a',
      mintPluginKey({ v: 1, kind: 'PLUGIN', plugin: 'maintenance', company: 'company-a' }, PRIVATE_PEM),
      'owner',
    );
    expect(prisma.permissions.has('plugin.maintenance.reports.profit')).toBe(false);

    const upgraded = await service.install(
      packageFor(
        manifestFor('maintenance', {
          version: '1.3.0',
          coreCapabilities: ['masterdata.read'],
          permissions: [
            { code: 'plugin.maintenance.view', nameAr: 'عرض', nameEn: 'View' },
            { code: 'plugin.maintenance.reports.operations', nameAr: 'تقارير التشغيل', nameEn: 'Operations reports' },
            { code: 'plugin.maintenance.reports.profit', nameAr: 'تقارير الربحية', nameEn: 'Profitability reports' },
          ],
          roles: [
            {
              code: 'MAINTENANCE_MANAGER',
              nameAr: 'مدير صيانة',
              nameEn: 'Maintenance manager',
              permissions: [
                'plugin.maintenance.reports.operations',
                'plugin.maintenance.reports.profit',
                'inventory.items.read',
              ],
            },
          ],
        }),
      ),
      'owner',
    );

    // The rights land in the catalogue, so an administrator can grant them like
    // any other, and the role that names them actually holds them.
    expect(upgraded.rolesCreated).toBe(1);
    expect([...prisma.permissions]).toEqual(
      expect.arrayContaining(['plugin.maintenance.reports.operations', 'plugin.maintenance.reports.profit']),
    );
    const manager = prisma.roles.find((role) => role.code === 'MAINTENANCE_MANAGER')!;
    expect(manager.permissions).toEqual([
      'plugin.maintenance.reports.operations',
      'plugin.maintenance.reports.profit',
      'inventory.items.read',
    ]);
  });

  it('leaves a role the company already has exactly as it was', async () => {
    const { service, prisma } = build();
    await service.install(packageFor(maintenanceManifest()), 'owner');
    prisma.roles.push({
      id: 'theirs',
      companyId: 'company-a',
      code: 'MAINTENANCE_TECHNICIAN',
      nameAr: 'فني الصيانة بتاعنا',
      nameEn: 'Our technician',
      isActive: true,
      isSystem: false,
      deletedAt: null,
      permissions: ['plugin.maintenance.view'],
    });

    const activated = await service.activate(
      'maintenance',
      'company-a',
      mintPluginKey({ v: 1, kind: 'PLUGIN', plugin: 'maintenance', company: 'company-a' }, PRIVATE_PEM),
      'owner',
    );

    expect(activated.roles).toEqual(['MAINTENANCE_MANAGER']);
    const theirs = prisma.roles.find((role) => role.id === 'theirs')!;
    expect(theirs.nameAr).toBe('فني الصيانة بتاعنا');
    expect(theirs.permissions).toEqual(['plugin.maintenance.view']);
    expect(prisma.roles).toHaveLength(2);
  });

  it('never touches another company\'s roles', async () => {
    const { service, prisma } = build();
    await service.install(packageFor(maintenanceManifest()), 'owner');
    prisma.roles.push({
      id: 'other-company',
      companyId: 'company-b',
      code: 'MAINTENANCE_TECHNICIAN',
      nameAr: 'فني صيانة',
      nameEn: 'Maintenance technician',
      isActive: true,
      isSystem: false,
      deletedAt: null,
      permissions: ['plugin.maintenance.view'],
    });
    const key = mintPluginKey({ v: 1, kind: 'PLUGIN', plugin: 'maintenance', company: 'company-a' }, PRIVATE_PEM);
    await service.activate('maintenance', 'company-a', key, 'owner');
    await service.deactivate('maintenance', 'company-a', 'owner');

    const other = prisma.roles.find((role) => role.id === 'other-company')!;
    expect(other.isActive).toBe(true);
    expect(prisma.roles.filter((role) => role.companyId === 'company-a')).toHaveLength(2);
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

  it('refuses at activation an add-on that cannot run beside one the company already has on', async () => {
    const { service } = build();
    await service.install(packageFor(manifestFor('manufacturing')), 'owner');
    await service.install(packageFor(manifestFor('manufacturing-pro', { conflicts: ['manufacturing'] })), 'owner');
    await service.activate(
      'manufacturing',
      'company-a',
      mintPluginKey({ v: 1, kind: 'PLUGIN', plugin: 'manufacturing', company: 'company-a' }, PRIVATE_PEM),
      'owner',
    );

    await expect(
      service.activate(
        'manufacturing-pro',
        'company-a',
        mintPluginKey({ v: 1, kind: 'PLUGIN', plugin: 'manufacturing-pro', company: 'company-a' }, PRIVATE_PEM),
        'owner',
      ),
    ).rejects.toThrow(/مفعّل عندها «التصنيع» بالفعل.*أوقف «التصنيع»/s);

    // And it was not switched on behind the refusal.
    expect((await service.screensForCompany('company-a')).map((screen) => screen.pluginId)).toEqual(['manufacturing']);
  });

  it('fills the add-on\'s posting accounts from the company\'s own chart', async () => {
    const { service, prisma, database } = build();
    prisma.accounts = [
      { id: 'a1', code: '01010301', nameAr: 'المخزون', type: 'ASSET', isPostable: true },
      { id: 'a2', code: '05020101', nameAr: 'الرواتب والأجور', type: 'EXPENSE', isPostable: true },
      { id: 'a3', code: '05020107', nameAr: 'المياه', type: 'EXPENSE', isPostable: true },
      { id: 'a4', code: '05020111', nameAr: 'الصيانة', type: 'EXPENSE', isPostable: true },
      { id: 'a5', code: '05020114', nameAr: 'مصروفات متنوعة', type: 'EXPENSE', isPostable: true },
      { id: 'a6', code: '05020123', nameAr: 'تقاوي وأسمدة', type: 'EXPENSE', isPostable: true },
    ];
    await service.install(packageFor(manifestFor('agriculture')), 'owner');
    await service.activate(
      'agriculture',
      'company-a',
      mintPluginKey({ v: 1, kind: 'PLUGIN', plugin: 'agriculture', company: 'company-a' }, PRIVATE_PEM),
      'owner',
    );
    // Every column the add-on posts to now names the company's own account, so
    // the first transfer after activation has somewhere to go.
    expect(database.settings.get('company-a')).toMatchObject({
      // Seed and fertiliser are an expense of the season, not the goods
      // inventory: a purchase debited to stock with no document behind it would
      // never reach the profit statement.
      seeds_account: '05020123',
      labor_account: '05020101',
      water_account: '05020107',
      equipment_account: '05020111',
      other_account: '05020114',
    });
  });

  it('switches the add-on on even when the chart lacks one of its accounts', async () => {
    const { service, prisma, database } = build();
    // No water account in this company's chart.
    prisma.accounts = [
      { id: 'a1', code: '01010301', nameAr: 'المخزون', type: 'ASSET', isPostable: true },
      { id: 'a2', code: '05020101', nameAr: 'الرواتب والأجور', type: 'EXPENSE', isPostable: true },
    ];
    await service.install(packageFor(manifestFor('agriculture')), 'owner');
    const activated = await service.activate(
      'agriculture',
      'company-a',
      mintPluginKey({ v: 1, kind: 'PLUGIN', plugin: 'agriculture', company: 'company-a' }, PRIVATE_PEM),
      'owner',
    );
    expect(activated.id).toBe('agriculture');
    const row = database.settings.get('company-a') ?? {};
    // What the chart does have is filled; what it does not stays empty for the
    // settings screen to show and for the person to pick.
    expect(row['labor_account']).toBe('05020101');
    expect(row['water_account']).toBeUndefined();
  });

  it('lets the add-on on once the one it conflicts with is switched off', async () => {
    const { service } = build();
    await service.install(packageFor(manifestFor('manufacturing')), 'owner');
    await service.install(packageFor(manifestFor('manufacturing-pro', { conflicts: ['manufacturing'] })), 'owner');
    await service.deactivate('manufacturing', 'company-a', 'owner');

    const activated = await service.activate(
      'manufacturing-pro',
      'company-a',
      mintPluginKey({ v: 1, kind: 'PLUGIN', plugin: 'manufacturing-pro', company: 'company-a' }, PRIVATE_PEM),
      'owner',
    );
    expect(activated.id).toBe('manufacturing-pro');
  });

  it('refuses «التصنيع» on a company that already runs «تصنيع متقدم» - the other direction', async () => {
    const { service } = build();
    await service.install(packageFor(manifestFor('manufacturing-pro', { conflicts: ['manufacturing'] })), 'owner');
    await service.install(packageFor(manifestFor('manufacturing', { conflicts: ['manufacturing-pro'] })), 'owner');
    await service.activate(
      'manufacturing-pro',
      'company-a',
      mintPluginKey({ v: 1, kind: 'PLUGIN', plugin: 'manufacturing-pro', company: 'company-a' }, PRIVATE_PEM),
      'owner',
    );

    await expect(
      service.activate(
        'manufacturing',
        'company-a',
        mintPluginKey({ v: 1, kind: 'PLUGIN', plugin: 'manufacturing', company: 'company-a' }, PRIVATE_PEM),
        'owner',
      ),
    ).rejects.toThrow(/مفعّل عندها «حزمة العلف» بالفعل.*أوقف «حزمة العلف»/s);

    expect((await service.screensForCompany('company-a')).map((screen) => screen.pluginId)).toEqual(['manufacturing-pro']);
  });

  it('ships the two manufacturing add-ons naming each other', () => {
    const read = (id: string) =>
      JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'addons', id, 'manifest.json'), 'utf8'));
    expect(read('manufacturing-pro').conflicts).toEqual(['manufacturing']);
    expect(read('manufacturing').conflicts).toEqual(['manufacturing-pro']);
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

describe('the add-ons a program ships with', () => {
  let home: string;
  let bundled: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'kayan-plugins-bundled-'));
    bundled = mkdtempSync(join(tmpdir(), 'kayan-bundled-'));
    process.env.KAYAN_PLUGINS_DIR = home;
    process.env.KAYAN_BUNDLED_ADDONS = bundled;
  });
  afterEach(() => {
    delete process.env.KAYAN_PLUGINS_DIR;
    delete process.env.KAYAN_BUNDLED_ADDONS;
    rmSync(home, { recursive: true, force: true });
    rmSync(bundled, { recursive: true, force: true });
  });

  it('installs the unsigned package the program carries, and says where it came from', async () => {
    writeFileSync(join(bundled, 'agriculture-1.0.0.kplugin'), unsignedPackageFor(manifestFor('agriculture')));
    const { service, store } = build();
    const result = await service.reconcileBundled('the program it was installed with');
    expect(result.failed).toEqual([]);
    expect(result.installed).toEqual([{ id: 'agriculture', version: '1.0.0' }]);
    const [installed] = await store.list();
    expect(installed.id).toBe('agriculture');
    // It is recorded as unsigned, so the screen can still say so.
    expect(installed.unsigned).toBe(true);
  });

  it('leaves a package already installed at that version alone', async () => {
    writeFileSync(join(bundled, 'agriculture-1.0.0.kplugin'), unsignedPackageFor(manifestFor('agriculture')));
    const { service } = build();
    await service.reconcileBundled('the program it was installed with');
    const again = await service.reconcileBundled('the program it was installed with');
    expect(again.installed).toEqual([]);
    expect(again.failed).toEqual([]);
  });

  it('upgrades the installed copy when the program carries a newer package', async () => {
    writeFileSync(join(bundled, 'agriculture-1.0.0.kplugin'), unsignedPackageFor(manifestFor('agriculture')));
    const { service } = build();
    await service.reconcileBundled('the program it was installed with');
    rmSync(join(bundled, 'agriculture-1.0.0.kplugin'));
    writeFileSync(
      join(bundled, 'agriculture-1.1.0.kplugin'),
      unsignedPackageFor(manifestFor('agriculture', { version: '1.1.0' })),
    );
    const upgraded = await service.reconcileBundled('the program it was installed with');
    expect(upgraded.installed).toEqual([{ id: 'agriculture', version: '1.1.0' }]);
  });

  it('a company whose activity the program carries opens with its screens, on the key alone', async () => {
    // What the Setup ships: the package is already on the machine, so nobody
    // runs a second installer. The key is still what switches it on for a
    // company, exactly as before.
    writeFileSync(join(bundled, 'agriculture-1.0.0.kplugin'), unsignedPackageFor(manifestFor('agriculture')));
    const { service } = build();
    await service.reconcileBundled('the program it was installed with');

    // Before the key: installed, and the company's screens are still closed.
    expect(await service.screensForCompany('company-a')).toEqual([]);

    const key = mintPluginKey({ v: 1, kind: 'PLUGIN', plugin: 'agriculture', company: 'company-a' }, PRIVATE_PEM);
    await service.activate('agriculture', 'company-a', key, 'owner');
    expect((await service.screensForCompany('company-a')).map((screen) => screen.pluginId)).toEqual(['agriculture']);
    // And only for the company the key names.
    expect(await service.screensForCompany('company-b')).toEqual([]);
  });

  it('does nothing when the program carries no add-ons folder', async () => {
    rmSync(bundled, { recursive: true, force: true });
    const { service } = build();
    await expect(service.reconcileBundled('the program it was installed with')).resolves.toEqual({
      installed: [],
      failed: [],
    });
  });
});
