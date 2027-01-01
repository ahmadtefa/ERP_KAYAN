import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';

import { PrismaService } from '../common/prisma/prisma.service';
import { LicensingService } from '../modules/licensing/licensing.service';
import { activityForAddon } from '../modules/company/company-activity';
import { PluginKeyError, verifyPluginKey } from './plugin-activation-key';
import { assertPluginCompatible } from './plugin-compat';
import { PluginDatabase } from './plugin-db.service';
import {
  ADDON_ACCOUNT_FIELDS,
  ChartAccount,
  missingAccount,
  resolveAccountByRole,
} from './plugin-settings-seed';
import { PluginManifest, PluginManifestError, storekeeperCodesFor } from './plugin-manifest';
import { PluginPackageError, readPluginPackage } from './plugin-package';
import { PluginSignatureError, verifyPluginSignature } from './plugin-signature';
import { compareVersions } from './plugin-version';
import { loadPublicKey } from '../modules/licensing/license-key';
import { ensurePluginDirectory, pluginDirectory, pluginBundledRoot, pluginInboxRoot } from './plugin-paths';
import { PluginRuntime } from './plugin-runtime';
import { InstalledPlugin, PluginStore } from './plugin-store';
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

export interface AddonInboxResult {
  installed: { file: string; id: string; version: string }[];
  failed: { file: string; message: string; code?: string }[];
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
  /** Form screens this list screen opens as buttons, by id. */
  actions?: string[];
  /** Form screens this list screen opens from a row, carrying the row's value. */
  rowActions?: { screen: string; field: string; from: string }[];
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
export class PluginService implements OnModuleInit {
  private readonly logger = new Logger('Plugins');

  constructor(
    private readonly store: PluginStore,
    private readonly runtime: PluginRuntime,
    private readonly database: PluginDatabase,
    private readonly licensing: LicensingService,
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Installs the packages an add-on's own Setup left for this program, before
   * anybody signs in.
   *
   * A refused package must never keep the program from starting, so the whole
   * pass is guarded and its outcome is only written to the log.
   */
  async onModuleInit(): Promise<void> {
    try {
      const result = await this.reconcileInbox('the add-on Setup');
      if (result.installed.length || result.failed.length) {
        this.logger.log(`add-on inbox: ${result.installed.length} installed, ${result.failed.length} refused`);
      }
    } catch (error) {
      this.logger.error(`the add-on inbox could not be read: ${(error as Error).message}`);
    }
    // An edition program carries its own add-on. It is not in the inbox and it
    // carries no vendor signature - the key that signs packages is not on the
    // build machine - but it arrived inside the vendor's own installer, which
    // is trusted exactly as far as the program is. Every install from that
    // folder is logged with where it came from.
    try {
      const bundled = await this.reconcileBundled('the program it was installed with');
      if (bundled.installed.length || bundled.failed.length) {
        this.logger.log(
          `bundled add-ons: ${bundled.installed.length} installed, ${bundled.failed.length} refused`,
        );
      }
    } catch (error) {
      this.logger.error(`the bundled add-ons could not be read: ${(error as Error).message}`);
    }
    // Every start repairs the storekeeper role of every company that has an
    // add-on switched on. An installation that received its add-ons before the
    // role existed, or before the add-on named its warehouse screens, keeps a
    // storekeeper who cannot open them - and nobody should have to reinstall an
    // add-on, or recreate a user, to be given what the add-on brought.
    try {
      const granted = await this.healStorePermissions();
      if (granted.length) {
        this.logger.log(`storekeeper role repaired: ${granted.length} permissions granted`);
      }
    } catch (error) {
      this.logger.error(`the storekeeper role could not be repaired: ${(error as Error).message}`);
    }
  }

  /**
   * Installs the add-ons this program was shipped with, once each.
   *
   * The package is read from the folder the program itself names
   * (`KAYAN_BUNDLED_ADDONS`), which lives inside the installed program and not
   * in any place a person hands a file to. That is the whole reason an unsigned
   * package is accepted here and nowhere else: it travelled with the program.
   *
   * A package already installed at the same version is left alone, so a start
   * does not rewrite files or re-run migrations; a newer one upgrades it the
   * same way the add-ons screen would.
   */
  async reconcileBundled(
    actor: string,
  ): Promise<{ installed: { id: string; version: string }[]; failed: { file: string; message: string }[] }> {
    const installed: { id: string; version: string }[] = [];
    const failed: { file: string; message: string }[] = [];
    const root = pluginBundledRoot();
    if (!existsSync(root)) return { installed, failed };
    // Typed explicitly: a spec that hands the service a `never` store makes the
    // caught value `never[]`, and reading a field of an element then fails to
    // compile in that spec.
    const present: InstalledPlugin[] = await this.store.list().catch(() => []);
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.kplugin')) continue;
      const path = join(root, entry.name);
      try {
        const parsed = readPluginPackage(readFileSync(path));
        const current = present.find((plugin) => plugin.id === parsed.manifest.id);
        if (current && compareVersions(current.version, parsed.manifest.version) >= 0) continue;
        const result = await this.install(readFileSync(path), actor, { allowUnsigned: true });
        installed.push({ id: result.id, version: result.version });
        this.logger.log(
          `Add-on ${result.id} ${result.version} installed from the program's own folder (${entry.name}).`,
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        failed.push({ file: entry.name, message });
        this.logger.warn(`The bundled add-on ${entry.name} was refused: ${message}`);
      }
    }
    return { installed, failed };
  }

  /**
   * Grants every installed add-on's warehouse permissions to the storekeeper
   * role of every company that has it switched on, and says what it changed.
   *
   * It writes only what is missing, so running it on every start is cheap and
   * never disturbs a role an administrator edited by hand.
   */
  async healStorePermissions(): Promise<string[]> {
    const installed: InstalledPlugin[] = await this.store.list().catch(() => []);
    const granted: string[] = [];
    for (const record of installed) {
      const manifest = record?.manifest;
      if (!manifest?.id) continue;
      // An installation that received its add-ons from an older program keeps
      // no permission rows at all: the catalogue is written by the install path,
      // and the path that shipped those packages did not write it. Writing them
      // here is what makes the grant below possible without reinstalling.
      try {
        await this.seedPermissions(manifest);
      } catch (error) {
        this.logger.warn(
          `the permissions of ${manifest.id} could not be written: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
      for (const company of record.companies ?? []) {
        if (!company.enabled) continue;
        try {
          granted.push(...(await this.grantStorePermissions(manifest, company.companyId)));
        } catch (error) {
          this.logger.warn(
            `storekeeper permissions for ${manifest.id} in company ${company.companyId} could not be granted: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      }
    }
    return granted;
  }

  /**
   * Installs whatever is waiting in this machine's add-on inbox.
   *
   * The add-on's Setup cannot register an add-on itself: that creates the
   * add-on's schema and records it in the registry, which only the program
   * does. So the Setup leaves the package where the program looks, and this
   * runs the same install path the add-ons screen runs - the same compatibility
   * check, the same migrations, the same refusal sentences - with nobody
   * signed in and no token involved.
   *
   * A refused package is moved to `failed/` with its reason written beside it,
   * so a broken package is not retried on every start and the reason is still
   * there when somebody looks.
   */
  async reconcileInbox(actor = 'the add-on Setup'): Promise<AddonInboxResult> {
    const inbox = pluginInboxRoot();
    const result: AddonInboxResult = { installed: [], failed: [] };
    if (!existsSync(inbox)) return result;
    const packages = readdirSync(inbox, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.kplugin'))
      .map((entry) => entry.name)
      .sort();
    for (const name of packages) {
      const file = join(inbox, name);
      let bytes: Buffer;
      try {
        bytes = readFileSync(file);
      } catch (error) {
        result.failed.push({ file: name, message: (error as Error).message });
        continue;
      }
      try {
        // The inbox is written by the vendor's own add-on Setup on this machine, and the person who
        // ran it is the shop's operator: refusing an unsigned package here would make every add-on
        // installer built before signing a no-op at the shop. It is accepted and named in the log;
        // a package whose signature is wrong is still refused, and the API path still asks the owner.
        const installed = await this.install(bytes, `${actor} (${name})`, { allowUnsigned: true });
        if (installed.unsignedAccepted)
          this.logger.warn(`Add-on ${installed.id} ${installed.version} came from ${name} with no vendor signature and was installed because the add-on Setup ran on this machine`);
        const done = join(inbox, 'installed');
        mkdirSync(done, { recursive: true });
        renameSync(file, join(done, name));
        result.installed.push({ file: name, id: installed.id, version: installed.version });
        this.logger.log(`Add-on ${installed.id} ${installed.version} installed from the add-on Setup package ${name}`);
      } catch (error) {
        const message = this.refusalText(error);
        const code = this.refusalCode(error);
        const failed = join(inbox, 'failed');
        mkdirSync(failed, { recursive: true });
        writeFileSync(join(failed, `${name}.reason.txt`), JSON.stringify({ code, message }), 'utf8');
        try {
          renameSync(file, join(failed, name));
        } catch {
          // The reason file is what matters; a package that cannot be moved is
          // retried on the next start and refused again.
        }
        result.failed.push({ file: name, message, ...(code ? { code } : {}) });
        this.logger.warn(`The add-on Setup package ${name} was refused: ${message}`);
      }
    }
    return result;
  }

  /** The machine-readable reason a refusal carries, when it has one. */
  private refusalCode(error: unknown): string | undefined {
    if (error instanceof HttpException) {
      const body = error.getResponse();
      if (body && typeof body === 'object') {
        const code = (body as { code?: unknown }).code;
        if (typeof code === 'string') return code;
      }
    }
    return undefined;
  }

  /**
   * The packages the add-on inbox refused, with the sentence and the code that say why.
   *
   * A package refused only because it carries no vendor signature can be accepted by the owner
   * from the add-ons screen: that is the transition for the packages built before signing
   * existed. Anything else (a wrong signature, an incompatible package) is a plain refusal and
   * the screen offers no button for it.
   */
  refusedInbox(): { file: string; message: string; code?: string; acceptable: boolean }[] {
    const failed = join(pluginInboxRoot(), 'failed');
    if (!existsSync(failed)) return [];
    return readdirSync(failed, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.reason.txt'))
      .map((entry) => {
        const file = entry.name.replace(/\.reason\.txt$/i, '');
        let message = '';
        let code: string | undefined;
        try {
          const raw = readFileSync(join(failed, entry.name), 'utf8');
          try {
            const parsed = JSON.parse(raw) as { code?: string; message?: string };
            message = parsed.message ?? '';
            code = parsed.code;
          } catch {
            message = raw.trim(); // a reason written by an older build
          }
        } catch {
          message = '';
        }
        return { file, message, ...(code ? { code } : {}), acceptable: code === 'PLUGIN_SIGNATURE_MISSING' };
      })
      .sort((a, b) => a.file.localeCompare(b.file));
  }

  /**
   * Installs a package the inbox refused, after the owner accepted it on the screen.
   *
   * Only the missing-signature refusal can be accepted here: the owner is saying "this file came
   * from me". A package whose signature is present but wrong is never installed, whatever the
   * screen sends.
   */
  async acceptRefused(file: string, actor: string): Promise<{ id: string; version: string }> {
    const name = String(file ?? '').replace(/[\\/]/g, '');
    const failed = join(pluginInboxRoot(), 'failed');
    const path = join(failed, name);
    if (!name || !existsSync(path)) throw new BadRequestException({ code: 'PLUGIN_INBOX_FILE_MISSING', message: 'الحزمة دي مش موجودة في قائمة المرفوض.' });
    const entry = this.refusedInbox().find((row) => row.file === name);
    if (!entry?.acceptable)
      throw new BadRequestException({
        code: 'PLUGIN_SIGNATURE_INVALID',
        message: 'الحزمة دي مش بس ناقصة توقيع: توقيعها غلط أو محتواها اتغيّر. مش هتتركب.',
      });
    const installed = await this.install(readFileSync(path), actor, { allowUnsigned: true });
    const done = join(pluginInboxRoot(), 'installed');
    mkdirSync(done, { recursive: true });
    renameSync(path, join(done, name));
    try { rmSync(join(failed, `${name}.reason.txt`)); } catch { /* the package is in; a stale note is harmless */ }
    this.logger.log(`The owner accepted the unsigned package ${name}: ${installed.id} ${installed.version}`);
    return { id: installed.id, version: installed.version };
  }

  /** The sentence a refusal carries, whether it was typed or a plain error. */
  private refusalText(error: unknown): string {
    if (error instanceof HttpException) {
      const body = error.getResponse();
      if (typeof body === 'string') return body;
      const message = (body as { message?: unknown } | null)?.message;
      if (typeof message === 'string') return message;
      if (Array.isArray(message)) return message.join(' ');
    }
    return (error as Error)?.message ?? String(error);
  }

  async list(): Promise<PluginSummary[]> {
    const installed = await this.store.list();
    return installed.map((plugin) => ({
      id: plugin.id,
      nameAr: plugin.nameAr,
      nameEn: plugin.nameEn,
      version: plugin.version,
      coreMin: plugin.coreMin,
      isActive: plugin.isActive,
      unsigned: plugin.unsigned,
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
  async install(
    packageBytes: Buffer,
    actor: string,
    options: { allowUnsigned?: boolean } = {},
  ): Promise<{
    id: string;
    version: string;
    applied: string[];
    skipped: string[];
    rolesCreated: number;
    /** True only when the owner accepted a package that carries no signature. */
    unsignedAccepted: boolean;
  }> {
    let parsed;
    try {
      parsed = readPluginPackage(packageBytes);
    } catch (error) {
      if (error instanceof PluginPackageError) throw new BadRequestException({ code: error.code, message: error.message });
      if (error instanceof PluginManifestError) throw new BadRequestException({ code: error.code, message: error.message });
      throw error;
    }
    const manifest = parsed.manifest;

    // The signature is checked before a single file is written, and before the
    // package's own SQL is anywhere near the database. An add-on runs with this
    // program's database access, so an unsigned or altered package is code from
    // an unknown hand.
    const unsignedAccepted = this.assertPackageSignature(parsed, options.allowUnsigned === true);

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
    await this.store.recordInstalled(manifest, unsignedAccepted);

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

    // An upgrade is how an already-enabled company gets a role the add-on
    // brought with a newer version: activation happened before that role
    // existed, and nobody should have to switch the add-on off and on to be
    // offered a job role. Only companies that already have it enabled are
    // touched, and only roles that are missing are created.
    let rolesCreated = 0;
    try {
      const recorded = await this.store.get(manifest.id);
      for (const company of recorded?.companies ?? []) {
        if (!company.enabled) continue;
        rolesCreated += (await this.seedRoles(manifest, company.companyId)).length;
        // A newer version can name warehouse screens the older one did not, so
        // the storekeeper role is brought up to date by the same upgrade that
        // brought the package in.
        await this.grantStorePermissions(manifest, company.companyId);
      }
      // A company that chose this add-on as its activity gets the roles and the
      // permissions before any key arrives: the activity is what says the
      // company works with it, and a package that lands after the company was
      // made must not leave the roles it brings out of the roles screen.
      for (const company of await this.companiesWithActivity(manifest.id)) {
        rolesCreated += (await this.seedRoles(manifest, company)).length;
        await this.grantAdminPermissions(manifest, company);
      }
    } catch (error) {
      // A role that could not be created is not a broken install: the package
      // is in, and the next activation or upgrade tries again.
      this.logger.warn(
        `Add-on ${manifest.id} installed, but its roles could not be created: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    this.logger.log(
      `Add-on ${manifest.id} ${manifest.version} installed by ${actor}; migrations applied: ${migrations.applied.length}, already present: ${migrations.skipped.length}; roles created: ${rolesCreated}`,
    );
    return {
      id: manifest.id,
      version: manifest.version,
      applied: migrations.applied,
      skipped: migrations.skipped,
      rolesCreated,
      unsignedAccepted,
    };
  }

  /**
   * A package must carry the vendor's signature over its own content.
   *
   * The one exception is the transition: the packages the owner already holds
   * were built before signing existed, so an unsigned package may still be
   * installed when he has said so explicitly for this file. It is logged, and
   * the answer says so, so the screen can keep showing it. A signature that is
   * present but wrong is never accepted: that is either a corrupted file or
   * somebody else's package.
   */
  private assertPackageSignature(
    parsed: ReturnType<typeof readPluginPackage>,
    allowUnsigned: boolean,
  ): boolean {
    const pem = this.licensing.trustedIssuerPems()[0];
    let publicKey = null;
    try {
      publicKey = pem ? loadPublicKey(pem) : null;
    } catch {
      publicKey = null;
    }
    try {
      verifyPluginSignature(parsed.rawManifest, parsed.files, parsed.signature, publicKey);
      return false;
    } catch (error) {
      if (error instanceof PluginSignatureError && error.code === 'PLUGIN_SIGNATURE_MISSING') {
        if (!allowUnsigned) {
          throw new BadRequestException({
            code: 'PLUGIN_SIGNATURE_MISSING',
            message:
              'الحزمة دي مش موقّعة، يعني مش مضمون إنها جاية من المورّد. لو متأكد إنها من عندك، ' +
              'أكّد تركيبها من الشاشة بعد قراءة التحذير. / This package carries no vendor signature. ' +
              'Confirm the install on the screen if you trust the file.',
          });
        }
        this.logger.warn(
          `An unsigned add-on package was installed because the owner confirmed it: ${parsed.manifest.id} ${parsed.manifest.version}.`,
        );
        return true;
      }
      if (error instanceof PluginSignatureError) {
        throw new BadRequestException({ code: error.code, message: error.message });
      }
      throw error;
    }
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
  async activate(id: string, companyId: string, key: string, actor: string): Promise<{ id: string; companyId: string; roles: string[] }> {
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

    // An add-on that cannot work beside one the company already runs is refused
    // here, at the moment the person turns it on, and not at the first screen
    // they open: by then the key is paid for and the complaint is a support call.
    for (const conflicting of plugin.manifest.conflicts ?? []) {
      if (!(await this.store.isEnabledForCompany(conflicting, companyId))) continue;
      const other = await this.store.get(conflicting);
      const name = other?.nameAr ?? conflicting;
      throw new ConflictException({
        code: 'PLUGIN_CONFLICT_ACTIVE',
        message:
          `الشركة دي مفعّل عندها «${name}» بالفعل، و«${plugin.nameAr}» ما يشتغلش معاها في نفس الوقت ` +
          `عشان الشغل ما يتعملش مرتين. الإصلاح: أوقف «${name}» لهذه الشركة من شاشة الإضافات، وبعدها فعّل «${plugin.nameAr}».`,
      });
    }

    // The add-on's code has to be running before the company is told it is on.
    //
    // An add-on that is installed but whose code the program could not load -
    // installed by an older build, or a package that asks for more than this
    // program offers - stays in the registry with `isActive` false. Enabling it
    // for a company wrote the row and answered "done" while `enabledForCompany`
    // kept skipping it, so the shop saw "مفعلة لهذه الشركة" on the add-ons
    // screen and no menu at all: activation that reports success and produces
    // nothing. Here the code is loaded first; a load that works brings the
    // add-on back and the activation is real, and a load that fails refuses the
    // activation with the loader's own reason and leaves the company untouched.
    const recorded = await this.store.get(id);
    if (!this.runtime.isLoaded(id)) {
      try {
        if (recorded) this.runtime.load(recorded);
      } catch (error) {
        await this.store.setActive(id, false);
        throw new ConflictException({
          code: 'PLUGIN_CODE_UNAVAILABLE',
          message:
            `الإضافة «${plugin.nameAr}» مثبتة، لكن كودها مش بيشتغل على نسخة البرنامج دي، فشاشاتها مش هتظهر. ` +
            `السبب: ${error instanceof Error ? error.message : String(error)} ` +
            'الإصلاح: ركّب نسخة الإضافة اللي تناسب نسخة البرنامج دي، أو حدّث البرنامج لنسخة أحدث. لسه ما اتفعلش أي حاجة لهذه الشركة.',
        });
      }
    }
    if (recorded && !recorded.isActive) {
      // It was recorded as stopped by an earlier failed load; the code loads
      // now, so it is running again and the registry has to say so.
      await this.store.setActive(id, true);
    }

    const expiresAt = payload.exp ? new Date(`${payload.exp}T23:59:59.999Z`) : null;
    await this.store.enableForCompany(id, companyId, {
      expiresAt,
      keyFingerprint: createHash('sha256').update(key.trim(), 'utf8').digest('hex'),
    });

    // The roles the add-on brings are created for this company now, while the
    // person who just turned it on is looking at the screen. A role that is
    // already there - theirs, or one an earlier activation made - is left
    // exactly as it is: the company's tuning is not the add-on's to overwrite.
    const roles = await this.seedRoles(plugin.manifest, companyId);

    // The accounts the add-on posts to are filled in now, from this company's
    // own chart, so the settings screen never opens on «غير محدد» and the first
    // transfer has somewhere to go. A company that already chose its accounts
    // keeps them: only empty columns are written.
    const seeded = await this.seedPostingAccounts(id, plugin.nameAr, companyId);

    // The store roles hold the add-on's stock movements from the moment it is
    // switched on. A movement of stock is the storekeeper's work, not the
    // office's: the person who receives and issues goods has to be able to do
    // it without being handed the whole add-on, and the company should not have
    // to find the box for each new add-on by hand.
    const granted = await this.grantStorePermissions(plugin.manifest, companyId);

    // Whoever switched it on is the person who has to see it: an add-on whose
    // permissions nobody holds has no menu entry at all.
    await this.grantAdminPermissions(plugin.manifest, companyId);

    this.logger.log(
      `Add-on ${id} activated for company ${companyId} by ${actor}; roles created: ${roles.length === 0 ? 'none' : roles.join(', ')}; posting accounts set: ${seeded.length === 0 ? 'none' : seeded.join(', ')}; store permissions granted: ${granted.length === 0 ? 'none' : granted.join(', ')}`,
    );
    return { id, companyId, roles };
  }

  /**
   * Fills the add-on's posting accounts from the company's chart of accounts.
   *
   * Returns the columns it wrote. A role with no account in this chart is left
   * empty and written to the log: the add-on still switches on, because a
   * company that paid for it must not be locked out by a chart it has not
   * finished building. The settings screen shows the empty box, and the
   * transfer itself is what refuses, naming the account it needs.
   */
  private async seedPostingAccounts(
    id: string,
    nameAr: string,
    companyId: string,
  ): Promise<string[]> {
    const fields = ADDON_ACCOUNT_FIELDS[id];
    if (!fields) return [];
    const accounts = (await this.prisma.account.findMany({
      where: { companyId, isActive: true, deletedAt: null },
      select: { id: true, code: true, nameAr: true, type: true, isPostable: true },
    })) as ChartAccount[];
    if (accounts.length === 0) return [];

    const resolved: Record<string, string> = {};
    const missing: string[] = [];
    for (const [column, role] of Object.entries(fields)) {
      const account = resolveAccountByRole(role, accounts);
      if (!account) {
        missing.push(role);
        continue;
      }
      resolved[column] = account.code;
    }
    if (missing.length > 0) {
      // Not an exception: the add-on switches on with the accounts this chart
      // does have, and the empty ones stay visible on its settings screen.
      this.logger.warn(missingAccount(nameAr, missing as never).message);
    }
    if (Object.keys(resolved).length === 0) return [];

    return this.database.withSchema(id, companyId, async (query) => {
      const existing = await query.rows<Record<string, unknown>>(
        'SELECT * FROM settings_all WHERE company_id = $1::uuid',
        [companyId],
      );
      const row = existing[0];
      const columns = Object.keys(resolved).filter(
        (column) => !row || row[column] === null || row[column] === undefined || row[column] === '',
      );
      if (columns.length === 0) return [];
      if (!row) {
        const names = Object.keys(resolved);
        await query.run(
          `INSERT INTO settings_all (company_id, ${names.join(', ')}) VALUES ($1::uuid, ${names
            .map((_, index) => `$${index + 2}`)
            .join(', ')})`,
          [companyId, ...names.map((column) => resolved[column])],
        );
        return names;
      }
      await query.run(
        `UPDATE settings_all SET ${columns.map((column, index) => `${column} = $${index + 2}`).join(', ')} WHERE company_id = $1::uuid`,
        [companyId, ...columns.map((column) => resolved[column])],
      );
      return columns;
    });
  }

  /**
   * Creates the roles an add-on declares, for one company.
   *
   * Idempotent by code: a second activation finds them and creates nothing. The
   * role is a company role (`isSystem` false), so the company may rename it,
   * change its permissions, or switch it off without the add-on putting it
   * back on the next activation.
   */
  private async seedRoles(manifest: PluginManifest, companyId: string): Promise<string[]> {
    const declared = manifest.roles ?? [];
    if (declared.length === 0) return [];
    const created: string[] = [];
    for (const role of declared) {
      const existing = await this.prisma.role.findFirst({
        where: { companyId, code: role.code },
        select: { id: true },
      });
      if (existing) continue;
      const permissions = await this.prisma.permission.findMany({
        where: { code: { in: role.permissions } },
        select: { id: true },
      });
      await this.prisma.role.create({
        data: {
          companyId,
          code: role.code,
          nameAr: role.nameAr,
          nameEn: role.nameEn,
          descriptionAr: role.descriptionAr ?? null,
          descriptionEn: role.descriptionEn ?? null,
          category: 'CUSTOM',
          isSystem: false,
          isActive: true,
          rolePermissions: { create: permissions.map((permission) => ({ permissionId: permission.id })) },
        },
      });
      created.push(role.code);
    }
    return created;
  }

  /**
   * Switches off the roles an add-on brought when the add-on is switched off.
   *
   * Off, not deleted: the people who held the role keep their assignment and
   * the audit trail keeps its history, and the role grants nothing while it is
   * off (`resolveEffectivePermissions` skips an inactive role on the very next
   * request). Only the exact codes this add-on declares are touched, so a
   * company's own roles - and another company's - are never affected.
   */
  private async stopRoles(manifest: PluginManifest, companyId: string): Promise<number> {
    const codes = (manifest.roles ?? []).map((role) => role.code);
    if (codes.length === 0) return 0;
    const stopped = await this.prisma.role.updateMany({
      where: { companyId, code: { in: codes }, isSystem: false, deletedAt: null, isActive: true },
      data: { isActive: false },
    });
    return stopped.count;
  }

  async deactivate(id: string, companyId: string, actor: string): Promise<{ id: string; companyId: string; rolesStopped: number }> {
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
    const stopped = await this.stopRoles(plugin.manifest, companyId);
    this.logger.log(
      `Add-on ${id} deactivated for company ${companyId} by ${actor}; roles switched off: ${stopped}`,
    );
    return { id, companyId, rolesStopped: stopped };
  }

  /** Whether a package with this id is on the program at all. */
  async isInstalled(id: string): Promise<boolean> {
    return (await this.store.get(id)) !== null;
  }

  /**
   * Reads a key without switching anything on.
   *
   * The company is made with its activity's key in the same request, and a key
   * for another company or another add-on has to stop that request before the
   * company exists - not after it, leaving a company nobody meant to make and a
   * number to clean up. Nothing is written here.
   */
  checkKey(id: string, companyId: string, key: string): void {
    try {
      verifyPluginKey(key, this.licensing.trustedIssuerPems(), { plugin: id, company: companyId });
    } catch (error) {
      if (error instanceof PluginKeyError) throw new BadRequestException({ code: error.code, message: error.message });
      throw error;
    }
  }

  /**
   * The add-on's roles and permissions, for a company whose key has not arrived.
   *
   * The activity says the company works with this add-on, so the jobs it brings
   * (a maintenance engineer, a farm supervisor) belong in the roles screen from
   * the day the company exists, and the administrator can hand them out before
   * the key comes. The add-on itself stays off: no row is written in
   * `plugin_companies`, and none of its routes answers.
   */
  async prepareRoles(id: string, companyId: string): Promise<string[]> {
    const plugin = await this.store.get(id);
    if (!plugin) return [];
    const created = await this.seedRoles(plugin.manifest, companyId);
    await this.grantAdminPermissions(plugin.manifest, companyId);
    return created;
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
          actions: screen.actions,
          rowActions: screen.rowActions,
        });
      }
    }
    return screens;
  }

  /** Reads a package without installing it: what the shell shows before a confirmation. */
  inspect(packageBytes: Buffer): {
    manifest: PluginManifest;
    compatible: boolean;
    problem: string | null;
    signed: boolean;
    signatureProblem: string | null;
  } {
    const parsed = readPluginPackage(packageBytes);
    // The screen shows this before anything is installed: whether the package
    // carries the vendor's signature, and why not when it does not.
    let signed = false;
    let signatureProblem: string | null = null;
    try {
      const pem = this.licensing.trustedIssuerPems()[0];
      verifyPluginSignature(parsed.rawManifest, parsed.files, parsed.signature, pem ? loadPublicKey(pem) : null);
      signed = true;
    } catch (error) {
      signatureProblem = error instanceof Error ? error.message : String(error);
    }
    try {
      assertPluginCompatible(parsed.manifest, coreVersion());
      return { manifest: parsed.manifest, compatible: true, problem: null, signed, signatureProblem };
    } catch (error) {
      return { manifest: parsed.manifest, compatible: false, problem: (error as Error).message, signed, signatureProblem };
    }
  }

  /**
   * Gives the company's store roles the add-on's stock movements.
   *
   * A movement of stock is the storekeeper's work: the person who receives and
   * issues goods does it every day, and it must not require handing them the
   * whole add-on. The roles that already mean "the store" in this program get
   * the permissions, and a role that is missing keeps nothing - a company that
   * renamed or removed its store role is not given a new one behind its back.
   */
  private async grantStorePermissions(manifest: PluginManifest, companyId: string): Promise<string[]> {
    const codes = storekeeperCodesFor(manifest);
    if (codes.length === 0) return [];
    const roles = await this.prisma.role.findMany({
      where: { companyId, code: { in: ['STOREKEEPER', 'WAREHOUSE_MANAGER'] }, deletedAt: null },
      select: { id: true, code: true },
    });
    if (roles.length === 0) return [];
    const permissions = await this.prisma.permission.findMany({
      where: { code: { in: codes } },
      select: { id: true, code: true },
    });
    const granted: string[] = [];
    for (const role of roles) {
      for (const permission of permissions) {
        const existing = await this.prisma.rolePermission.findFirst({
          where: { roleId: role.id, permissionId: permission.id },
          select: { roleId: true },
        });
        if (existing) continue;
        await this.prisma.rolePermission.create({
          data: { roleId: role.id, permissionId: permission.id },
        });
        granted.push(`${role.code}:${permission.code}`);
      }
    }
    return granted;
  }

  /** The companies whose activity is this add-on. */
  private async companiesWithActivity(pluginId: string): Promise<string[]> {
    const activity = activityForAddon(pluginId);
    if (!activity) return [];
    const rows = await this.prisma.company.findMany({
      where: { activity: activity as never, deletedAt: null },
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  /**
   * Gives the company's administrator the add-on's permissions.
   *
   * The administrator's role is filled from the permission catalogue when the
   * company is made, so an add-on installed after that company existed left its
   * screens out of reach of the very person meant to switch it on - the screens
   * were drawn only for somebody holding their permissions, and nobody did.
   */
  private async grantAdminPermissions(manifest: PluginManifest, companyId: string): Promise<number> {
    const codes = (manifest.permissions ?? []).map((permission) => permission.code);
    if (codes.length === 0) return 0;
    const role = await this.prisma.role.findFirst({
      where: { companyId, code: 'ADMIN', deletedAt: null },
      select: { id: true },
    });
    if (!role) return 0;
    const permissions = await this.prisma.permission.findMany({
      where: { code: { in: codes } },
      select: { id: true },
    });
    let granted = 0;
    for (const permission of permissions) {
      await this.prisma.rolePermission.upsert({
        where: { roleId_permissionId: { roleId: role.id, permissionId: permission.id } },
        update: {},
        create: { roleId: role.id, permissionId: permission.id },
      });
      granted += 1;
    }
    return granted;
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
