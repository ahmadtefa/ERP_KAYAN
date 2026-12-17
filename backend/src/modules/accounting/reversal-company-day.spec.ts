import { JournalStatus, Prisma } from '@prisma/client';

import { PostingService } from './posting.service';

/**
 * A reversal has two halves - the mirror entry and the stock movement it undoes - and they have to land on the same
 * day. The movement is dated the company's own calendar day; a reversal done just after the company's midnight on a
 * clock that has not got there yet (a UTC server, a PC left on UTC) used to stamp the entry with the instant, and the
 * reconciliation centre then read the posting without its movement: an inventory difference of exactly the reversed
 * value. This pins the entry to the company day at every hour of the day.
 */
const COMPANY = '11111111-1111-4111-8111-111111111111';
const ORIGINAL = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function txStub() {
  const created: Array<Record<string, unknown>> = [];
  const tx = {
    $queryRaw: jest.fn(async (query: Prisma.Sql) =>
      String((query as unknown as { sql: string }).sql).includes('FROM companies') ? [{ timezone: 'Africa/Cairo' }] : [],
    ),
    journalEntry: {
      findFirst: jest.fn(async () => ({
        id: ORIGINAL,
        companyId: COMPANY,
        branchId: 'branch-1',
        entryNumber: 'SI-000001',
        entryDate: new Date('2026-12-16T00:00:00.000Z'),
        status: JournalStatus.POSTED,
        currency: 'EGP',
        totalDebit: new Prisma.Decimal(2000),
        totalCredit: new Prisma.Decimal(2000),
        sourceType: 'SALES_INVOICE',
        sourceId: 'doc-1',
        sourceNumber: 'SI-000001',
        lines: [
          {
            lineNumber: 1,
            accountId: 'account-1',
            debit: new Prisma.Decimal(2000),
            credit: new Prisma.Decimal(0),
            description: 'invoice',
            costCenterId: null,
            allocations: [],
          },
        ],
      })),
      updateMany: jest.fn(async () => ({ count: 1 })),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        created.push(data);
        return { id: 'mirror-1', entryNumber: data.entryNumber };
      }),
    },
    cashAccount: { findMany: jest.fn(async () => []) },
  };
  return { tx, created };
}

function service() {
  const numbers = { next: jest.fn(async () => 'JV-000042') };
  const periods = { periodFor: jest.fn(async () => null) };
  const costCenters = { validate: jest.fn(async () => undefined) };
  return new PostingService(numbers as never, periods as never, costCenters as never);
}

describe('a reversal is dated the company day, so its two halves land together', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    // 23:56 UTC on the 16th is 01:56 on the 17th in Cairo: the company day has
    // already turned over while the server's UTC day has not.
    jest.setSystemTime(new Date('2026-12-16T23:56:00.000Z'));
  });
  afterEach(() => jest.useRealTimers());

  it('the mirror entry carries the same day as the stock movement it undoes', async () => {
    const { tx, created } = txStub();
    await service().reverse(tx as never, COMPANY, 'user-1', ORIGINAL, 'Reversal of sales invoice SI-000001');
    expect(created).toHaveLength(1);
    expect((created[0].entryDate as Date).toISOString()).toBe('2026-12-17T00:00:00.000Z');
  });

  it('a caller that names a day still gets exactly that day', async () => {
    const { tx, created } = txStub();
    await service().reverse(tx as never, COMPANY, 'user-1', ORIGINAL, 'Reversal', new Date('2026-12-10T00:00:00.000Z'));
    expect((created[0].entryDate as Date).toISOString()).toBe('2026-12-10T00:00:00.000Z');
  });
});
