import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PermissionsGuard } from './permissions.guard';

const contextFor = (user: unknown) => ({
  getHandler: () => 'h', getClass: () => 'c',
  switchToHttp: () => ({ getRequest: () => ({ user }) }),
}) as never;

function guardNeeding(codes: string[], prisma?: unknown) {
  const reflector = { getAllAndOverride: () => codes } as unknown as Reflector;
  return new PermissionsGuard(reflector, prisma as never);
}

describe('PermissionsGuard refusal', () => {
  it('names the missing permission in Arabic, not by its code', async () => {
    const prisma = { permission: { findMany: jest.fn().mockResolvedValue([{ code: 'purchases.orders.approve', nameAr: 'اعتماد أوامر الشراء' }]) } };
    const error = await guardNeeding(['purchases.orders.approve'], prisma)
      .canActivate(contextFor({ permissions: [], isSuperAdmin: false })).catch((e) => e);
    expect(error).toBeInstanceOf(ForbiddenException);
    const message = (error as ForbiddenException).getResponse() as { message: string; params: { permission: string } };
    expect(message.message).toContain('(اعتماد أوامر الشراء)');
    expect(message.message.split('/')[0]).not.toContain('purchases.orders.approve');
    expect(message.params.permission).toBe('purchases.orders.approve');
  });

  it('falls back to the code when the name cannot be read', async () => {
    const prisma = { permission: { findMany: jest.fn().mockRejectedValue(new Error('down')) } };
    const error = await guardNeeding(['x.y.z'], prisma).canActivate(contextFor({ permissions: [] })).catch((e) => e);
    expect(((error as ForbiddenException).getResponse() as { message: string }).message).toContain('(x.y.z)');
  });

  it('lets a holder of the permission through', async () => {
    await expect(guardNeeding(['x.y.z']).canActivate(contextFor({ permissions: ['x.y.z'] }))).resolves.toBe(true);
  });
});
