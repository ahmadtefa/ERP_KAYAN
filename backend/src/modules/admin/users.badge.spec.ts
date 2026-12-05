import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { badgeHash } from '../../common/security/badge-code';
import { UsersService } from './users.service';

const COMPANY = 'company-1';
const ACTOR = 'actor-1';
const USER = 'user-1';

function build(options: { existing?: { id: string; badgeCodeHash: string | null } | null; updateError?: unknown } = {}) {
  const prisma = {
    user: {
      findFirst: jest.fn(async () => ('existing' in options ? options.existing : { id: USER, badgeCodeHash: null })),
      update: jest.fn(async () => {
        if (options.updateError) throw options.updateError;
        return {};
      }),
    },
  };
  const audit = { record: jest.fn(async () => undefined) };
  const service = new UsersService(prisma as never, audit as never, {} as never);
  return { service, prisma, audit };
}

describe('the cashier badge on a user', () => {
  it('stores only a fingerprint of the code, never the code, and leaves the password alone', async () => {
    const t = build();
    const result = await t.service.setBadge(COMPANY, ACTOR, USER, ' EMP-0042 ');
    expect(result).toEqual({ id: USER, hasBadge: true });
    const data = (t.prisma.user.update.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0].data;
    expect(data.badgeCodeHash).toBe(badgeHash(COMPANY, 'EMP-0042'));
    expect(JSON.stringify(data)).not.toContain('EMP-0042');
    expect(Object.keys(data).sort()).toEqual(['badgeCodeHash', 'badgeSetAt', 'updatedBy']);
    expect(t.audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'user.badge_set', entityId: USER }));
  });

  it('a new code replaces the old one, and the audit says replaced', async () => {
    const t = build({ existing: { id: USER, badgeCodeHash: 'old' } });
    await t.service.setBadge(COMPANY, ACTOR, USER, 'NEWCODE1');
    expect(t.audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'user.badge_replaced' }));
  });

  it('null removes the badge', async () => {
    const t = build({ existing: { id: USER, badgeCodeHash: 'old' } });
    const result = await t.service.setBadge(COMPANY, ACTOR, USER, null);
    expect(result.hasBadge).toBe(false);
    expect(t.prisma.user.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ badgeCodeHash: null, badgeSetAt: null }) }));
    expect(t.audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'user.badge_cleared' }));
  });

  it('refuses a code a scanner could not type, before touching the account', async () => {
    for (const code of ['', 'ab', 'has space', 'x'.repeat(65), 'عربي1234']) {
      const t = build();
      await expect(t.service.setBadge(COMPANY, ACTOR, USER, code)).rejects.toBeInstanceOf(BadRequestException);
      expect(t.prisma.user.update).not.toHaveBeenCalled();
    }
  });

  it('refuses a code another person holds, without saying who', async () => {
    const clash = new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: 'test', meta: { target: ['companyId', 'badgeCodeHash'] } });
    const t = build({ updateError: clash });
    await expect(t.service.setBadge(COMPANY, ACTOR, USER, 'TAKEN-001')).rejects.toBeInstanceOf(ConflictException);
    expect(t.audit.record).not.toHaveBeenCalled();
  });

  it('an unknown user is not found', async () => {
    const t = build({ existing: null });
    await expect(t.service.setBadge(COMPANY, ACTOR, USER, 'EMP-0042')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('the same code gives a different fingerprint in another company', () => {
    expect(badgeHash('a', 'EMP-1')).not.toBe(badgeHash('b', 'EMP-1'));
    expect(badgeHash('a', ' EMP-1 ')).toBe(badgeHash('a', 'EMP-1'));
  });
});
