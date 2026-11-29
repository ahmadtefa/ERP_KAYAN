import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Optional,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PrismaService } from '../prisma/prisma.service';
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

    const request = context.switchToHttp().getRequest<{ user?: AuthUser }>();
    const user = request.user;
    if (!user) throw new ForbiddenException({ code: 'PERMISSIONS_CAN_ACTIVATE_E005', message: 'No principal' });
    if (user.isSuperAdmin) return true;

    const missing = required.filter((p) => !user.permissions.includes(p));
    if (missing.length > 0) {
      const refuse = (names: string[]) => new ForbiddenException({ code: 'PERMISSIONS_CAN_ACTIVATE_E006', message: `ليس لديك صلاحية تنفيذ هذا الإجراء (${names.join('، ')}). ` +
          'اطلب من مدير النظام منح هذه الصلاحية لدورك من شاشة الأدوار والصلاحيات. ' +
          `/ Missing permission: ${missing.join(', ')}. Ask an administrator to grant it to your role.`, params: { permission: missing.join(', ') } });
      // With a database the refusal names the permission in Arabic (a promise); without one it is immediate.
      if (!this.prisma) throw refuse(missing);
      return this.arabicNames(missing).then((names) => { throw refuse(names); });
    }
    return true;
  }
}
