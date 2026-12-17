import { Prisma } from '@prisma/client';
import { PartyOffsetsService } from './party-offsets.service';

type Captured = { text: string; values: unknown[] };

/**
 * The settlement preview read its "as of" date from the UTC clock, so at 22:32 UTC on the 17th a
 * Cairo company (already on the 18th) got a preview with no open document at all: the invoices it
 * had just posted carry the 18th and were filtered out by `invoiceDate <= 2026-12-17`.
 *
 * This pins the preview to the company's own day. It is the read that the installed-program
 * scenario failed on, so the assertion is about the date the query is given, not about a message.
 */
function stubPrisma(zone: string) {
  const captured: Captured[] = [];
  const prisma = {
    $queryRaw: async (sql: Prisma.Sql) => {
      const anySql = sql as unknown as { sql?: string; text?: string; values?: unknown[] };
      const text = anySql.sql ?? anySql.text ?? String(sql);
      if (text.includes('FROM companies')) return [{ timezone: zone }];
      captured.push({ text, values: anySql.values ?? [] });
      return [];
    },
  };
  return { prisma: prisma as never, captured };
}

function service(prisma: never) {
  const stub = new Proxy({}, { get: () => () => undefined }) as never;
  return new PartyOffsetsService(prisma, stub, stub, stub, stub);
}

const LATE_EVENING_UTC = new Date('2026-12-17T22:32:00.000Z');

describe('settlement preview reads the company day', () => {
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(LATE_EVENING_UTC);
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('uses the end of the company day when no as-of date is given', async () => {
    const { prisma, captured } = stubPrisma('Africa/Cairo');
    const preview = await service(prisma).preview('company-1', {
      customerId: '11111111-1111-1111-1111-111111111111',
      supplierId: '22222222-2222-2222-2222-222222222222',
    });

    expect(preview.asOf).toBe('2026-12-18');
    const dates = captured
      .flatMap((call) => call.values)
      .filter((value): value is Date => value instanceof Date)
      .map((value) => value.toISOString());
    expect(dates.length).toBeGreaterThan(0);
    for (const iso of dates) expect(iso).toBe('2026-12-18T23:59:59.999Z');
  });

  it('still honours an explicit as-of date', async () => {
    const { prisma } = stubPrisma('Africa/Cairo');
    const preview = await service(prisma).preview('company-1', {
      customerId: '11111111-1111-1111-1111-111111111111',
      supplierId: '22222222-2222-2222-2222-222222222222',
      asOf: '2026-12-01',
    });

    expect(preview.asOf).toBe('2026-12-01');
  });
});
