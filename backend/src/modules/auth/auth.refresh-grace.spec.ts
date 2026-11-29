import { UnauthorizedException } from '@nestjs/common';
import { AuthService, REFRESH_GRACE_SECONDS } from './auth.service';

function build(revokedSecondsAgo: number | null, successorAlive: boolean) {
  const user = {
    id: 'u1', username: 'admin', companyId: 'c1', isActive: true, isSuperAdmin: true, tokenVersion: 1, deletedAt: null,
    company: { isActive: true, deletedAt: null }, userRoles: [], branches: [], userPermissions: [],
  };
  const refreshToken = {
    findUnique: jest.fn().mockResolvedValue({
      id: 'rt-old', userId: 'u1', expiresAt: new Date(Date.now() + 3600_000), user,
      revokedAt: revokedSecondsAgo === null ? null : new Date(Date.now() - revokedSecondsAgo * 1000),
    }),
    findFirst: jest.fn().mockResolvedValue(successorAlive ? { id: 'rt-new' } : null),
    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    create: jest.fn().mockResolvedValue({}),
  };
  const jwt = { signAsync: jest.fn().mockResolvedValue('access') };
  const service = new AuthService({ refreshToken, company: { count: jest.fn().mockResolvedValue(1) } } as never, jwt as never, { record: jest.fn() } as never);
  return { service, refreshToken };
}

beforeAll(() => { process.env.KAYAN_REFRESH_GRACE_SECONDS = String(REFRESH_GRACE_SECONDS); });
afterAll(() => { delete process.env.KAYAN_REFRESH_GRACE_SECONDS; });

describe('refresh token lost-reply grace window', () => {
  it('lets the program retry a rotation whose reply was lost, while the new session is alive', async () => {
    const { service, refreshToken } = build(5, true);
    const result = await service.refresh('old-token');
    expect(result.accessToken).toBe('access');
    expect(refreshToken.create).toHaveBeenCalledTimes(1);
    expect(refreshToken.updateMany).not.toHaveBeenCalled();
  });

  it('refuses after the window', async () => {
    const { service, refreshToken } = build(REFRESH_GRACE_SECONDS + 5, true);
    await expect(service.refresh('old-token')).rejects.toBeInstanceOf(UnauthorizedException);
    expect(refreshToken.create).not.toHaveBeenCalled();
  });

  it('refuses when the session it rotated into has ended (sign-out or revoke)', async () => {
    const { service, refreshToken } = build(5, false);
    await expect(service.refresh('old-token')).rejects.toBeInstanceOf(UnauthorizedException);
    expect(refreshToken.create).not.toHaveBeenCalled();
  });

  it('a live token still rotates normally', async () => {
    const { service, refreshToken } = build(null, false);
    await service.refresh('live-token');
    expect(refreshToken.updateMany).toHaveBeenCalledTimes(1);
  });
});

describe('refresh token grace is off by default', () => {
  it('refuses a rotated token straight away when no grace is configured', async () => {
    delete process.env.KAYAN_REFRESH_GRACE_SECONDS;
    const { service, refreshToken } = build(1, true);
    await expect(service.refresh('old-token')).rejects.toBeInstanceOf(UnauthorizedException);
    expect(refreshToken.create).not.toHaveBeenCalled();
  });
});
