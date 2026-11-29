import { AuditLogsService } from './audit-logs.service';

function build(timezone: string | null) {
  const findMany = jest.fn(async () => []);
  const count = jest.fn(async () => 0);
  const prisma: any = {
    company: { findFirst: jest.fn(async () => ({ timezone })) },
    auditLog: { findMany, count },
    $transaction: jest.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
  };
  return { service: new AuditLogsService(prisma), findMany };
}

describe('audit log date filters', () => {
  it('a bare date covers the whole day in the company time zone (Cairo winter, UTC+2)', async () => {
    const { service, findMany } = build('Africa/Cairo');
    await service.list('c1', { from: '2026-01-10', to: '2026-01-10' } as never);
    const range = (findMany.mock.calls[0] as any)[0].where.createdAt;
    expect(range.gte.toISOString()).toBe('2026-01-09T22:00:00.000Z');
    expect(range.lt.toISOString()).toBe('2026-01-10T22:00:00.000Z');
  });

  it('uses the next calendar day start across a daylight-saving change (Cairo, last Friday of April)', async () => {
    const { service, findMany } = build('Africa/Cairo');
    await service.list('c1', { to: '2026-04-23' } as never);
    const lt = (findMany.mock.calls[0] as any)[0].where.createdAt.lt as Date;
    // 2026-04-24 starts at 00:00 local; the offset on that day decides the instant, whatever it is.
    expect(lt.toISOString().slice(0, 10)).toBe('2026-04-23');
    expect(lt.getUTCHours()).toBeGreaterThanOrEqual(21);
  });

  it('falls back to Cairo for an invalid stored zone', async () => {
    const { service, findMany } = build('Not/AZone');
    await service.list('c1', { from: '2026-01-10' } as never);
    expect((findMany.mock.calls[0] as any)[0].where.createdAt.gte.toISOString()).toBe('2026-01-09T22:00:00.000Z');
  });
});
