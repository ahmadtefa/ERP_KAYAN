import { Prisma } from '@prisma/client';

import { PartyReconciliationService } from './party-reconciliation.service';
import { ReconciliationCenterService } from './reconciliation-center.service';

/// Which calendar day the reconciliation reports close on.
///
/// The smoke scenario in CI runs just after Cairo midnight and caught this:
/// the stray 25 debit was reversed, the mirror entry was dated the company's
/// day, and the centre still reported the 25 as a difference because its
/// default window had been read from the UTC day, one day behind. Every
/// posting date in the system is a company day, so the window must be too.
describe('the reconciliation window closes on the company day', () => {
  type Query = { sql?: string; values?: unknown[] };

  function fakePrisma(zone: string | null) {
    const seen: Query[] = [];
    const prisma = {
      $queryRaw: jest.fn(async (query: Query) => {
        seen.push(query);
        const text = String(query?.sql ?? '');
        if (text.includes('accountCodeScheme')) return [{ scheme: 'LEGACY' }];
        if (text.includes('timezone')) return [{ timezone: zone }];
        return [{ net: new Prisma.Decimal(0) }];
      }),
      account: { findFirst: jest.fn(async () => ({ id: 'acc-inventory', code: '1104', nameEn: 'Inventory', nameAr: 'المخزون' })) },
      stockBalance: { aggregate: jest.fn(async () => ({ _sum: { value: new Prisma.Decimal(0) } })) },
      salesInvoice: { findMany: jest.fn(async () => []) },
      purchaseInvoice: { findMany: jest.fn(async () => []) },
    };
    return { prisma, seen };
  }

  const parties = {
    receivables: jest.fn(async () => ({})),
    payables: jest.fn(async () => ({})),
  } as never;
  const fixedAssets = {
    summary: jest.fn(async () => ({
      assetAccounts: [],
      accumulatedAccounts: [],
      totals: { bookValue: '0', cost: '0', accumulatedDepreciation: '0' },
    })),
  } as never;

  // 00:40 in Cairo on 2 December is still 1 December in UTC: the exact gap the
  // CI run fell into.
  const justAfterCairoMidnight = new Date('2026-12-01T22:40:00.000Z');

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(justAfterCairoMidnight);
  });
  afterEach(() => jest.useRealTimers());

  it('reads the centre as of the company day, not the UTC day', async () => {
    const { prisma } = fakePrisma('Africa/Cairo');
    const service = new ReconciliationCenterService(prisma as never, parties, fixedAssets);
    const report = await service.center('company-1', {});
    expect(report.asOf).toBe('2026-12-02');
  });

  it('leaves a company on UTC with the UTC day', async () => {
    const { prisma } = fakePrisma('UTC');
    const service = new ReconciliationCenterService(prisma as never, parties, fixedAssets);
    const report = await service.center('company-1', {});
    expect(report.asOf).toBe('2026-12-01');
  });

  it('still honours a day the caller names', async () => {
    const { prisma } = fakePrisma('Africa/Cairo');
    const service = new ReconciliationCenterService(prisma as never, parties, fixedAssets);
    const report = await service.center('company-1', { asOf: '2026-11-30T00:00:00.000Z' });
    expect(report.asOf).toBe('2026-11-30');
  });

  it('binds the party reconciliation to the company day too', async () => {
    const { prisma, seen } = fakePrisma('Africa/Cairo');
    const service = new PartyReconciliationService(prisma as never);
    await service.receivables('company-1', {}).catch(() => undefined);
    const ledger = seen.find((query) => String(query?.sql ?? '').includes('journal_lines'));
    expect(ledger).toBeDefined();
    const bound = (ledger?.values ?? []).find((value) => value instanceof Date) as Date | undefined;
    expect(bound?.toISOString()).toBe('2026-12-02T00:00:00.000Z');
  });
});
