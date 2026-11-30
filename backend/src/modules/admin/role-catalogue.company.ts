import { Prisma, PrismaClient } from '@prisma/client';

import { PERMISSIONS } from '../../../prisma/permissions';
import { seededRoles } from '../../../prisma/role-catalogue';

type Db = PrismaClient | Prisma.TransactionClient;

/// Adds the catalogue roles one company is missing (job roles such as storekeeper,
/// treasurer, sales clerk, with their ready permission sets). It only adds: an
/// existing role (same code, even a deleted one), its permissions and every
/// assignment stay as they are, so ADMIN is never touched and running it twice
/// changes nothing. Used by the first-run setup and after a backup restore, so
/// the new-user screen offers the ready roles at once, not after the next start.
export async function addMissingCatalogueRoles(db: Db, companyId: string): Promise<number> {
  const permissions = await db.permission.findMany({ select: { id: true, code: true } });
  if (permissions.length === 0) return 0;
  const idByCode = new Map(permissions.map((row) => [row.code, row.id]));
  const existing = await db.role.findMany({ where: { companyId }, select: { code: true } });
  const taken = new Set(existing.map((row) => row.code));
  let created = 0;
  for (const definition of seededRoles(PERMISSIONS.map(([code]) => code))) {
    if (taken.has(definition.code)) continue;
    const permissionIds = definition.permissions
      .map((code) => idByCode.get(code))
      .filter((id): id is string => Boolean(id));
    await db.role.create({
      data: {
        companyId,
        code: definition.code,
        nameEn: definition.nameEn,
        nameAr: definition.nameAr,
        descriptionEn: definition.descriptionEn,
        descriptionAr: definition.descriptionAr,
        category: definition.category,
        isSystem: true,
        rolePermissions: { create: permissionIds.map((permissionId) => ({ permissionId })) },
      },
    });
    created += 1;
  }
  return created;
}
