import * as argon2 from 'argon2';
import { UsersService } from './users.service';

describe('administrator password reset', () => {
  it('updates the password and invalidates access and refresh sessions in one transaction', async () => {
    const update = jest.fn().mockReturnValue('user-update');
    const revoke = jest.fn().mockReturnValue('refresh-revoke');
    const transaction = jest.fn().mockResolvedValue([]);
    const prisma = {
      user: { findFirst: jest.fn().mockResolvedValue({ id: 'employee', companyId: 'company', isSuperAdmin: false }), update },
      userRole: { findMany: jest.fn().mockResolvedValue([{ role: { rolePermissions: [{ permission: { code: 'sales.read' } }] } }]) },
      userPermission: { findMany: jest.fn().mockResolvedValue([]) },
      refreshToken: { updateMany: revoke },
      $transaction: transaction,
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new UsersService(prisma as never, audit as never, {} as never);
    await expect(service.changePassword('company', 'manager', 'employee', 'new-password-123', false, ['sales.read', 'admin.users.manage']))
      .resolves.toEqual({ id: 'employee', sessionsRevoked: true });
    const args = update.mock.calls[0][0];
    expect(args.where).toEqual({ id: 'employee' });
    expect(args.data).toMatchObject({ tokenVersion: { increment: 1 }, failedLoginCount: 0, lockedUntil: null });
    expect(await argon2.verify(args.data.passwordHash, 'new-password-123')).toBe(true);
    expect(revoke).toHaveBeenCalledWith({ where: { userId: 'employee', revokedAt: null }, data: { revokedAt: expect.any(Date) } });
    expect(transaction).toHaveBeenCalledWith(['user-update', 'refresh-revoke']);
  });

  it('refuses to reset the password of a user who holds a permission the actor does not hold', async () => {
    const prisma = {
      user: { findFirst: jest.fn().mockResolvedValue({ id: 'admin', companyId: 'company', isSuperAdmin: false }), update: jest.fn() },
      userRole: { findMany: jest.fn().mockResolvedValue([{ role: { rolePermissions: [{ permission: { code: 'sales.read' } }, { permission: { code: 'admin.backup' } }] } }]) },
      userPermission: { findMany: jest.fn().mockResolvedValue([]) },
      refreshToken: { updateMany: jest.fn() },
      $transaction: jest.fn(),
    };
    const service = new UsersService(prisma as never, { record: jest.fn() } as never, {} as never);
    await expect(service.changePassword('company', 'manager', 'admin', 'new-password-123', false, ['sales.read']))
      .rejects.toMatchObject({ response: { code: 'PASSWORD_RESET_TARGET_HAS_MORE' } });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
