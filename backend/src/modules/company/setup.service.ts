import { seededRoles } from '../../../prisma/role-catalogue';
import { addMissingCatalogueRoles } from '../admin/role-catalogue.company';
import { randomUUID } from 'node:crypto';

import {
  BadRequestException,
  ConflictException,
  Injectable,
  Optional,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { AccountType, BranchKind, Prisma } from '@prisma/client';
import * as argon2 from 'argon2';

import { AuditService } from '../../common/audit/audit.service';
import { LicensingService } from '../licensing/licensing.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { normalizeLogo } from './company.service';
import { PERMISSIONS } from '../../../prisma/permissions';
import { loadAccountCodeScheme } from '../accounting/account-code-scheme';
import { EIGHT_DIGIT_STARTER_ACCOUNTS } from '../../../prisma/starter-chart';
import { InitialSetupDto } from './dto/company.dto';
import { companyToday } from '../../common/time/company-today';
import { PluginService } from '../../plugins/plugin.service';
import { addonForActivity, CompanyActivityCode } from './company-activity';

/**
 * The first-run setup.
 *
 * A new installation has tables but no company, no people and no chart of
 * accounts. This service fills all of that in one transaction: either the
 * installation comes up complete, or nothing changed and the next attempt can
 * run again. Retrying after a dropped connection therefore never produces two
 * companies or two headquarters — a second attempt finds the first one's work
 * and says so.
 *
 * When companies already exist the door is closed: setup is a one-time act,
 * and everything afterwards goes through the normal, permissioned screens.
 */
@Injectable()
export class SetupService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly licensing: LicensingService,
    // Resolved lazily on purpose. The add-on frame already depends on the
    // ledger, the stock and the sales modules, one of which reads this module;
    // importing it here would close that circle. A company can always be made
    // without an add-on, so a missing frame is not an error - it just means the
    // activity brings nothing with it.
    @Optional() private readonly moduleRef?: ModuleRef,
  ) {}

  /// The add-on frame, when this installation carries it.
  private get plugins(): PluginService | null {
    try {
      return this.moduleRef?.get(PluginService, { strict: false }) ?? null;
    } catch {
      return null;
    }
  }

  /**
   * Reads the activity add-on's key before the company exists.
   *
   * The key names the company it was issued for by id, and the id is made here,
   * a moment before the row: a key for another company, another add-on or a
   * broken signature stops the request while there is still nothing to undo.
   * The company's own number is what the supplier needs to issue a key, so a
   * person who does not hold one yet creates the company without it and pastes
   * it from the company's settings.
   */
  private async assertActivityKey(addonId: string, companyId: string, key: string): Promise<void> {
    if (!key) return;
    const plugins = this.plugins;
    if (!plugins) {
      throw new BadRequestException({
        code: 'PLUGIN_FRAME_MISSING',
        message:
          'النشاط المختار بيشتغل على إضافة، وبرنامج الإضافات مش متاح على النسخة دي. ' +
          'الإصلاح: اختار نشاط «عادي/محل» أو راجع نسخة البرنامج.',
      });
    }
    if (!(await plugins.isInstalled(addonId))) {
      throw new BadRequestException({
        code: 'PLUGIN_NOT_INSTALLED',
        message:
          `النشاط المختار بيشتغل على إضافة «${addonId}» مش مركبة على البرنامج. ` +
          'الإصلاح: ركّب حزمة الإضافة الأول، أو اختار نشاط تاني.',
      });
    }
    plugins.checkKey(addonId, companyId, key);
  }

  /**
   * The add-on a company's activity brings: its roles and permissions prepared,
   * and the add-on switched on when the key came with the request.
   *
   * Preparing is not switching on. The roles an add-on declares are in the roles
   * screen from the day the company exists, so the company can hand out the jobs
   * the activity implies before the supplier's key arrives; the add-on's screens
   * and its routes stay closed until the key is verified.
   */
  private async settleActivityAddon(
    addonId: string | null,
    companyId: string,
    key: string,
    actor: string,
  ): Promise<{ id: string; activated: boolean; problem: string | null } | null> {
    if (!addonId) return null;
    const plugins = this.plugins;
    if (!plugins) {
      return { id: addonId, activated: false, problem: 'برنامج الإضافات مش متاح على النسخة دي.' };
    }
    if (!(await plugins.isInstalled(addonId))) {
      return {
        id: addonId,
        activated: false,
        problem: `إضافة «${addonId}» مش مركبة على البرنامج بعد، فمفيش شاشات تظهر. ركّب حزمة الإضافة ثم الصق المفتاح.`,
      };
    }
    try {
      await plugins.prepareRoles(addonId, companyId);
    } catch (error) {
      // A role that could not be made is not a company that cannot be made.
      return {
        id: addonId,
        activated: false,
        problem: `الأدوار الخاصة بالإضافة ما اتجهزتش: ${messageOf(error)}`,
      };
    }
    if (!key) return { id: addonId, activated: false, problem: null };
    try {
      await plugins.activate(addonId, companyId, key, actor);
      return { id: addonId, activated: true, problem: null };
    } catch (error) {
      return { id: addonId, activated: false, problem: messageOf(error) };
    }
  }

  async status() {
    const [companies, users, activeCompanyUsers, retiredCompany] = await Promise.all([
      // A retired company is not a set-up installation. The reset marks the
      // row deleted precisely so setup can be completed again against it, and
      // the settings screen promises the operator exactly that ("the program
      // will ask to be set up again"). Counting retired rows here contradicted
      // that promise and sent the operator to authorised recovery instead.
      this.prisma.company.count({ where: { deletedAt: null } }),
      // Include retired accounts too: the public setup endpoint refuses any user row.
      this.prisma.user.count(),
      this.prisma.user.count({ where: { deletedAt: null, isActive: true, company: { deletedAt: null } } }),
      // A reset keeps the company row, marked deleted, so setup can be
      // completed against it again. Its presence is what separates "the
      // operator just reset this installation" from "there are user rows and
      // no company at all", which is a damaged database and real recovery.
      this.prisma.company.findFirst({
        where: { deletedAt: { not: null } },
        orderBy: { deletedAt: 'desc' },
        select: { id: true },
      }),
    ]);
    // Setup is open only on a pristine installation: no company (live or
    // retired) and no account. User rows with no live company are recovery,
    // never setup, and so is a live company that lost every usable account.
    return {
      needsSetup: companies === 0 && users === 0 && retiredCompany === null,
      recoveryRequired: companies === 0 ? users > 0 : activeCompanyUsers === 0,
      companyCount: companies,
      hasUsers: users > 0,
    };
  }

  async initialSetup(dto: InitialSetupDto, ip?: string, userAgent?: string) {
    // This endpoint is public so a genuinely empty installation can be
    // initialized. It must never become an account-recovery endpoint: any
    // existing account, live company or retired company closes it, so a
    // stranger cannot adopt somebody's users or data.
    const [companyRows, userRows, retiredCompany] = await Promise.all([
      this.prisma.company.count({ where: { deletedAt: null } }),
      this.prisma.user.count(),
      this.prisma.company.findFirst({
        where: { deletedAt: { not: null } },
        select: { id: true },
      }),
    ]);
    if (companyRows > 0 || userRows > 0 || retiredCompany !== null) {
      throw new ConflictException({ code: 'SETUP_CLOSED', message: 'This installation already contains company or user data. Initial setup is closed; use the approved recovery process.' });
    }
    let logo: { data: Uint8Array<ArrayBuffer>; mime: string } | null = null;
    if (dto.logoBase64) {
      const buffer = Buffer.from(dto.logoBase64, 'base64');
      logo = await normalizeLogo(buffer, dto.logoMime ?? 'image/png');
    }

    const passwordHash = await argon2.hash(dto.adminPassword);

    // What this company works with, and the id it is about to be given: the
    // activity's key names the company by that id, so it is read before the row
    // exists and a key for anything else stops the request with nothing to undo.
    const activity = (dto.activity ?? 'NORMAL') as CompanyActivityCode;
    const addonId = addonForActivity(activity);
    const companyId = randomUUID();
    const pluginKey = (dto.pluginKey ?? '').trim();
    if (addonId) await this.assertActivityKey(addonId, companyId, pluginKey);

    const result = await this.prisma.$transaction(async (tx) => {
      // Serialize concurrent first-run requests across application processes;
      // the authoritative company check must occur after acquiring the lock.
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(172895144, 485772)`);
      // Repeat the check only after acquiring the transaction-scoped lock.
      const [existingCompanies, existingUsers, retiredInTransaction] = await Promise.all([
        tx.company.count({ where: { deletedAt: null } }),
        tx.user.count(),
        tx.company.findFirst({ where: { deletedAt: { not: null } }, select: { id: true } }),
      ]);
      if (existingCompanies > 0 || existingUsers > 0 || retiredInTransaction !== null) {
        throw new ConflictException({ code: 'SETUP_CLOSED', message: 'This installation already contains company or user data. Initial setup is closed; use the approved recovery process.' });
      }

      const { company, hq, admin } = await this.provisionCompany(tx, dto, {
        logo,
        passwordHash,
        // The first company's administrator is the installation's top administrator.
        isSuperAdmin: true,
        companyId,
        activity,
      });

      await this.audit.recordRequired({
        companyId: company.id,
        userId: admin.id,
        action: 'CREATE',
        entity: 'companies',
        entityId: company.id,
        after: {
          code: company.code,
          nameEn: company.nameEn,
          nameAr: company.nameAr,
          hq: hq.code,
          adminUsername: admin.username,
        },
        ipAddress: ip ?? null,
        userAgent: userAgent ?? null,
      }, tx);

      // The first-run administrator is always a newly-created account and
      // therefore consumes a seat after the required audit record succeeds.
      await this.licensing.reserveSeat(tx, {
        userId: admin.id,
        username: admin.username,
        reason: 'SETUP_ADMIN',
        companyId: company.id,
        idempotencyKey: `setup:${company.id}:${admin.username}`,
      });

      return { company, hq, admin };
    }, { maxWait: 10000, timeout: 30000 });

    // The activity's add-on, prepared now that the company exists: its roles are
    // in place from the first day, and the key that came with the request (if it
    // did) switches it on. A key that was not sent leaves it off, which is the
    // whole point of a key.
    const addon = await this.settleActivityAddon(addonId, result.company.id, pluginKey, result.admin.username);

    return {
      companyId: result.company.id,
      companyCode: result.company.code,
      headquartersId: result.hq.id,
      adminUsername: result.admin.username,
      activity,
      addon,
    };
  }

  /// Whether this installation may hold more than one company. The switch is a row
  /// that no API writes; it stays off until the vendor-licensed activation path owns it.
  async multiCompanyEnabled(q: { $queryRaw: <T>(sql: Prisma.Sql) => Promise<T> } = this.prisma as never): Promise<boolean> {
    const rows = await q.$queryRaw<Array<{ enabled: boolean }>>(
      Prisma.sql`SELECT enabled FROM installation_flags WHERE key = 'multi_company'`,
    );
    return rows[0]?.enabled === true;
  }

  /// Each company beyond the first needs one signed company key (licence type COMPANY), issued by
  /// the vendor's licence tool for this computer. Keys are single use, so the keys applied here
  /// are the number of extra companies this installation may hold.
  private async assertCompanySlot(q: { licenseKeyRecord: { count: (a: unknown) => Promise<number> }; company: { count: (a: unknown) => Promise<number> } } = this.prisma as never): Promise<void> {
    const slots = await q.licenseKeyRecord.count({ where: { type: 'COMPANY' } });
    const active = await q.company.count({ where: { deletedAt: null } });
    if (active >= 1 + slots) {
      throw new ConflictException({ code: 'COMPANY_KEY_REQUIRED', message: 'Adding a company needs a company key from the supplier. Apply it on the licence screen first.' });
    }
  }

  /// Adds a company to a running installation. Only the program administrator may call it
  /// (the controller guards that) and only while the multi-company switch is on. The new
  /// company's first administrator belongs to that company alone: never a program administrator.
  async createCompany(dto: InitialSetupDto, actor: { userId: string; companyId: string }, ip?: string, userAgent?: string) {
    if (!(await this.multiCompanyEnabled())) {
      throw new ConflictException({ code: 'COMPANY_CREATE_DISABLED', message: 'This installation is not licensed for more than one company.' });
    }
    await this.assertCompanySlot();
    let logo: { data: Uint8Array<ArrayBuffer>; mime: string } | null = null;
    if (dto.logoBase64) {
      logo = await normalizeLogo(Buffer.from(dto.logoBase64, 'base64'), dto.logoMime ?? 'image/png');
    }
    const passwordHash = await argon2.hash(dto.adminPassword);
    // The activity decides which add-on this company works with, and its key is
    // read against the id the company is about to get - before the row, so a key
    // for another company leaves no company behind to clean up.
    const activity = (dto.activity ?? 'NORMAL') as CompanyActivityCode;
    const addonId = addonForActivity(activity);
    const companyId = randomUUID();
    const pluginKey = (dto.pluginKey ?? '').trim();
    if (addonId) await this.assertActivityKey(addonId, companyId, pluginKey);
    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(172895144, 485774)`);
      // Checked again under the lock: the switch may have been turned off since the first look.
      if (!(await this.multiCompanyEnabled(tx as never))) {
        throw new ConflictException({ code: 'COMPANY_CREATE_DISABLED', message: 'This installation is not licensed for more than one company.' });
      }
      await this.assertCompanySlot(tx as never);
      const clash = await tx.company.findFirst({ where: { code: { equals: dto.companyCode, mode: 'insensitive' } }, select: { id: true } });
      if (clash) {
        throw new ConflictException({ code: 'COMPANY_CODE_TAKEN', message: 'A company with this code already exists.' });
      }
      const created = await this.provisionCompany(tx, dto, {
        logo,
        passwordHash,
        isSuperAdmin: false,
        companyId,
        activity,
      });
      await this.audit.recordRequired({
        companyId: created.company.id,
        userId: actor.userId,
        action: 'CREATE',
        entity: 'companies',
        entityId: created.company.id,
        after: {
          code: created.company.code,
          nameEn: created.company.nameEn,
          nameAr: created.company.nameAr,
          adminUsername: created.admin.username,
          activity,
          createdFromCompanyId: actor.companyId,
        },
        ipAddress: ip ?? null,
        userAgent: userAgent ?? null,
      }, tx);
      return created;
    }, { maxWait: 10000, timeout: 30000 });
    const addon = await this.settleActivityAddon(addonId, result.company.id, pluginKey, actor.userId);

    return {
      companyId: result.company.id,
      companyCode: result.company.code,
      headquartersId: result.hq.id,
      adminUsername: result.admin.username,
      activity,
      addon,
    };
  }

  /// Everything a new company needs, inside the caller's transaction: the
  /// company, its head office and default warehouse, the permission catalogue,
  /// its two starter roles, its first administrator, the fiscal period and the
  /// chart of accounts. The caller decides who may call it and records the
  /// audit entry and the seat. `isSuperAdmin` is true only for the first
  /// company of an installation: the administrator of a later company is the
  /// administrator of that company alone.
  async provisionCompany(
    tx: Prisma.TransactionClient,
    input: InitialSetupDto,
    options: {
      logo: { data: Uint8Array<ArrayBuffer>; mime: string } | null;
      passwordHash: string;
      isSuperAdmin: boolean;
      /// The id made before the transaction, so the activity's key could be read
      /// against the company that is about to exist.
      companyId?: string;
      /// What the company works with. NORMAL is the program itself.
      activity?: CompanyActivityCode;
    },
  ) {
      // The request's own code and names are what the operator is entering.
      const profile = {
        code: input.companyCode,
        nameEn: input.companyNameEn,
        nameAr: input.companyNameAr,
        phone: input.phone ?? null,
        email: input.email ?? null,
        address: input.address ?? null,
        logoData: options.logo?.data ?? null,
        logoMime: options.logo?.mime ?? null,
      };
      const company = await tx.company.create({
        data: {
          ...(options.companyId ? { id: options.companyId } : {}),
          ...profile,
          activity: options.activity ?? 'NORMAL',
          accountCodeScheme: 'EIGHT_DIGIT',
        },
      });

      const isBranch = input.facilityKind === 'BRANCH';
      const unitKind = isBranch ? BranchKind.BRANCH : BranchKind.HEADQUARTERS;
      const unitCode = input.unitCode ?? input.hqCode ?? (isBranch ? 'BR01' : 'MAIN');
      const unitNameEn = input.unitNameEn ?? input.hqNameEn ?? (isBranch ? 'Branch' : 'Head Office');
      const unitNameAr = input.unitNameAr ?? input.hqNameAr ?? (isBranch ? 'الفرع' : 'المركز الرئيسي');

      const hq = await tx.branch.create({
        data: {
          companyId: company.id,
          code: unitCode,
          nameEn: unitNameEn,
          nameAr: unitNameAr,
          kind: unitKind,
        },
      });

      // The first-run setup creates its branch after migrations have run,
      // so it must establish the branch's default warehouse here as well.
      const baseWarehouseCode = `${hq.code}-MAIN`;
      const codeClash = await tx.warehouse.findFirst({
        where: { companyId: company.id, code: baseWarehouseCode },
        select: { id: true },
      });
      const warehouseCode = codeClash
        ? `${baseWarehouseCode}-${hq.id.slice(0, 8).toUpperCase()}`
        : baseWarehouseCode;
      await tx.warehouse.create({
        data: {
          companyId: company.id,
          branchId: hq.id,
          code: warehouseCode,
          nameEn: `${hq.nameEn} main store`,
          nameAr: `${hq.nameAr} - المخزن الرئيسي`,
          isDefault: true,
          isActive: true,
        },
      });

      // The permission catalogue and the two starter roles come from the same
      // definitions the seed uses, so a web setup and a desktop setup produce
      // identical installations.
      await this.seedPermissions(tx);
      const roles = await this.seedRoles(tx, company.id);
      await addMissingCatalogueRoles(tx, company.id);

      // The first administrator of this company.
      const admin = await tx.user.create({
        data: {
          companyId: company.id,
          username: input.adminUsername,
          fullNameEn: input.adminFullNameEn ?? 'System Administrator',
          fullNameAr: input.adminFullNameAr ?? 'مدير النظام',
          passwordHash: options.passwordHash,
          isSuperAdmin: options.isSuperAdmin,
        },
      });

      await tx.userRole.create({
        data: {
          userId: admin.id,
          roleId: roles.admin,
          companyId: company.id,
        },
      });
      await tx.userBranch.create({
        data: { userId: admin.id, branchId: hq.id },
      });

      await this.seedFiscalPeriod(tx, company.id);
      await this.seedDefaultCostCenter(tx, company.id);

      if (input.seedChartOfAccounts !== false) {
        await this.seedChartOfAccounts(tx, company.id);
      }

    return { company, hq, admin };
  }

  /// The permission list is part of the program, not of any one company's
  /// data; the same table backs every installation. Upserting keeps an
  /// upgrade that adds a permission safe to run again.
  private async seedPermissions(tx: Prisma.TransactionClient): Promise<void> {
    for (const [code, nameEn, nameAr, module] of SETUP_PERMISSIONS) {
      await tx.permission.upsert({
        where: { code },
        update: { nameEn, nameAr, module },
        create: { code, nameEn, nameAr, module },
      });
    }
  }

  private async seedRoles(
    tx: Prisma.TransactionClient,
    companyId: string,
  ): Promise<{ admin: string; accountant: string }> {
    const adminRole = await tx.role.upsert({
      where: { companyId_code: { companyId, code: 'ADMIN' } },
      update: {},
      create: {
        companyId,
        code: 'ADMIN',
        nameEn: 'Administrator',
        nameAr: 'مدير النظام',
        isSystem: true,
      },
    });
    const accountantRole = await tx.role.upsert({
      where: { companyId_code: { companyId, code: 'ACCOUNTANT' } },
      update: {},
      create: {
        companyId,
        code: 'ACCOUNTANT',
        nameEn: 'Accountant',
        nameAr: 'محاسب',
        isSystem: true,
      },
    });

    const all = await tx.permission.findMany();
    for (const p of all) {
      await tx.rolePermission.upsert({
        where: {
          roleId_permissionId: {
            roleId: adminRole.id,
            permissionId: p.id,
          },
        },
        update: {},
        create: { roleId: adminRole.id, permissionId: p.id },
      });
    }
    // First-run setup installs exactly what prisma/seed.ts installs: the accountant's
    // grants come from the one starter-role list (prisma/role-catalogue.ts), not from
    // a second copy of the policy. A hand-written copy here had drifted and gave the
    // accountant every permission of four whole modules (item delete, stock
    // adjustment, journal approval and more).
    const accountantPolicy = new Set(
      seededRoles(all.map((permission) => permission.code)).find((role) => role.code === 'ACCOUNTANT')?.permissions ?? [],
    );
    for (const p of all.filter((permission) => accountantPolicy.has(permission.code))) {
      await tx.rolePermission.upsert({
        where: {
          roleId_permissionId: {
            roleId: accountantRole.id,
            permissionId: p.id,
          },
        },
        update: {},
        create: { roleId: accountantRole.id, permissionId: p.id },
      });
    }

    return { admin: adminRole.id, accountant: accountantRole.id };
  }

  /// One general cost centre, so a warehouse keeper can issue stock on the first
  /// day. An issue voucher needs a cost centre, and the only automatic choice is
  /// the sole active centre; a company that starts with none is stopped at the
  /// first issue. Accounting can rename it, add more, or deactivate it.
  private async seedDefaultCostCenter(
    tx: Prisma.TransactionClient,
    companyId: string,
  ): Promise<void> {
    await tx.costCenter.upsert({
      where: { companyId_code: { companyId, code: 'GENERAL' } },
      update: {},
      create: {
        companyId,
        code: 'GENERAL',
        nameEn: 'General',
        nameAr: 'عام',
        type: 'ADMINISTRATIVE_UNIT',
      },
    });
  }

  /// The same default fiscal year the development seed installs.
  private async seedFiscalPeriod(
    tx: Prisma.TransactionClient,
    companyId: string,
  ): Promise<void> {
    // The company's own calendar year, not UTC: between midnight and 02:00 Cairo time on 1 January
    // UTC still shows the old year and the new company would get no period for the year it works in.
    const year = Number((await companyToday(tx, companyId)).slice(0, 4));
    await tx.fiscalPeriod.upsert({
      where: { companyId_code: { companyId, code: `FY${year}` } },
      update: {},
      create: {
        companyId,
        code: `FY${year}`,
        nameEn: `Fiscal year ${year}`,
        nameAr: `السنة المالية ${year}`,
        startDate: new Date(Date.UTC(year, 0, 1)),
        endDate: new Date(Date.UTC(year, 11, 31)),
      },
    });
  }

  /// The same conventional starter chart the seed installs. It is a template
  /// to edit, not a statutory chart.
  private async seedChartOfAccounts(
    tx: Prisma.TransactionClient,
    companyId: string,
  ): Promise<void> {
    const scheme = await loadAccountCodeScheme(tx as never, companyId);
    const starter = scheme === 'EIGHT_DIGIT' ? EIGHT_DIGIT_STARTER_ACCOUNTS : STARTER_ACCOUNTS;
    const sorted = [...starter].sort(
      (a, b) => a.code.length - b.code.length,
    );
    const idByCode = new Map<string, string>();
    for (const a of sorted) {
      const account = await tx.account.upsert({
        where: { companyId_code: { companyId, code: a.code } },
        update: {},
        create: {
          companyId,
          code: a.code,
          nameEn: a.nameEn,
          nameAr: a.nameAr,
          type: a.type,
          isPostable: a.postable,
          parentId: a.parent ? (idByCode.get(a.parent) ?? null) : null,
        },
      });
      idByCode.set(a.code, account.id);
    }
  }
}

/// Mirrors `PERMISSIONS` in prisma/seed.ts. Kept here so a web-first setup
/// creates exactly the same catalogue as the desktop installer.
export const SETUP_PERMISSIONS = PERMISSIONS;

/// Mirrors `ACCOUNTS` in prisma/seed.ts.
const STARTER_ACCOUNTS: Array<{
  code: string;
  nameEn: string;
  nameAr: string;
  type: AccountType;
  parent?: string;
  postable: boolean;
}> = [
  { code: '1', nameEn: 'Assets', nameAr: 'الأصول', type: AccountType.ASSET, postable: false },
  { code: '11', nameEn: 'Current assets', nameAr: 'الأصول المتداولة', type: AccountType.ASSET, parent: '1', postable: false },
  { code: '1101', nameEn: 'Cash on hand', nameAr: 'النقدية بالصندوق', type: AccountType.ASSET, parent: '11', postable: true },
  { code: '1102', nameEn: 'Bank — current account', nameAr: 'البنك - الحساب الجاري', type: AccountType.ASSET, parent: '11', postable: true },
  { code: '1103', nameEn: 'Accounts receivable', nameAr: 'العملاء (المدينون)', type: AccountType.ASSET, parent: '11', postable: true },
  { code: '1104', nameEn: 'Inventory', nameAr: 'المخزون', type: AccountType.ASSET, parent: '11', postable: true },
  { code: '1105', nameEn: 'VAT receivable', nameAr: 'ضريبة القيمة المضافة - مدخلات', type: AccountType.ASSET, parent: '11', postable: true },
  // The manufacturing add-on's two roles. Mirrors prisma/starter-chart.ts, so a
  // company created through setup can post a production order the same way a
  // company created by the desktop installer can.
  { code: '1106', nameEn: 'Work in progress', nameAr: 'مواد تحت التشغيل', type: AccountType.ASSET, parent: '11', postable: true },
  { code: '1107', nameEn: 'Finished goods', nameAr: 'مخزون الإنتاج التام', type: AccountType.ASSET, parent: '11', postable: true },
  { code: '12', nameEn: 'Non-current assets', nameAr: 'الأصول غير المتداولة', type: AccountType.ASSET, parent: '1', postable: false },
  { code: '1201', nameEn: 'Furniture and fixtures', nameAr: 'الأثاث والتجهيزات', type: AccountType.ASSET, parent: '12', postable: true },
  { code: '1202', nameEn: 'Vehicles', nameAr: 'السيارات', type: AccountType.ASSET, parent: '12', postable: true },
  { code: '1203', nameEn: 'Accumulated depreciation', nameAr: 'مجمع الإهلاك', type: AccountType.ASSET, parent: '12', postable: true },
  { code: '2', nameEn: 'Liabilities', nameAr: 'الالتزامات', type: AccountType.LIABILITY, postable: false },
  { code: '2101', nameEn: 'Accounts payable', nameAr: 'الموردون (الدائنون)', type: AccountType.LIABILITY, parent: '2', postable: true },
  { code: '2102', nameEn: 'Accrued expenses', nameAr: 'مصروفات مستحقة', type: AccountType.LIABILITY, parent: '2', postable: true },
  { code: '2103', nameEn: 'VAT payable', nameAr: 'ضريبة القيمة المضافة - مخرجات', type: AccountType.LIABILITY, parent: '2', postable: true },
  { code: '2104', nameEn: 'Salaries payable', nameAr: 'رواتب مستحقة', type: AccountType.LIABILITY, parent: '2', postable: true },
  { code: '3', nameEn: 'Equity', nameAr: 'حقوق الملكية', type: AccountType.EQUITY, postable: false },
  { code: '3101', nameEn: 'Capital', nameAr: 'رأس المال', type: AccountType.EQUITY, parent: '3', postable: true },
  { code: '3102', nameEn: 'Retained earnings', nameAr: 'الأرباح المحتجزة', type: AccountType.EQUITY, parent: '3', postable: true },
  // 3103 and 5107 are resolved by code from the account map (opening
  // balances and inventory differences). They existed in the seed chart
  // but not here, so a company created through setup — every real one —
  // failed those postings with "required account does not exist".
  { code: '3103', nameEn: 'Opening balance equity', nameAr: 'أرصدة افتتاحية', type: AccountType.EQUITY, parent: '3', postable: true },
  { code: '4', nameEn: 'Revenue', nameAr: 'الإيرادات', type: AccountType.REVENUE, postable: false },
  { code: '4101', nameEn: 'Sales revenue', nameAr: 'إيرادات المبيعات', type: AccountType.REVENUE, parent: '4', postable: true },
  { code: '4102', nameEn: 'Sales returns', nameAr: 'مردودات المبيعات', type: AccountType.REVENUE, parent: '4', postable: true },
  { code: '4103', nameEn: 'Other income', nameAr: 'إيرادات أخرى', type: AccountType.REVENUE, parent: '4', postable: true },
  { code: '5', nameEn: 'Expenses', nameAr: 'المصروفات', type: AccountType.EXPENSE, postable: false },
  { code: '5101', nameEn: 'Cost of goods sold', nameAr: 'تكلفة المبيعات', type: AccountType.EXPENSE, parent: '5', postable: true },
  { code: '5102', nameEn: 'Salaries and wages', nameAr: 'الرواتب والأجور', type: AccountType.EXPENSE, parent: '5', postable: true },
  { code: '5103', nameEn: 'Rent', nameAr: 'الإيجار', type: AccountType.EXPENSE, parent: '5', postable: true },
  { code: '5104', nameEn: 'Utilities', nameAr: 'المرافق والخدمات', type: AccountType.EXPENSE, parent: '5', postable: true },
  { code: '5105', nameEn: 'Depreciation expense', nameAr: 'مصروف الإهلاك', type: AccountType.EXPENSE, parent: '5', postable: true },
  { code: '5106', nameEn: 'Professional fees', nameAr: 'أتعاب مهنية', type: AccountType.EXPENSE, parent: '5', postable: true },
  { code: '5107', nameEn: 'Inventory differences', nameAr: 'فروق المخزون', type: AccountType.EXPENSE, parent: '5', postable: true },
  { code: '5108', nameEn: 'Electricity', nameAr: 'الكهرباء', type: AccountType.EXPENSE, parent: '5', postable: true },
  { code: '5109', nameEn: 'Water', nameAr: 'المياه', type: AccountType.EXPENSE, parent: '5', postable: true },
  { code: '5110', nameEn: 'Telephone and internet', nameAr: 'الهاتف والإنترنت', type: AccountType.EXPENSE, parent: '5', postable: true },
  { code: '5111', nameEn: 'Transport and fuel', nameAr: 'النقل والوقود', type: AccountType.EXPENSE, parent: '5', postable: true },
  { code: '5112', nameEn: 'Marketing and advertising', nameAr: 'التسويق والإعلان', type: AccountType.EXPENSE, parent: '5', postable: true },
  { code: '5113', nameEn: 'Repairs and maintenance', nameAr: 'الصيانة والإصلاح', type: AccountType.EXPENSE, parent: '5', postable: true },
  { code: '5114', nameEn: 'Bank charges', nameAr: 'مصروفات بنكية', type: AccountType.EXPENSE, parent: '5', postable: true },
  { code: '5115', nameEn: 'Office supplies', nameAr: 'أدوات مكتبية ومطبوعات', type: AccountType.EXPENSE, parent: '5', postable: true },
  { code: '5116', nameEn: 'Other expenses', nameAr: 'مصروفات متنوعة', type: AccountType.EXPENSE, parent: '5', postable: true },
];

/// The sentence inside a Nest exception, for a response that has to say why.
function messageOf(error: unknown): string {
  const response = (error as { getResponse?: () => unknown })?.getResponse?.();
  if (response && typeof response === 'object' && 'message' in (response as Record<string, unknown>)) {
    return String((response as Record<string, unknown>).message);
  }
  return error instanceof Error ? error.message : String(error);
}
