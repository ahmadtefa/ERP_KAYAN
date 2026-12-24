import { UnauthorizedException } from '@nestjs/common';
import * as argon2 from 'argon2';

jest.mock('argon2', () => ({
  ...jest.requireActual('argon2'),
  verify: jest.fn(),
}));
import { AuthService } from './auth.service';

/// The lock screen's check: an open session proves the password again.
///
/// What matters here is that a wrong password changes nothing except the audit
/// trail - the session stays, the person can try again - and that the refusal
/// says nothing about whether the account exists, because the caller already
/// has the session.
function build(record: unknown) {
  const prisma = {
    user: { findUnique: jest.fn().mockResolvedValue(record) },
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new AuthService(prisma as never, {} as never, audit as never);
  return { service, prisma, audit };
}

const user = { userId: 'user-1', companyId: 'company-1' };

describe('POST /auth/verify-password', () => {
  it('lets the right password through and writes nothing', async () => {
    jest.mocked(argon2.verify).mockResolvedValue(true);
    const { service, audit } = build({ passwordHash: 'stored', isActive: true, deletedAt: null });

    await expect(service.verifyPassword(user, 'right')).resolves.toBeUndefined();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('refuses a wrong password and records it, leaving the session alone', async () => {
    jest.mocked(argon2.verify).mockResolvedValue(false);
    const { service, audit } = build({ passwordHash: 'stored', isActive: true, deletedAt: null });

    await expect(service.verifyPassword(user, 'wrong', { ip: '10.0.0.4' })).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'REAUTH_FAILED',
        entity: 'users',
        entityId: 'user-1',
        companyId: 'company-1',
        ipAddress: '10.0.0.4',
      }),
    );
  });

  it('refuses for an account that is gone or switched off, without inventing a hash check', async () => {
    jest.mocked(argon2.verify).mockClear();
    const { service, audit } = build(null);

    await expect(service.verifyPassword(user, 'anything')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(argon2.verify).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'REAUTH_FAILED' }),
    );
  });

  it('treats a malformed stored hash as a refusal, not a crash', async () => {
    jest.mocked(argon2.verify).mockRejectedValue(new Error('invalid hash'));
    const { service } = build({ passwordHash: 'not-a-hash', isActive: true, deletedAt: null });

    await expect(service.verifyPassword(user, 'right')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });
});
