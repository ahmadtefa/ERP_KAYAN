import { companyClosesSignIn } from '../../common/auth/company-sign-in';
import {
  BadRequestException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import { createHash, randomBytes } from 'node:crypto';
import { resolveEffectivePermissions } from '../../common/rbac/effective-permissions';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import {
  DOWNLOAD_TICKET_TYPE,
  downloadTicketTtl,
} from '../../common/download-ticket';
import { PrismaService } from '../../common/prisma/prisma.service';

const MAX_FAILED_ATTEMPTS = 5;

let decoy: Promise<string> | undefined;
/** A hash of a throwaway secret, made once, used only to keep unknown-account sign-ins as slow as real ones. */
function decoyHash(): Promise<string> {
  decoy ??= argon2.hash(`decoy-${Date.now()}-${Math.random()}`);
  return decoy;
}
const LOCK_MINUTES = 15;

export interface SessionUser {
  id: string;
  username: string;
  fullName: string;
  /// The same person's name in each language, so the screen can show the one
  /// the person is reading in. `fullName` stays as it was for every caller that
  /// only wants one name.
  fullNameEn: string;
  fullNameAr: string;
  companyId: string;
  branchId: string | null;
  roles: string[];
  permissions: string[];
  isActive: boolean;
  isSuperAdmin: boolean;
}

/** How long after a rotation the old refresh token is still accepted once more (lost-reply recovery). */
export const REFRESH_GRACE_SECONDS = 30;

/// Off unless KAYAN_REFRESH_GRACE_SECONDS is set (the desktop settings file sets it to 30): a rotated
/// token is single-use by default, which is what the regression scenario asserts.
function refreshGraceSeconds(): number {
  const value = Number(process.env.KAYAN_REFRESH_GRACE_SECONDS ?? 0);
  return Number.isFinite(value) && value > 0 ? Math.min(value, 120) : 0;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger('Auth');

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly audit: AuditService,
  ) {}

  async login(
    username: string,
    password: string,
    companyCode?: string,
    ip?: string,
    userAgent?: string,
  ) {
    // The same username may exist in several companies, so the company has to
    // be known before the account is: a typed code names it; with a single
    // company the code is not needed; with several it is required.
    const code = companyCode?.trim().toUpperCase() || '';
    let companyFilter: { companyId?: string } = {};
    if (code) {
      const named = await this.prisma.company.findFirst({
        // The code is typed by people: 'kyn1' and 'KYN1' name the same company.
        where: { code: { equals: code, mode: 'insensitive' }, deletedAt: null },
        select: { id: true },
      });
      // An unknown code gets the same generic refusal as a wrong password.
      companyFilter = { companyId: named?.id ?? '00000000-0000-0000-0000-000000000000' };
    } else {
      const companies = await this.prisma.company.count({ where: { deletedAt: null, isActive: true } });
      if (companies > 1) {
        throw new BadRequestException({
          code: 'LOGIN_COMPANY_CODE_REQUIRED',
          message: 'This installation holds more than one company. Type the company code with the username',
        });
      }
    }
    const user = await this.prisma.user.findFirst({
      where: { username, ...companyFilter },
      include: {
        company: { select: { isActive: true, deletedAt: true } },
        userRoles: {
          include: {
            role: { include: { rolePermissions: { include: { permission: true } } } },
          },
        },
        userPermissions: { include: { permission: true } },
      },
    });

    // A single generic message for every failure mode: revealing whether the
    // username exists would let an attacker enumerate accounts.
    const invalid = new UnauthorizedException('Invalid username or password');

    const companyClosed =
      user !== null &&
      companyClosesSignIn(user.company);
    if (!user || user.deletedAt !== null || !user.isActive || companyClosed) {
      this.logger.warn(
        `Sign-in refused for "${username}": ${
          user === null
            ? 'no such account'
            : user.deletedAt !== null
              ? 'account deleted'
              : !user.isActive
                ? 'account inactive'
                : 'company suspended or retired'
        }`,
      );
      // Spend the same time a real password check would, so the answer time does not
      // tell a guesser whether the account exists.
      await argon2.verify(await decoyHash(), password).catch(() => false);
      await this.audit.record({
        action: 'LOGIN_FAILED',
        entity: 'users',
        entityId: username,
        ipAddress: ip ?? null,
        userAgent: userAgent ?? null,
      });
      throw invalid;
    }

    if (user.lockedUntil && user.lockedUntil > new Date()) {
      // The answer is the same one a wrong password gets. A distinct "this
      // account is locked" reply tells a guesser which usernames exist, one
      // attempt at a time, which is exactly what the generic message above is
      // there to prevent. The difference is kept for the shop, in the audit
      // trail, where only someone who may read it will see it.
      this.logger.warn(
        `Sign-in refused for "${username}": locked until ${user.lockedUntil.toISOString()}`,
      );
      await argon2.verify(await decoyHash(), password).catch(() => false);
      await this.audit.record({
        action: 'LOGIN_LOCKED',
        entity: 'users',
        entityId: user.id,
        companyId: user.companyId,
        ipAddress: ip ?? null,
        userAgent: userAgent ?? null,
        after: { lockedUntil: user.lockedUntil.toISOString() },
      });
      throw invalid;
    }

    const passwordOk = await argon2.verify(user.passwordHash, password);
    if (!passwordOk) {
      this.logger.warn(`Sign-in refused for "${username}": wrong password`);
      // Increment in the database so simultaneous failed logins cannot
      // overwrite one another's counters with the same stale value.
      // A lock that has run out starts a fresh count: without this the old count
      // stayed at the limit and the first mistake after the lock locked again.
      const updated = await this.prisma.user.update({
        where: { id: user.id },
        data:
          user.lockedUntil && user.lockedUntil <= new Date()
            ? { failedLoginCount: 1, lockedUntil: null }
            : { failedLoginCount: { increment: 1 } },
        select: { failedLoginCount: true },
      });
      if (updated.failedLoginCount >= MAX_FAILED_ATTEMPTS) {
        await this.prisma.user.update({
          where: { id: user.id },
          data: {
            lockedUntil: new Date(Date.now() + LOCK_MINUTES * 60_000),
          },
        });
      }
      if (updated.failedLoginCount === MAX_FAILED_ATTEMPTS) {
        await this.audit.record({
          companyId: user.companyId,
          userId: user.id,
          action: 'ACCOUNT_LOCKED',
          entity: 'users',
          entityId: user.id,
          ipAddress: ip ?? null,
          userAgent: userAgent ?? null,
        });
      }
      await this.audit.record({
        companyId: user.companyId,
        userId: user.id,
        action: 'LOGIN_FAILED',
        entity: 'users',
        entityId: user.id,
        ipAddress: ip ?? null,
        userAgent: userAgent ?? null,
      });
      throw invalid;
    }

    // A user may only receive grants assigned in their own company. Shared
    // system roles are allowed, but deleted, disabled and cross-company roles
    // are ignored, and a per-user deny removes what a role would have given.
    const effective = resolveEffectivePermissions(
      user.userRoles,
      user.userPermissions,
      user.companyId,
    );
    const permissions = effective.permissions;
    const roles = effective.roles;

    const branches = await this.prisma.userBranch.findMany({
      where: {
        userId: user.id,
        branch: {
          companyId: user.companyId,
          isActive: true,
          deletedAt: null,
        },
      },
      select: { branchId: true },
      orderBy: { branchId: 'asc' },
    });
    const branchId = branches[0]?.branchId ?? null;

    // Tying access to a persisted session prevents a restored user row with
    // the same token version from reviving credentials that were deleted.
    const refreshToken = await this.issueRefreshToken(user.id);
    const accessToken = await this.jwt.signAsync(
      {
        sub: user.id,
        username: user.username,
        companyId: user.companyId,
        branchId,
        isSuperAdmin: user.isSuperAdmin,
        tokenVersion: user.tokenVersion,
        sessionHash: this.hashToken(refreshToken),
        permissions,
      },
      {
        secret: process.env.JWT_ACCESS_SECRET,
        expiresIn: Number(process.env.JWT_ACCESS_TTL ?? 900),
      },
    );

    await this.prisma.user.update({
      where: { id: user.id },
      data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date() },
    });

    this.logger.log(
      `Signed in "${user.username}" (company ${user.companyId}, ${roles.length} role(s), ` +
        `${permissions.length} permission(s)) from ${ip ?? 'an unknown address'}`,
    );
    await this.audit.record({
      companyId: user.companyId,
      userId: user.id,
      action: 'LOGIN',
      entity: 'users',
      entityId: user.id,
      ipAddress: ip ?? null,
      userAgent: userAgent ?? null,
    });

    return {
      accessToken,
      refreshToken,
      user: this.toSessionUser(user, roles, permissions, branchId),
    };
  }

  /** Change a password before sign-in without revealing whether an account exists. */
  async changeOwnPassword(
    username: string,
    companyCode: string | undefined,
    currentPassword: string,
    newPassword: string,
    confirmPassword: string,
    ip?: string,
    userAgent?: string,
  ): Promise<{ success: true }> {
    const invalid = new UnauthorizedException({ code: 'AUTH_CURRENT_PASSWORD_WRONG', message: 'Invalid username or current password' });
    if (newPassword !== confirmPassword) {
      throw new BadRequestException({ code: 'AUTH_PASSWORD_CONFIRM_MISMATCH', message: 'New password confirmation does not match' });
    }

    if (!companyCode?.trim()) {
      // The same username may exist in several companies: without the code the
      // account cannot be told apart once there is more than one company.
      const companies = await this.prisma.company.count({ where: { deletedAt: null, isActive: true } });
      if (companies > 1) {
        throw new BadRequestException({
          code: 'LOGIN_COMPANY_CODE_REQUIRED',
          message: 'This installation holds more than one company. Type the company code with the username',
        });
      }
    }

    const user = await this.prisma.user.findFirst({
      where: {
        username: username.trim(),
        deletedAt: null,
        isActive: true,
        // The username alone finds the account (it is unique across the
        // installation). A code from an older screen is still honoured, but
        // no screen has to ask for one.
        company: {
          isActive: true,
          deletedAt: null,
          ...(companyCode?.trim() ? { code: companyCode.trim().toUpperCase() } : {}),
        },
      },
    });
    if (!user || (user.lockedUntil && user.lockedUntil > new Date())) throw invalid;

    let passwordMatches = false;
    try {
      passwordMatches = await argon2.verify(user.passwordHash, currentPassword);
    } catch {
      // A malformed stored hash must fail closed with the same public result.
    }
    if (!passwordMatches) {
      // A lock that has run out starts a fresh count: without this the old count
      // stayed at the limit and the first mistake after the lock locked again.
      const updated = await this.prisma.user.update({
        where: { id: user.id },
        data:
          user.lockedUntil && user.lockedUntil <= new Date()
            ? { failedLoginCount: 1, lockedUntil: null }
            : { failedLoginCount: { increment: 1 } },
        select: { failedLoginCount: true },
      });
      if (updated.failedLoginCount >= MAX_FAILED_ATTEMPTS) {
        await this.prisma.user.update({
          where: { id: user.id },
          data: { lockedUntil: new Date(Date.now() + LOCK_MINUTES * 60_000) },
        });
      }
      await this.audit.record({
        companyId: user.companyId,
        userId: user.id,
        action: 'PASSWORD_CHANGE_FAILED',
        entity: 'users',
        entityId: user.id,
        ipAddress: ip ?? null,
        userAgent: userAgent ?? null,
      });
      throw invalid;
    }

    if (currentPassword === newPassword) {
      throw new BadRequestException({ code: 'AUTH_PASSWORD_UNCHANGED', message: 'New password must differ from the current password' });
    }
    const passwordHash = await argon2.hash(newPassword, { type: argon2.argon2id });
    await this.prisma.$transaction(async (tx) => {
      // Verification happened before hashing, so the account may have been
      // disabled, locked or had its password changed in the meantime. Only
      // the request that still matches the verified hash may update it.
      const updated = await tx.user.updateMany({
        where: {
          id: user.id,
          passwordHash: user.passwordHash,
          isActive: true,
          deletedAt: null,
          company: { isActive: true },
          OR: [{ lockedUntil: null }, { lockedUntil: { lte: new Date() } }],
        },
        data: {
          passwordHash,
          tokenVersion: { increment: 1 },
          failedLoginCount: 0,
          lockedUntil: null,
        },
      });
      if (updated.count !== 1) throw invalid;
      await tx.refreshToken.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await this.audit.recordRequired({
        companyId: user.companyId,
        userId: user.id,
        action: 'user.password_changed_self',
        entity: 'users',
        entityId: user.id,
        ipAddress: ip ?? null,
        userAgent: userAgent ?? null,
      }, tx);
    });

    return { success: true };
  }

  async refresh(token: string) {
    const hash = this.hashToken(token);
    const stored = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: hash },
      include: {
        user: {
          include: {
            company: { select: { isActive: true, deletedAt: true } },
            userRoles: {
              include: {
                role: {
                  include: { rolePermissions: { include: { permission: true } } },
                },
              },
            },
            branches: {
              include: {
                branch: {
                  select: { companyId: true, isActive: true, deletedAt: true },
                },
              },
            },
            userPermissions: {
              include: { permission: true },
            },
          },
        },
      },
    });

    if (!stored || stored.expiresAt < new Date()) {
      throw new UnauthorizedException('الجلسة انتهت أو مش صالحة. سجّل الدخول من جديد. / Invalid or expired refresh token');
    }
    // Grace window for a lost answer. A refresh that succeeded on the server
    // but whose reply never reached the program (a bad network connection)
    // leaves the program holding the old token, which is already rotated.
    // Within REFRESH_GRACE_SECONDS of that rotation the same token may be
    // presented once more, but only while the session it rotated into is still
    // alive: a sign-out, an administrator's revoke or a password change ends
    // the successor, and then the old token is dead as before.
    let withinGrace = false;
    if (stored.revokedAt) {
      const sinceRotation = Date.now() - new Date(stored.revokedAt).getTime();
      if (sinceRotation > refreshGraceSeconds() * 1000 || typeof this.prisma.refreshToken.findFirst !== 'function') {
        throw new UnauthorizedException('الجلسة انتهت أو مش صالحة. سجّل الدخول من جديد. / Invalid or expired refresh token');
      }
      const successor = await this.prisma.refreshToken.findFirst({
        where: {
          userId: stored.userId,
          revokedAt: null,
          expiresAt: { gt: new Date() },
          createdAt: { gte: new Date(new Date(stored.revokedAt).getTime() - 5000) },
        },
        select: { id: true },
      });
      if (!successor) throw new UnauthorizedException('الجلسة انتهت أو مش صالحة. سجّل الدخول من جديد. / Invalid or expired refresh token');
      withinGrace = true;
    }

    const user = stored.user;
    if (
      user.deletedAt !== null ||
      !user.isActive ||
      companyClosesSignIn(user.company)
    ) {
      await this.prisma.refreshToken.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      throw new UnauthorizedException({ code: 'AUTH_ACCOUNT_INACTIVE', message: 'Account is inactive' });
    }

    // Rotation: the presented token is revoked and a new one issued, so a
    // stolen token is usable at most once.
    // Compare-and-set the token's revocation state. Two simultaneous refresh
    // requests may both have read the same live token; only one may rotate it.
    if (!withinGrace) {
      const rotation = await this.prisma.refreshToken.updateMany({
        where: { id: stored.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (rotation.count !== 1) {
        throw new UnauthorizedException('الجلسة انتهت أو مش صالحة. سجّل الدخول من جديد. / Invalid or expired refresh token');
      }
    }
    const effective = resolveEffectivePermissions(
      user.userRoles,
      user.userPermissions,
      user.companyId,
    );
    const permissions = effective.permissions;
    const roles = effective.roles;
    const branchId =
      user.branches
        .filter(
          (ub) =>
            ub.branch.companyId === user.companyId &&
            ub.branch.isActive &&
            ub.branch.deletedAt === null,
        )
        .map((ub) => ub.branchId)
        .sort()[0] ?? null;

    const refreshToken = await this.issueRefreshToken(user.id);
    const accessToken = await this.jwt.signAsync(
      {
        sub: user.id,
        username: user.username,
        companyId: user.companyId,
        branchId,
        isSuperAdmin: user.isSuperAdmin,
        tokenVersion: user.tokenVersion,
        sessionHash: this.hashToken(refreshToken),
        permissions,
      },
      {
        secret: process.env.JWT_ACCESS_SECRET,
        expiresIn: Number(process.env.JWT_ACCESS_TTL ?? 900),
      },
    );

    return {
      accessToken,
      refreshToken,
      user: this.toSessionUser(user, roles, permissions, branchId),
    };
  }

  /// Mints the one-minute credential a browser navigation may carry.
  ///
  /// A download opens a tab and a tab cannot send an Authorization header.
  /// Handing the tab the sign-in token would put a quarter-hour credential
  /// into browser history; this ticket is scoped to navigation, expires in a
  /// minute, and is signed with the same secret so there is one less secret to
  /// rotate.
  async issueDownloadTicket(
    user: AuthUser,
  ): Promise<{ ticket: string; expiresIn: number }> {
    const record = await this.prisma.user.findUnique({
      where: { id: user.userId },
      select: { tokenVersion: true, isActive: true, deletedAt: true },
    });
    if (!record || !record.isActive || record.deletedAt !== null || !user.sessionHash) {
      throw new UnauthorizedException({ code: 'AUTH_SESSION_UNAVAILABLE', message: 'Account or session is inactive or unavailable' });
    }
    const expiresIn = downloadTicketTtl();
    const ticket = await this.jwt.signAsync(
      {
        sub: user.userId,
        companyId: user.companyId,
        branchId: user.branchId,
        tokenVersion: record.tokenVersion,
        sessionHash: user.sessionHash,
        typ: DOWNLOAD_TICKET_TYPE,
      },
      {
        secret: process.env.JWT_ACCESS_SECRET,
        expiresIn,
      },
    );
    return { ticket, expiresIn };
  }

  async logout(userId: string, refreshToken?: string): Promise<void> {
    // Replayed sign-outs are harmless: only a live row is stamped, so the
    // revocation time of an already-ended session does not move. Without
    // `revokedAt: null` a second sign-out rewrote the timestamp and the audit
    // trail could no longer say when the session actually ended.
    if (refreshToken) {
      await this.prisma.refreshToken.updateMany({
        where: { userId, tokenHash: this.hashToken(refreshToken), revokedAt: null },
        data: { revokedAt: new Date() },
      });
    } else {
      await this.prisma.refreshToken.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }
    await this.audit.record({
      userId,
      action: 'LOGOUT',
      entity: 'users',
      entityId: userId,
    });
  }

  private async issueRefreshToken(userId: string): Promise<string> {
    const token = randomBytes(48).toString('base64url');
    const ttl = Number(process.env.JWT_REFRESH_TTL ?? 604800);
    await this.prisma.refreshToken.create({
      data: {
        userId,
        tokenHash: this.hashToken(token),
        expiresAt: new Date(Date.now() + ttl * 1000),
      },
    });
    return token;
  }

  /// Asks the person behind an open session to prove they are still the person
  /// behind it: the lock screen's own check.
  ///
  /// Deliberately separate from sign-in: the session, the company and the
  /// permissions are already known, and a wrong password here must not throw
  /// the session away. A refusal is recorded, so a run of wrong passwords on a
  /// locked tablet is visible to the shop instead of only to the person typing.
  async verifyPassword(
    user: { userId: string; companyId: string },
    password: string,
    context: { ip?: string | null; userAgent?: string | null } = {},
  ): Promise<void> {
    const record = await this.prisma.user.findUnique({
      where: { id: user.userId },
      select: { passwordHash: true, isActive: true, deletedAt: true },
    });
    const ok =
      record !== null &&
      record.isActive &&
      record.deletedAt === null &&
      (await argon2.verify(record.passwordHash, password).catch(() => false));
    if (!ok) {
      await this.audit.record({
        action: 'REAUTH_FAILED',
        entity: 'users',
        entityId: user.userId,
        companyId: user.companyId,
        ipAddress: context.ip ?? null,
        userAgent: context.userAgent ?? null,
      });
      throw new UnauthorizedException({
        code: 'REAUTH_FAILED',
        message: 'كلمة المرور غير صحيحة. البرنامج لسه مقفول — اكتب كلمة المرور الصح عشان ترجع تكمل.',
      });
    }
  }

  private hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private toSessionUser(
    user: {
      id: string;
      username: string;
      fullNameEn: string;
      fullNameAr: string;
      companyId: string;
      isActive: boolean;
      isSuperAdmin: boolean;
    },
    roles: string[],
    permissions: string[],
    branchId: string | null,
  ): SessionUser {
    return {
      id: user.id,
      username: user.username,
      fullName: user.fullNameEn,
      fullNameEn: user.fullNameEn,
      fullNameAr: user.fullNameAr ?? '',
      companyId: user.companyId,
      branchId,
      roles,
      permissions,
      isActive: user.isActive,
      isSuperAdmin: user.isSuperAdmin,
    };
  }
}
