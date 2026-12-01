import { BatchesService } from './batches.service';
import { companyTodayDate } from '../../common/time/company-today';

/// "Expiring within N days" (review 456): a lot already past its date belongs
/// to the expired list, so the window starts today - it never reaches back.
describe('the expiring-lots window', () => {
  function service() {
    let capturedWhere: Record<string, unknown> | undefined;
    const prisma = {
      itemBatch: {
        findMany: async (args: { where: Record<string, unknown> }) => {
          capturedWhere = args.where;
          return [];
        },
        count: async () => 0,
      },
      storageLocation: { findMany: async () => [] },
      $queryRaw: async () => [],
    };
    const svc = Object.create(BatchesService.prototype) as BatchesService;
    (svc as unknown as { prisma: unknown }).prisma = prisma;
    return { svc, where: () => capturedWhere };
  }

  it('starts the expiry window today, so already-expired lots stay out', async () => {
    const { svc, where } = service();

    await svc.list('c-1', { expiringInDays: 30 });

    const expiry = where()?.expiryDate as { not: null; gte: Date; lte: Date };
    expect(expiry).toBeDefined();
    expect(expiry.not).toBeNull();
    expect(expiry.gte.getTime()).toBe(companyTodayDate().getTime());
    expect(expiry.lte.getTime()).toBeGreaterThan(expiry.gte.getTime());
  });

  it('adds no expiry filter when the screen did not ask for one', async () => {
    const { svc, where } = service();

    await svc.list('c-1', {});

    expect(where()?.expiryDate).toBeUndefined();
  });
});
