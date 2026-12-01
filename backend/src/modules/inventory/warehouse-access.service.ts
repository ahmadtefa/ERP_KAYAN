import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { WarehouseScope } from '../../common/warehouse/warehouse.service';

export interface WarehouseGrantInput {
  warehouseId: string;
  canView?: boolean;
  canReceive?: boolean;
  canIssue?: boolean;
  canTransfer?: boolean;
  canCount?: boolean;
  canApprove?: boolean;
  canSeeCost?: boolean;
}

/// Which shelves a person may work in, per person, per warehouse.
///
/// The screen and the API read the same rows: a warehouse removed here stops
/// answering that person's requests immediately, because the guard loads the
/// grants with the session instead of trusting a cached list.
@Injectable()
export class WarehouseAccessService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /// Minimal people catalogue for the warehouse-rights screen. The screen is
  /// authorized by warehouse-access permissions; it must not depend on the
  /// unrelated admin.users.manage permission or remain stuck on a forbidden
  /// /admin/users request. Branch-scoped managers see only people who work in
  /// their branches plus company-wide people with no branch restriction.
  async usersForAccess(companyId: string, scope: WarehouseScope = null) {
    return this.prisma.user.findMany({
      where: {
        companyId,
        deletedAt: null,
        isActive: true,
        ...(scope !== null
          ? {
              OR: [
                { branches: { some: { branch: { id: { in: scope }, companyId, deletedAt: null } } } },
                { branches: { none: {} } },
              ],
            }
          : {}),
      },
      select: {
        id: true,
        username: true,
        fullNameEn: true,
        fullNameAr: true,
        isActive: true,
      },
      orderBy: [{ username: 'asc' }, { id: 'asc' }],
    });
  }

  async forUser(companyId: string, userId: string, scope: WarehouseScope = null) {
    const user = await this.prisma.user.findFirst({
      where: {
        id: userId, companyId, deletedAt: null,
        ...(scope !== null ? { OR: [
          { branches: { some: { branch: { id: { in: scope }, companyId, deletedAt: null } } } },
          { branches: { none: {} } },
        ] } : {}),
      },
      select: { id: true, username: true, fullNameEn: true, fullNameAr: true },
    });
    if (!user) throw new NotFoundException({ code: 'USER_NOT_FOUND', message: 'User not found' });

    const grantScope = scope === null
      ? { companyId, userId }
      : { companyId, userId, warehouse: { branchId: { in: scope } } };
    const [grants, warehouses, configuredGrantCount] = await Promise.all([
      this.prisma.userWarehouseAccess.findMany({
        where: {
          ...grantScope,
          warehouse: {
            companyId,
            deletedAt: null,
            ...(scope !== null ? { branchId: { in: scope } } : {}),
          },
        },
        include: {
          warehouse: { select: { id: true, code: true, nameEn: true, nameAr: true } },
        },
        orderBy: { warehouseId: 'asc' },
      }),
      this.prisma.warehouse.findMany({
        where: {
          companyId,
          deletedAt: null,
          ...(scope !== null ? { branchId: { in: scope } } : {}),
        },
        select: { id: true, code: true, nameEn: true, nameAr: true, branchId: true },
        orderBy: { code: 'asc' },
      }),
      this.prisma.userWarehouseAccess.count({ where: { companyId, userId } }),
    ]);

    return {
      user,
      /// Empty means unrestricted: every warehouse of their branches.
      // A branch-scoped admin may be looking at an empty slice while the user
      // is still restricted in another branch. That must not read as global
      // unrestricted access or be cleared by saving the local slice.
      restricted: configuredGrantCount > 0,
      // Do not reveal out-of-scope warehouses, but tell the editor that
      // removing the visible grants will not make the user unrestricted.
      restrictedOutsideScope: scope !== null && configuredGrantCount > grants.length,
      grants: grants.map((row) => ({
        warehouseId: row.warehouseId,
        warehouseCode: row.warehouse.code,
        warehouseNameEn: row.warehouse.nameEn,
        warehouseNameAr: row.warehouse.nameAr,
        canView: row.canView,
        canReceive: row.canReceive,
        canIssue: row.canIssue,
        canTransfer: row.canTransfer,
        canCount: row.canCount,
        canApprove: row.canApprove,
        canSeeCost: row.canSeeCost,
      })),
      warehouses,
    };
  }

  /// Replaces a person's grants in one transaction.
  ///
  /// Replacing rather than merging keeps the screen honest: what the admin
  /// saved is what is stored, with no row left behind from an earlier save.
  async setForUser(
    companyId: string,
    actorId: string,
    userId: string,
    grants: WarehouseGrantInput[],
    scope: WarehouseScope = null,
  ) {
    const user = await this.prisma.user.findFirst({
      where: {
        id: userId, companyId, deletedAt: null,
        ...(scope !== null ? { OR: [
          { branches: { some: { branch: { id: { in: scope }, companyId, deletedAt: null } } } },
          { branches: { none: {} } },
        ] } : {}),
      },
      select: { id: true, isSuperAdmin: true },
    });
    if (!user) throw new NotFoundException({ code: 'USER_NOT_FOUND', message: 'User not found' });

    const cleaned = grants ?? [];
    for (const grant of cleaned) {
      if (!grant.warehouseId) {
        throw new BadRequestException({ code: 'WH_ACCESS_WAREHOUSE_REQUIRED', message: 'Every grant needs a warehouse.' });
      }
    }
    const ids = [...new Set(cleaned.map((grant) => grant.warehouseId))];
    if (ids.length !== cleaned.length) {
      throw new BadRequestException({ code: 'WH_ACCESS_DUPLICATE', message: 'The same warehouse was listed twice.' });
    }
    if (ids.length > 0) {
      const known = await this.prisma.warehouse.findMany({
        where: {
          id: { in: ids },
          companyId,
          deletedAt: null,
          ...(scope !== null ? { branchId: { in: scope } } : {}),
        },
        select: { id: true },
      });
      if (known.length !== ids.length) {
        throw new BadRequestException({ code: 'WH_ACCESS_NOT_AVAILABLE', message: 'One of the warehouses is not available to you.' });
      }
    }

    let beforeNow: Array<Record<string, unknown>> | null = null;
    await this.prisma.$transaction(async (tx) => {
      // Serialise editors for the same subject. An empty grant set means
      // unrestricted access, so deleting the last scoped grant must never
      // silently grant access to every warehouse in every other branch.
      await tx.$queryRaw(Prisma.sql`SELECT id FROM users WHERE id=${userId}::uuid AND "companyId"=${companyId}::uuid FOR UPDATE`);
      if (scope !== null && cleaned.length === 0) {
        const [total, outside] = await Promise.all([
          tx.userWarehouseAccess.count({ where: { companyId, userId } }),
          tx.userWarehouseAccess.count({ where: { companyId, userId, warehouse: { branchId: { notIn: scope } } } }),
        ]);
        if (total > 0 && outside === 0) {
          throw new ForbiddenException({ code: 'WAREHOUSE_ACCESS_SET_FOR_USER_E165', message: 'A branch-scoped manager cannot remove the last warehouse restriction. / لا يمكن لمسؤول الفرع إزالة آخر قيد للمستودعات.' });
        }
      }
      // What this user held before the save, per warehouse and per right. A
      // trail that records only "3 warehouses, restricted" cannot answer who
      // gave canApprove or canSeeCost on which warehouse, which is exactly the
      // question asked when money or stock went missing.
      const before = await tx.userWarehouseAccess.findMany({
        where: {
          companyId,
          userId,
          ...(scope !== null ? { warehouse: { branchId: { in: scope } } } : {}),
        },
        select: {
          warehouseId: true,
          canView: true,
          canReceive: true,
          canIssue: true,
          canTransfer: true,
          canCount: true,
          canApprove: true,
          canSeeCost: true,
        },
      });
      beforeNow = before.map((row) => ({ ...row }));
      await tx.userWarehouseAccess.deleteMany({
        where: {
          companyId,
          userId,
          ...(scope !== null ? { warehouse: { branchId: { in: scope } } } : {}),
        },
      });
      for (const grant of cleaned) {
        await tx.userWarehouseAccess.create({
          data: {
            companyId,
            userId,
            warehouseId: grant.warehouseId,
            canView: grant.canView ?? true,
            canReceive: grant.canReceive ?? false,
            canIssue: grant.canIssue ?? false,
            canTransfer: grant.canTransfer ?? false,
            canCount: grant.canCount ?? false,
            canApprove: grant.canApprove ?? false,
            canSeeCost: grant.canSeeCost ?? false,
            createdBy: actorId,
            updatedBy: actorId,
          },
        });
      }
      // The grant and its record commit together: a right handed out with no
      // record of who handed it out is the one failure this trail exists to
      // prevent.
      await this.audit.recordRequired({
        companyId,
        userId: actorId,
        action: 'SET_WAREHOUSE_ACCESS',
        entity: 'user_warehouse_access',
        entityId: userId,
        before: { grants: (beforeNow ?? []).map((row) => ({ ...row })) },
        after: {
          grants: cleaned.map((grant) => ({
            warehouseId: grant.warehouseId,
            canView: grant.canView ?? true,
            canReceive: grant.canReceive ?? false,
            canIssue: grant.canIssue ?? false,
            canTransfer: grant.canTransfer ?? false,
            canCount: grant.canCount ?? false,
            canApprove: grant.canApprove ?? false,
            canSeeCost: grant.canSeeCost ?? false,
          })),
          warehouses: cleaned.length,
          restricted: cleaned.length > 0,
        },
      }, tx);
    });

    return this.forUser(companyId, userId, scope);
  }
}
