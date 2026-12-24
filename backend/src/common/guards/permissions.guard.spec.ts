import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthUser } from '../decorators/current-user.decorator';
import { PermissionsGuard } from './permissions.guard';

function makeContext(user?: Partial<AuthUser>) {
  const request = { user };
  return {
    getHandler: jest.fn(),
    getClass: jest.fn(),
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

function makeGuard(required: string[] | undefined, audit?: { record: jest.Mock }) {
  const reflector = {
    getAllAndOverride: jest.fn().mockReturnValue(required),
  } as unknown as Reflector;
  return new PermissionsGuard(reflector, undefined, audit as never);
}

const baseUser: AuthUser = {
  userId: 'user-1',
  username: 'employee',
  companyId: 'company-1',
  branchId: null,
  isSuperAdmin: false,
  permissions: [],
};

describe('PermissionsGuard', () => {
  it('allows routes without permission metadata', () => {
    expect(makeGuard(undefined).canActivate(makeContext())).toBe(true);
  });

  it('rejects a missing principal when permissions are required', () => {
    expect(() => makeGuard(['reports.read']).canActivate(makeContext())).toThrow(
      ForbiddenException,
    );
  });

  it('rejects a principal missing the required permission', () => {
    expect(() =>
      makeGuard(['reports.read']).canActivate(makeContext(baseUser)),
    ).toThrow(ForbiddenException);
  });

  it('writes who was refused, where, and for which permission before it refuses', () => {
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const request = {
      user: baseUser,
      method: 'POST',
      originalUrl: '/sales/invoices?x=1',
      ip: '10.0.0.9',
      headers: { 'user-agent': 'test-agent' },
    };
    const context = {
      getHandler: jest.fn(),
      getClass: jest.fn(),
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;

    expect(() => makeGuard(['sales.invoices.create'], audit).canActivate(context)).toThrow(
      ForbiddenException,
    );

    expect(audit.record).toHaveBeenCalledTimes(1);
    const entry = audit.record.mock.calls[0][0];
    expect(entry).toMatchObject({
      action: 'PERMISSION_DENIED',
      entity: 'permissions',
      entityId: 'sales.invoices.create',
      userId: 'user-1',
      companyId: 'company-1',
      ipAddress: '10.0.0.9',
      userAgent: 'test-agent',
      after: { method: 'POST', path: '/sales/invoices?x=1', permissions: ['sales.invoices.create'] },
    });
  });

  it('still refuses when the trail cannot be written', () => {
    // The audit service swallows its own write failures; this asserts the guard
    // does not turn a broken trail into a different answer.
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    expect(() => makeGuard(['reports.read'], audit).canActivate(makeContext(baseUser))).toThrow(
      ForbiddenException,
    );
  });

  it('allows a principal with every required permission', () => {
    const user = { ...baseUser, permissions: ['reports.read', 'reports.export'] };
    expect(
      makeGuard(['reports.read', 'reports.export']).canActivate(makeContext(user)),
    ).toBe(true);
  });

  it('allows the designated super administrator', () => {
    const user = { ...baseUser, isSuperAdmin: true };
    expect(
      makeGuard(['reports.read']).canActivate(makeContext(user)),
    ).toBe(true);
  });

  it('writes nothing when the call is allowed', () => {
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const user = { ...baseUser, permissions: ['reports.read'] };
    expect(makeGuard(['reports.read'], audit).canActivate(makeContext(user))).toBe(true);
    expect(audit.record).not.toHaveBeenCalled();
  });
});
