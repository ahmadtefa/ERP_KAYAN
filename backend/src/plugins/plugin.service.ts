import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';

import { PrismaService } from '../common/prisma/prisma.service';
import { LicensingService } from '../modules/licensing/licensing.service';
import { PluginKeyError, verifyPluginKey } from './plugin-activation-key';
import { assertPluginCompatible } from './plugin-compat';
import { PluginDatabase } from './plugin-db.service';
import { PluginManifest, PluginManifestError, parseManifest } from './plugin-manifest';
import { PluginPackageError, readPluginPackage } from './plugin-package';
import { ensurePluginDirectory, pluginDirectory } from './plugin-paths';
import { PluginRuntime } from './plugin-runtime';
import { PluginStore } from './plugin-store';
import { coreVersion } from './plugin-version';

export interface PluginSummary {
  id: string;
  nameAr: string;
  nameEn: string;
  version: string;
  coreMin: string;
  isActive: boolean;
  installedAt: Date;
  requires: string[];
  screens: number;
  companies: { companyId: string; enabled: boolean; expiresAt: Date | null }[];
}

export interface PluginScreenForShell {
  pluginId: string;
  pluginNameAr: string;
  id: string;
  titleAr: string;
  type: string;
  endpoint: string;
  /** Null when the whole add-on is the gate: any enabled company member may open it. */
  permission: string | null;
  columns?: unknown;
  fields?: unknown;
}

/**
 * Install, remove and activate add-ons.
 *
 * The rule the whole file is built around: an add-on's data lives in its own
 * schema, so nothing here writes to a table that belongs to a company. Install
 * creates that schema and its tables; remove drops it only when the
 * administrator asks for the data to go with it. What the customer's books
 * contain is not this file's business.
 */
@Injectable()
export class PluginService {
  private readonly logger = new Logger('Plugins');

  constructor(
    private readonly store: PluginStore,
    private readonly runtime: PluginRuntime,
    private readonly database: PluginDatabase,
    private readonly licensing: LicensingService,
    private readonly prisma: PrismaService,
  ) {}

  async list(): Promise<PluginSummary[]> {
    const installed = await this.store.list();
    return installed.map((plugin) => ({
      id: plugin.id,
      nameAr: plugin.nameAr,
      nameEn: plugin.nameEn,
      version: plugin.version,
      coreMin: plugin.coreMin,
      isActive: plugin.isActive,
      installedAt: plugin.installedAt,
      requires: plugin.manifest.requires ?? [],
      screens: (plugin.manifest.screens ?? []).length,
      companies: plugin.companies.map((company) => ({
        companyId: company.companyId,
        enabled: company.enabled,
        expiresAt: company.expiresAt,
      })),
    }));
  }

  /** Installs a `.kplugin` package, or upgrades the copy already installed. */
  async install(packageBytes: Buffer, actor: string): Promise<{ id: string; version: string; applied: string[]; skipped: string[] }> {
    let parsed;
    try {
      parsed = readPluginPackage(packageBytes);
    } catch (error) {
      if (error instanceof PluginPackageError) throw new BadRequestException({ code: error.code, message: error.message });
      if (error instanceof PluginManifestError) throw new BadRequestException({ code: error.code, message: error.message });
      throw error;
    }
    const manifest = parsed.manifest;

    // Compatibility before anything is written: a refused package must leave
    // no folder, no schema and no registry row behind.
    try {
      assertPluginCompatible(manifest, coreVersion());
    } catch (error) {
      if (error instanceof PluginManifestError) throw new BadRequestException({ code: error.code, message: error.message });
      throw error;
    }

    const installed = await this.store.list();
    for (const required of manifest.requires ?? []) {
      if (!installed.some((plugin) => plugin.id === required)) {
        throw new ConflictException({
          code: 'PLUGIN_REQUIREMENT_MISSING',
          message:
            `الإضافة «${manifest.nameAr}» محتاجة إضافة «${required}» تكون مركبة على البرنامج الأول. ` +
            `الإصلاح: ركّب إضافة «${required}» ثم أعد تركيب «${manifest.nameAr}».`,
        });
      }
    }

    const directory = ensurePluginDirectory(manifest.id);
    mkdirSync(join(directory, 'migrations'), { recursive: true });
    for (const [name, content] of Object.entries(parsed.files)) {
      const target = join(directory, name);
      mkdirSync(join(target, '..'), { recursive: true });
      writeFileSync(target, content, 'utf8');
    }

    let migrations: { applied: string[]; skipped: string[] };
    try {
      migrations = await this.database.applyMigrations(
        manifest.id,
        manifest.migrations.map((name) => ({ name, sql: parsed.files[`migrations/${name}`] })),
      );
    } catch (error) {
      // The migration runner rolls back each file it starts; the copied files
      // go too, so a retry starts from the package and not a half-copied folder.
      rmSync(directory, { recursive: true, force: true });
      throw new BadRequestException({ code: 'PLUGIN_MIGRATION_FAILED', message: (error as Error).message });
    }

    await this.seedPermissions(manifest);
    await this.store.recordInstalled(manifest);

    // Reload from disk so the installed version is the one running, without a restart.
    const recorded = await this.store.get(manifest.id);
    if (recorded) {
      try {
        this.runtime.load(recorded);
      } catch (error) {
        await this.store.setActive(manifest.id, false);
        this.runtime.unload(manifest.id);
        throw new BadRequestException({
          code: 'PLUGIN_CODE_REJECTED',
          message: `${(error as Error).message} الإضافة اتسجلت لكنها متوقفة ومش شغالة لحد ما تتركب نسخة سليمة.`,
        });
      }
    }

    this.logger.log(
      `Add-on ${manifest.id} ${manifest.version} installed by ${actor}; migrations applied: ${migrations.applied.length}, already present: ${migrations.skipped.length}`,
    );
    return { id: manifest.id, version: manifest.version, applied: migrations.applied, skipped: migrations.skipped };
  }

  /**
   * Removes an add-on. Its data goes only when `dropData` is true.
   *
   * Removing is refused while another installed add-on declares it as a
   * requirement: pulling the floor out from under a pack that is still
   * installed is not something the frame should do quietly.
   */
  async remove(id: string, options: { dropData: boolean }, actor: string): Promise<{ id: string; dataDropped: boolean }> {
    const plugin = await this.store.get(id);
    if (!plugin) {
      throw new NotFoundException({
        code: 'PLUGIN_NOT_INSTALLED',
        message: `مفيش إضافة بالمعرّف «${id}» مركبة على البرنامج.`,
      });
    }
    const dependants = await this.store.dependantsOf(id);
    if (dependants.length > 0) {
      throw new ConflictException({
        code: 'PLUGIN_HAS_DEPENDANTS',
        message:
          `مش ممكن إزالة «${plugin.nameAr}» لأن الإضافة «${dependants.join('»، «')}» مركبة ومحتاجاها. ` +
          `الإصلاح: ابدأ بإزالة الإضافات اللي بتعتمد عليها، وبعدها أعد المحاولة.`,
      });
    }

    this.runtime.unload(id);
    await this.store.forget(id);
    await this.prisma.permission.deleteMany({ where: { code: { startsWith: `plugin.${id}.` } } });

    const directory = pluginDirectory(id);
    if (existsSync(directory)) rmSync(directory, { recursive: true, force: true });
    if (options.dropData) await this.database.dropSchema(id);

    this.logger.log(`Add-on ${id} removed by ${actor}; data ${options.dropData ? 'dropped' : 'kept'}`);
    return { id, dataDropped: options.dropData };
  }

  /**
   * Turns an add-on on for one company, with a key signed for that company.
   *
   * A requirement that is not enabled for the same company is refused here
   * rather than at the first request: an add-on that loads but cannot work is
   * a support call, not a feature.
   */
  async activate(id: string, companyId: string, key: string, actor: string): Promise<{ id: string; companyId: string }> {
    const plugin = await this.store.get(id);
    if (!plugin) {
      throw new NotFoundException({
        code: 'PLUGIN_NOT_INSTALLED',
        message: `مفيش إضافة بالمعرّف «${id}» مركبة على البرنامج. ركّب الإضافة الأول ثم فعّلها.`,
      });
    }

    let payload;
    try {
      payload = verifyPluginKey(key, this.licensing.trustedIssuerPems(), { plugin: id, company: companyId });
    } catch (error) {
      if (error instanceof PluginKeyError) throw new BadRequestException({ code: error.code, message: error.message });
      throw error;
    }

    for (const required of plugin.manifest.requires ?? []) {
      if (!(await this.store.isEnabledForCompany(required, companyId))) {
        const requiredPlugin = await this.store.get(required);
        const name = requiredPlugin?.nameAr ?? required;
        throw new ConflictException({
          code: 'PLUGIN_DEPENDENCY_NOT_ACTIVE',
          message:
            `الإضافة «${plugin.nameAr}» محتاجة إضافة «${name}» تكون مفعّلة لنفس الشركة الأول. ` +
            `الإصلاح: فعّل «${name}» لهذه الشركة، وبعدها فعّل «${plugin.nameAr}».`,
        });
      }
    }

    const expiresAt = payload.exp ? new Date(`${payload.exp}T23:59:59.999Z`) : null;
    await this.store.enableForCompany(id, companyId, {
      expiresAt,
      keyFingerprint: createHash('sha256').update(key.trim(), 'utf8').digest('hex'),
    });

    if (!this.runtime.isLoaded(id)) {
      const recorded = await this.store.get(id);
      if (recorded) this.runtime.load(recorded);
    }

    this.logger.log(`Add-on ${id} activated for company ${companyId} by ${actor}`);
    return { id, companyId };
  }

  async deactivate(id: string, companyId: string, actor: string): Promise<{ id: string; companyId: string }> {
    const plugin = await this.store.get(id);
    if (!plugin) {
      throw new NotFoundException({ code: 'PLUGIN_NOT_INSTALLED', message: `مفيش إضافة بالمعرّف «${id}» مركبة على البرنامج.` });
    }
    const enabled = await this.store.enabledForCompany(companyId);
    const blocked = enabled.filter((other) => other.id !== id && (other.manifest.requires ?? []).includes(id));
    if (blocked.length > 0) {
      throw new ConflictException({
        code: 'PLUGIN_HAS_DEPENDANTS',
        message:
          `مش ممكن إيقاف «${plugin.nameAr}» لأن «${blocked.map((other) => other.nameAr).join('»، «')}» مفعّلة ومحتاجاها. ` +
          `الإصلاح: أوقف الإضافات اللي بتعتمد عليها الأول، وبعدها أعد المحاولة.`,
      });
    }
    await this.store.disableForCompany(id, companyId);
    this.logger.log(`Add-on ${id} deactivated for company ${companyId} by ${actor}`);
    return { id, companyId };
  }

  /** The screens the shell may draw for this company, in a stable order. */
  async screensForCompany(companyId: string): Promise<PluginScreenForShell[]> {
    const enabled = await this.store.enabledForCompany(companyId);
    const screens: PluginScreenForShell[] = [];
    for (const plugin of [...enabled].sort((left, right) => left.id.localeCompare(right.id))) {
      for (const screen of plugin.manifest.screens ?? []) {
        screens.push({
          pluginId: plugin.id,
          pluginNameAr: plugin.nameAr,
          id: screen.id,
          titleAr: screen.titleAr,
          type: screen.type,
          endpoint: screen.endpoint,
          permission: screen.permission ?? null,
          columns: screen.columns,
          fields: screen.fields,
        });
      }
    }
    return screens;
  }

  /** Reads a package without installing it: what the shell shows before a confirmation. */
  inspect(packageBytes: Buffer): { manifest: PluginManifest; compatible: boolean; problem: string | null } {
    const parsed = readPluginPackage(packageBytes);
    try {
      assertPluginCompatible(parsed.manifest, coreVersion());
      return { manifest: parsed.manifest, compatible: true, problem: null };
    } catch (error) {
      return { manifest: parsed.manifest, compatible: false, problem: (error as Error).message };
    }
  }

  /**
   * Writes the add-on's permissions into the catalogue the roles screen reads,
   * so an administrator can grant them like any other permission. Only rows the
   * add-on declared are touched, and they are removed with it.
   */
  private async seedPermissions(manifest: PluginManifest): Promise<void> {
    for (const permission of manifest.permissions ?? []) {
      await this.prisma.permission.upsert({
        where: { code: permission.code },
        update: { nameAr: permission.nameAr, nameEn: permission.nameEn, module: `plugin:${manifest.id}` },
        create: {
          code: permission.code,
          nameAr: permission.nameAr,
          nameEn: permission.nameEn,
          module: `plugin:${manifest.id}`,
        },
      });
    }
  }
}
