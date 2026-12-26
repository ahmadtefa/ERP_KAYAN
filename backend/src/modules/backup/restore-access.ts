import { Prisma } from '@prisma/client';

import { seededRoles } from '../../../prisma/role-catalogue';

/**
 * Access repair after a restore — shared by the company JSON restore and
 * the full PostgreSQL restore.
 *
 * A restored database is a snapshot of the program that wrote it: its role
 * grants predate permissions this version added, and its user rows may
 * carry no super administrator at all. Without the second repair, the
 * installation-level screens that only a super administrator may open —
 * «إعادة تهيئة البرنامج» and the full-database backup — stay unreachable
 * forever, because no screen exists that can grant the flag back: that is
 * exactly the lockout this repair exists to prevent.
 */

/**
 * Brings the restored access rows up to what this version of the program
 * expects, inside the restore transaction.
 *
 * Two repairs, both additive — nothing a backup grants is ever taken away:
 *
 *  1. **System-role grants.** The file's `role_permissions` were written by
 *     the version that made the backup. Permissions introduced later
 *     (opening balances, cash, quotations, …) are absent, so after a
 *     restore the company's own accountant is refused actions the screen
 *     offers — the template download is the reported example. The two
 *     starter roles the program itself defines (ADMIN, ACCOUNTANT) are
 *     topped up to the same policy `prisma/seed.ts` installs on a fresh
 *     company. Custom roles keep exactly what the file gave them.
 *  2. **A super administrator must exist.** User rows are replaced
 *     wholesale and `insertTable` deliberately does not import the
 *     super-admin flag (a file must not mint one). When that leaves the
 *     company with *no* super administrator, installation-level screens
 *     (program reset, full-database backup) become unreachable forever —
 *     there is no screen that can grant the flag back. In that case only,
 *     the earliest active account holding the ADMIN system role — the
 *     backup's own administrator — is promoted, and the promotion is
 *     written into the restore's audit record by the caller.
 */
export async function reconcileRestoredAccess(
  tx: Prisma.TransactionClient,
  companyId: string,
  options: { actorUserId?: string | null; actorWasSuperAdmin?: boolean } = {},
): Promise<{
  grantsAdded: number;
  superAdminPromoted: string | null;
  actorKeptSuperAdmin: boolean;
  actorGivenAdminRole: boolean;
}> {
  const catalogue = await tx.permission.findMany({
    select: { id: true, code: true, module: true },
  });
  // By CODE, not by the isSystem flag: a company file written by another
  // installation (or by an older build) can carry its starter roles without
  // that flag, and filtering on it silently left the restored ADMIN role with
  // no grants at all - the company then opens with its menu stripped and the
  // administrator refused everywhere.
  const roles = await tx.role.findMany({
    where: { companyId, deletedAt: null },
    select: { id: true, code: true },
  });

  // The starter policy is the one list prisma/seed.ts installs on a fresh company
  // (prisma/role-catalogue.ts). Using the same function here is what makes a
  // restored company and a new installation hold exactly the same grants for
  // ADMIN and ACCOUNTANT. A second hand-written copy of the policy had drifted:
  // it gave the accountant every permission of five whole modules, 57 more than
  // the seed does.
  const policy = new Map(
    seededRoles(catalogue.map((permission) => permission.code))
      .filter((definition) => definition.code === 'ADMIN' || definition.code === 'ACCOUNTANT')
      .map((definition) => [definition.code, new Set(definition.permissions)] as const),
  );

  let grantsAdded = 0;
  for (const role of roles) {
    const allowed = policy.get(role.code);
    const wanted = allowed ? catalogue.filter((permission) => allowed.has(permission.code)) : [];
    if (wanted.length === 0) continue;
    const created = await tx.rolePermission.createMany({
      data: wanted.map((permission) => ({
        roleId: role.id,
        permissionId: permission.id,
      })),
      skipDuplicates: true,
    });
    grantsAdded += created.count;
  }

  let superAdminPromoted: string | null = null;
  const superAdmins = await tx.user.count({
    where: { companyId, isSuperAdmin: true, isActive: true, deletedAt: null },
  });
  if (superAdmins === 0) {
    const adminRole = roles.find((role) => role.code === 'ADMIN');
    const link = adminRole
      ? await tx.userRole.findFirst({
          where: {
            companyId,
            roleId: adminRole.id,
            user: { isActive: true, deletedAt: null },
          },
          select: { user: { select: { id: true, username: true } } },
          orderBy: { user: { createdAt: 'asc' } },
        })
      : null;
    if (link?.user) {
      await tx.user.update({
        where: { id: link.user.id },
        data: { isSuperAdmin: true },
      });
      superAdminPromoted = link.user.username;
    }
  }

  // The account that ran the restore must be able to work in the company it
  // restored. Two guarantees, both additive:
  //  - if it was a super administrator before, it still is (the file's user
  //    rows replace the flag wholesale, so without this the restore demotes
  //    the only person who could repair anything);
  //  - it holds a role, so the roles screen is reachable even when the file's
  //    user-role links are missing.
  let actorKeptSuperAdmin = false;
  let actorGivenAdminRole = false;
  const actorId = options.actorUserId ?? null;
  if (actorId) {
    const actor = await tx.user.findFirst({
      where: { id: actorId, companyId, isActive: true, deletedAt: null },
      select: { id: true, username: true },
    });
    if (actor) {
      if (options.actorWasSuperAdmin) {
        await tx.user.update({
          where: { id: actor.id },
          data: { isSuperAdmin: true },
        });
        actorKeptSuperAdmin = true;
        if (superAdminPromoted === null) superAdminPromoted = actor.username;
      }
      const holds = await tx.userRole.findFirst({
        where: { userId: actor.id, companyId },
        select: { roleId: true },
      });
      const adminRole = roles.find((role) => role.code === 'ADMIN');
      if (!holds && adminRole) {
        await tx.userRole.create({
          data: { companyId, userId: actor.id, roleId: adminRole.id },
        });
        actorGivenAdminRole = true;
      }
    }
  }

  return { grantsAdded, superAdminPromoted, actorKeptSuperAdmin, actorGivenAdminRole };
}

/// The account that ran the restore always survives it.
///
/// A company file replaces the company's user rows wholesale, and a file can
/// never carry installation-wide super-admin powers. Together those two rules
/// used to delete the one account that could apply a licence key or open the
/// reset and full-backup screens: the person who ran the restore was signed out
/// of their own installation and could not get back in. The first install then
/// had to be removed and rebuilt - losing everything the restore was meant to
/// keep.
///
/// So the actor is kept, three ways, in this order:
///  * its own row survived the file (same id) - nothing to do;
///  * a file row carries its username - that row takes the actor's password and
///    becomes the device super administrator;
///  * neither - the actor's row is written back as it was.
export async function keepRestoreActor(
  tx: Prisma.TransactionClient,
  companyId: string,
  actor: {
    id: string;
    username: string;
    email: string | null;
    fullNameEn: string;
    fullNameAr: string;
    passwordHash: string;
    isSuperAdmin: boolean;
  } | null,
): Promise<{ kept: 'row' | 'username' | 'recreated' | 'none'; username: string | null }> {
  if (!actor) return { kept: 'none', username: null };

  const sameRow = await tx.user.findFirst({
    where: { id: actor.id, companyId, deletedAt: null },
    select: { id: true },
  });
  if (sameRow) {
    // The file carried the actor's own row. Its powers are the file's to keep
    // or drop; reconcileRestoredAccess already put them back when they were the
    // actor's before the restore.
    return { kept: 'row', username: actor.username };
  }

  const roles = await tx.role.findMany({
    where: { companyId, deletedAt: null },
    select: { id: true, code: true },
  });
  const adminRole = roles.find((role) => role.code === 'ADMIN') ?? null;

  const byUsername = await tx.user.findFirst({
    where: { companyId, username: actor.username, deletedAt: null },
    select: { id: true },
  });
  const targetId = byUsername?.id ?? actor.id;

  if (byUsername) {
    await tx.user.update({
      where: { id: byUsername.id },
      data: {
        email: actor.email,
        fullNameEn: actor.fullNameEn,
        fullNameAr: actor.fullNameAr,
        passwordHash: actor.passwordHash,
        isActive: true,
        isSuperAdmin: true,
        failedLoginCount: 0,
        lockedUntil: null,
        tokenVersion: { increment: 1 },
        updatedBy: actor.id,
      },
    });
  } else {
    await tx.user.create({
      data: {
        id: actor.id,
        companyId,
        username: actor.username,
        email: actor.email,
        fullNameEn: actor.fullNameEn,
        fullNameAr: actor.fullNameAr,
        passwordHash: actor.passwordHash,
        isActive: true,
        isSuperAdmin: true,
        tokenVersion: 1,
        createdBy: actor.id,
      },
    });
  }

  if (adminRole) {
    const holds = await tx.userRole.findFirst({
      where: { userId: targetId, companyId },
      select: { roleId: true },
    });
    if (!holds) {
      await tx.userRole.create({ data: { companyId, userId: targetId, roleId: adminRole.id } });
    }
  }
  // A user with no branch sees an empty program; give the kept account the
  // company's first branch when the file left it without one.
  const branch = await tx.branch.findFirst({
    where: { companyId, deletedAt: null },
    orderBy: { createdAt: 'asc' },
    select: { id: true },
  });
  if (branch) {
    const link = await tx.userBranch.findFirst({
      where: { userId: targetId, branchId: branch.id },
      select: { userId: true },
    });
    if (!link) {
      await tx.userBranch.create({
        data: { userId: targetId, branchId: branch.id },
      });
    }
  }

  return { kept: byUsername ? 'username' : 'recreated', username: actor.username };
}
