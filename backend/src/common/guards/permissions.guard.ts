import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Optional,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../decorators/current-user.decorator';
import { PERMISSIONS_KEY } from '../decorators/require-permissions.decorator';

/**
 * Denies by default: a route protected by @RequirePermissions is reachable
 * only if the token carries every declared permission.
 */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly audit?: AuditService,
  ) {}

  /// The Arabic names of the permissions a person lacks, so the refusal reads "approve purchase
  /// orders" and not a code. Read only when refusing; any failure falls back to the code.
  private async arabicNames(codes: string[]): Promise<string[]> {
    try {
      const rows = await this.prisma?.permission.findMany({
        where: { code: { in: codes } },
        select: { code: true, nameAr: true },
      });
      const byCode = new Map((rows ?? []).map((row) => [row.code, row.nameAr]));
      return codes.map((code) => byCode.get(code) || code);
    } catch {
      return codes;
    }
  }

  canActivate(context: ExecutionContext): boolean | Promise<boolean> {
    const required = this.reflector.getAllAndOverride<string[]>(
      PERMISSIONS_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!required || required.length === 0) return true;

    const request = context.switchToHttp().getRequest<{
      user?: AuthUser;
      method?: string;
      originalUrl?: string;
      url?: string;
      ip?: string;
      headers?: Record<string, unknown>;
    }>();
    const user = request.user;
    if (!user) throw new ForbiddenException({ code: 'PERMISSIONS_CAN_ACTIVATE_E005', message: 'No principal' });
    if (user.isSuperAdmin) return true;

    const missing = required.filter((p) => !user.permissions.includes(p));
    if (missing.length > 0) {
      // A refusal is a fact about a person and a screen, and the shop is the one
      // that needs it: an account that keeps reaching for a screen it may not
      // open is either misconfigured or not who it says. It is written before
      // the refusal leaves, so a refused call can never be missing from the
      // trail; a failure to write it is swallowed by the audit service and does
      // not change the refusal itself.
      const path = request.originalUrl ?? request.url ?? '';
      // The write is started before the refusal leaves and is not awaited: the
      // guard answers synchronously so a caller that expects a decision - not a
      // promise - keeps working, and the audit service swallows its own write
      // failures, so nothing here can turn a broken trail into a different
      // answer or an unhandled rejection.
      void this.audit?.record({
        companyId: user.companyId,
        userId: user.userId,
        action: 'PERMISSION_DENIED',
        entity: 'permissions',
        entityId: missing.join(','),
        ipAddress: typeof request.ip === 'string' ? request.ip : null,
        userAgent: typeof request.headers?.['user-agent'] === 'string' ? (request.headers['user-agent'] as string) : null,
        after: {
          method: request.method ?? '',
          path,
          permissions: missing,
          required,
        },
      });
      const refuse = (names: string[]) => new ForbiddenException({ code: 'PERMISSIONS_CAN_ACTIVATE_E006', message: `ليس لديك صلاحية تنفيذ هذا الإجراء (${names.join('، ')}). ` +
          'اطلب من مدير النظام منح هذه الصلاحية لدورك من شاشة الأدوار والصلاحيات. ' +
          `/ Missing permission: ${missing.join(', ')}. Ask an administrator to grant it to your role.`, params: { permission: missing.join(', ') } });
      // With a database the refusal names the permission in Arabic (a promise); without one it is immediate.
      if (!this.prisma) throw refuse(missing);
      // The Arabic names are read only when refusing, and the refusal is thrown
      // from the promise the lookup returns.
      return this.arabicNames(missing).then((names) => {
        throw refuse(names);
      });
    }
    return true;
  }
}
