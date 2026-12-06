import { Injectable, Logger, OnApplicationBootstrap, Optional } from '@nestjs/common';

import { PERMISSIONS } from '../../../prisma/permissions';
import { seededRoles } from '../../../prisma/role-catalogue';
import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../common/prisma/prisma.service';

/**
 * The permissions the old first-run setup and the old restore added to ACCOUNTANT
 * beyond the starter policy (item delete, stock adjustment, journal approval and
 * more). Both copies of that policy are gone; this takes the extras back out of
 * companies that already received them, narrowly:
 *
 *  - only the ACCOUNTANT role, only permissions that are in neither the starter
 *    policy nor the old broad grant (nothing a person added is touched);
 *  - only when nobody ever edited the role's permissions by hand (the roles screen
 *    writes an audit line every time; one such line means leave it alone and warn);
 *  - only when every permission the role holds is explained by the starter policy
 *    or the old broad grant. Anything else means the role was changed in a way we
 *    cannot explain, so nothing is touched and a warning is logged;
 *  - every removal is written to the audit trail with the list and the reason.
 *
 * It is safe to run at every start: once the extras are gone there is nothing left
 * to do, and a later manual change writes its own audit line, so it is never undone.
 */
export const OLD_BROAD_MODULES = ['accounting', 'parties', 'inventory', 'cash', 'reports'];
export const OLD_BROAD_EXTRA = ['sales.invoices.read', 'purchases.invoices.read'];

export type CleanupOutcome =
  | { status: 'clean'; company: string }
  | { status: 'removed'; company: string; removed: string[] }
  | { status: 'skipped'; company: string; reason: 'EDITED_BY_HAND' | 'UNEXPLAINED_PERMISSIONS'; detail: string[] };

@Injectable()
export class RolePolicyCleanup implements OnApplicationBootstrap {
  private readonly logger = new Logger(RolePolicyCleanup.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly audit?: AuditService,
  ) {}

  onApplicationBootstrap(): void {
    // Never lets the program fail to start: a leftover extra permission is a smaller problem.
    void this.run().catch((error: unknown) => {
      this.logger.warn(`Accountant policy cleanup did not run: ${error instanceof Error ? error.message : String(error)}`);
    });
  }

  /// Why the cleanup stopped, in the audit trail (once per reason, so a restart does not repeat it).
  private async recordSkip(roleId: string, company: string, reason: string, detail: string[]): Promise<void> {
    if (!this.audit) return;
    const already = await this.prisma.auditLog.count({
      where: { companyId: company, entity: 'roles', entityId: roleId, action: 'role.policy_cleanup_skipped', afterJson: { path: ['reason'], equals: reason } },
    });
    if (already > 0) return;
    await this.audit.record({
      companyId: company,
      userId: null,
      action: 'role.policy_cleanup_skipped',
      entity: 'roles',
      entityId: roleId,
      after: {
        reason,
        explanation: reason === 'EDITED_BY_HAND'
          ? 'The accountant role holds permissions beyond the starter policy, but its permissions were edited by hand before, so nothing was removed.'
          : 'The accountant role holds permissions that neither the starter policy nor the old setup grant explain, so nothing was removed.',
        permissions: detail,
      },
    });
  }

  async run(): Promise<CleanupOutcome[]> {
    const catalogue = PERMISSIONS.map(([code, , , module]) => ({ code, module }));
    const policy = new Set(
      seededRoles(catalogue.map((p) => p.code)).find((role) => role.code === 'ACCOUNTANT')?.permissions ?? [],
    );
    const oldBroad = new Set(
      catalogue
        .filter((p) => OLD_BROAD_MODULES.includes(p.module) || OLD_BROAD_EXTRA.includes(p.code))
        .map((p) => p.code),
    );
    const roles = await this.prisma.role.findMany({
      where: { code: 'ACCOUNTANT', deletedAt: null, companyId: { not: null } },
      include: { rolePermissions: { include: { permission: true } } },
    });
    const outcomes: CleanupOutcome[] = [];
    for (const role of roles) {
      const company = role.companyId as string;
      const held = role.rolePermissions.map((rp) => rp.permission.code);
      const extras = held.filter((code) => !policy.has(code)).sort();
      if (extras.length === 0) { outcomes.push({ status: 'clean', company }); continue; }

      const edits = await this.prisma.auditLog.count({
        where: { companyId: company, entity: 'roles', entityId: role.id, action: 'role.permissions_set' },
      });
      if (edits > 0) {
        await this.recordSkip(role.id, company, 'EDITED_BY_HAND', extras);
        this.logger.warn(`Accountant role of company ${company} was edited by hand (${edits} change(s)); ${extras.length} permission(s) beyond the starter policy left as they are. Review them with GET /admin/roles-policy-check.`);
        outcomes.push({ status: 'skipped', company, reason: 'EDITED_BY_HAND', detail: extras });
        continue;
      }
      const unexplained = held.filter((code) => !policy.has(code) && !oldBroad.has(code)).sort();
      if (unexplained.length > 0) {
        await this.recordSkip(role.id, company, 'UNEXPLAINED_PERMISSIONS', unexplained);
        this.logger.warn(`Accountant role of company ${company} holds permissions neither the starter policy nor the old setup grant explain (${unexplained.join(', ')}); nothing removed.`);
        outcomes.push({ status: 'skipped', company, reason: 'UNEXPLAINED_PERMISSIONS', detail: unexplained });
        continue;
      }
      await this.prisma.$transaction(async (tx) => {
        await tx.rolePermission.deleteMany({
          where: { roleId: role.id, permission: { code: { in: extras } } },
        });
        const input = {
          companyId: company,
          userId: null,
          action: 'role.policy_cleanup',
          entity: 'roles',
          entityId: role.id,
          before: { permissions: [...held].sort() },
          after: {
            removed: extras,
            reason: 'Added to the accountant role by the old first-run setup or restore, beyond the starter policy that a new installation gets. Removed once because the role was never edited by hand.',
          },
        };
        if (this.audit) await this.audit.recordRequired(input, tx);
      });
      this.logger.log(`Accountant role of company ${company}: removed ${extras.length} permission(s) beyond the starter policy.`);
      outcomes.push({ status: 'removed', company, removed: extras });
    }
    return outcomes;
  }
}
