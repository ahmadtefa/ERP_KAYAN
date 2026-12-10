import { Injectable, Logger, OnApplicationBootstrap, Optional } from '@nestjs/common';

import { PERMISSIONS } from '../../../prisma/permissions';
import { seededRoles } from '../../../prisma/role-catalogue';
import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../common/prisma/prisma.service';

/**
 * Gives every company the roles the program is supposed to ship with.
 *
 * The development seed only helps a database that is created from scratch. A
 * real installation is years old: it has ADMIN and ACCOUNTANT and nothing else,
 * and its users, passwords, photos and documents must survive the upgrade
 * untouched. This runs once at start-up and adds only what is missing — it
 * never removes a permission a company added, never renames a role, never
 * touches an assignment. Running it twice changes nothing.
 *
 * It is also what makes the migration safe on a populated database: the schema
 * migration adds the columns, this adds the roles, and neither needs the other
 * to be run by hand.
 */
@Injectable()
export class RoleCatalogueBootstrap implements OnApplicationBootstrap {
  private readonly logger = new Logger(RoleCatalogueBootstrap.name);
  private inFlight: Promise<{ created: number; companies: number }> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    // Optional so start-up can build this without the audit module; the manual
    // upgrade route always has it and always writes the trail.
    @Optional() private readonly audit?: AuditService,
  ) {}

  onApplicationBootstrap(): void {
    // Start-up must never fail because a role could not be created: a missing
    // convenience role is a smaller problem than a program that will not open.
    void this.ensureAllCompanies().catch((error: unknown) => {
      this.logger.warn(
        `Role catalogue could not be applied at start-up: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    });
  }

  /// A permission added by a newer build is missing from an older installation:
  /// the catalogue is written when a company is created and never again, so an
  /// upgraded database silently lacks everything added since. That is not a
  /// cosmetic gap - the role that grants such a permission is created holding
  /// nothing, and the account it belongs to is refused every route it has.
  private async syncPermissionCatalogue(): Promise<void> {
    const existing = await this.prisma.permission.findMany({ select: { code: true } });
    const known = new Set(existing.map((row) => row.code));
    const missing = PERMISSIONS.filter(([code]) => !known.has(code));
    if (missing.length === 0) return;
    await this.prisma.permission.createMany({
      data: missing.map(([code, nameEn, nameAr, module]) => ({ code, nameEn, nameAr, module })),
      skipDuplicates: true,
    });
    this.logger.log(
      `Permission catalogue: added ${missing.length} permission(s) this installation was missing`,
    );
  }

  /// Adds any missing catalogue role to every company. The manual sync
  /// endpoint calls this too, so two calls at once share one pass.
  ensureAllCompanies(): Promise<{ created: number; companies: number }> {
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.ensure().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async ensure(): Promise<{ created: number; companies: number }> {
    await this.syncPermissionCatalogue();
    const permissions = await this.prisma.permission.findMany({
      select: { id: true, code: true },
    });
    // A database whose permission catalogue has not been seeded yet is left
    // alone: creating eighteen roles that grant nothing would be worse than
    // creating them on the next start, after the catalogue is there.
    if (permissions.length === 0) {
      this.logger.log('Role catalogue skipped: the permission catalogue is empty');
      return { created: 0, companies: 0 };
    }
    const permissionIdByCode = new Map(permissions.map((row) => [row.code, row.id]));
    const codes = PERMISSIONS.map(([code]) => code);
    const definitions = seededRoles(codes);
    const companies = await this.prisma.company.findMany({ select: { id: true } });

    let created = 0;
    for (const company of companies) {
      const existing = await this.prisma.role.findMany({
        where: { companyId: company.id },
        select: { code: true, deletedAt: true },
      });
      const taken = new Set(existing.map((row) => row.code));
      for (const definition of definitions) {
        if (taken.has(definition.code)) continue;
        const permissionIds = definition.permissions
          .map((code) => permissionIdByCode.get(code))
          .filter((id): id is string => Boolean(id));
        try {
          await this.prisma.role.create({
            data: {
              companyId: company.id,
              code: definition.code,
              nameEn: definition.nameEn,
              nameAr: definition.nameAr,
              descriptionEn: definition.descriptionEn,
              descriptionAr: definition.descriptionAr,
              category: definition.category,
              isSystem: true,
              rolePermissions: {
                create: permissionIds.map((permissionId) => ({ permissionId })),
              },
            },
          });
          created += 1;
        } catch (error) {
          // Two instances starting at once: the second one's insert loses the
          // race, which is exactly the outcome it wanted anyway.
          if (
            error instanceof Error &&
            'code' in error &&
            (error as { code?: string }).code === 'P2002'
          ) {
            continue;
          }
          throw error;
        }
      }
    }
    if (created > 0) {
      this.logger.log(
        `Role catalogue: added ${created} role(s) across ${companies.length} company(ies)`,
      );
    }
    // After the roles exist: a role created a moment ago already holds every
    // code, so only an ADMIN that predates the code has anything to receive.
    await this.topUpAdminRoles(permissionIdByCode);
    return { created, companies: companies.length };
  }

  /// Adds the catalogue codes a system ADMIN role is missing.
  ///
  /// The catalogue is written when a company is created and the role sync above
  /// only creates roles it does not find, so an ADMIN created by an older build
  /// holds nothing added since. Every screen behind such a permission is then
  /// closed to every user of that company except the vendor account. This adds
  /// the missing codes to the ADMIN role alone: nothing is removed, no custom
  /// role is touched, and a second run has nothing left to add.
  private async topUpAdminRoles(permissionIdByCode: Map<string, string>): Promise<number> {
    const codes = PERMISSIONS.map(([code]) => code);
    const admins = await this.prisma.role.findMany({
      where: { code: 'ADMIN', isSystem: true, deletedAt: null },
      select: {
        id: true,
        companyId: true,
        rolePermissions: { select: { permission: { select: { code: true } } } },
      },
    });
    let granted = 0;
    for (const role of admins) {
      const held = new Set(role.rolePermissions.map((row) => row.permission.code));
      const missing = codes.filter((code) => !held.has(code));
      const ids = missing
        .map((code) => permissionIdByCode.get(code))
        .filter((id): id is string => Boolean(id));
      if (ids.length === 0) continue;
      const created = await this.prisma.rolePermission.createMany({
        data: ids.map((permissionId) => ({ roleId: role.id, permissionId })),
        skipDuplicates: true,
      });
      granted += created.count;
      if (created.count > 0 && this.audit?.record) {
        await this.audit.record({
          companyId: role.companyId,
          userId: null,
          action: 'role.permissions_granted',
          entity: 'roles',
          entityId: role.id,
          before: { permissions: [] },
          after: { permissions: missing, reason: 'permissions added by a newer build' },
        });
      }
    }
    if (granted > 0) {
      this.logger.log(
        `Role catalogue: granted ${granted} permission(s) an ADMIN role was missing`,
      );
    }
    return granted;
  }

  /// Explicit, manual upgrade for ONE company (never run at start-up): the
  /// standard READ_ONLY and REPORT_USER roles used to receive the audit trail
  /// and approvals reads through the read-everything wildcard. Removes exactly
  /// those two codes from those two standard (isSystem) roles. Custom roles and
  /// every other grant are untouched. A company that deliberately added those
  /// codes to these two roles must grant them again; the removal is logged.
  async retireWildcardAdminReads(companyId: string, actorId?: string): Promise<{ removed: number; roles: string[] }> {
    const roles = await this.prisma.role.findMany({
      where: {
        companyId,
        isSystem: true,
        deletedAt: null,
        code: { in: ['READ_ONLY', 'REPORT_USER'] },
      },
      select: { id: true, code: true },
    });
    if (roles.length === 0) return { removed: 0, roles: [] };
    const codes = ['admin.audit.read', 'admin.approvals.read'];
    // What each role held before, so the trail says what this upgrade took
    // away. Without it a role's permissions changed with nobody's name on it:
    // the same gap the ordinary permission editor had.
    const before = await this.prisma.rolePermission.findMany({
      where: {
        roleId: { in: roles.map((role) => role.id) },
        permission: { code: { in: codes } },
      },
      select: { roleId: true, permission: { select: { code: true } } },
    });
    const result = await this.prisma.$transaction(async (tx) => {
      const deleted = await tx.rolePermission.deleteMany({
        where: {
          roleId: { in: roles.map((role) => role.id) },
          permission: { code: { in: codes } },
        },
      });
      if (deleted.count > 0 && this.audit?.recordRequired) {
        for (const role of roles) {
          const removedCodes = before
            .filter((row) => row.roleId === role.id)
            .map((row) => row.permission.code)
            .sort();
          if (removedCodes.length === 0) continue;
          await this.audit.recordRequired(
            {
              companyId,
              userId: actorId ?? null,
              action: 'role.permissions_set',
              entity: 'roles',
              entityId: role.id,
              before: { permissions: removedCodes },
              after: { permissions: [], reason: 'retired wildcard admin read' },
            },
            tx,
          );
        }
      }
      return deleted;
    });
    if (result.count > 0) {
      this.logger.log(`Role upgrade: removed ${result.count} admin read grant(s) from standard roles of one company`);
    }
    return { removed: result.count, roles: roles.map((role) => role.code) };
  }
}
