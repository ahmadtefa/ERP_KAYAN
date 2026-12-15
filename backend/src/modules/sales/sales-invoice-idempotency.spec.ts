import { Prisma } from '@prisma/client';

import { SalesInvoicesService } from './sales-invoices.service';

const COMPANY_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const BRANCH_ID = '33333333-3333-4333-8333-333333333333';
const INVOICE_ID = '44444444-4444-4444-8444-444444444444';
const CUSTOMER_ID = '66666666-6666-4666-8666-666666666666';

/// One invoice per creation key.
///
/// A dropped connection after a save used to leave the screen without the new
/// invoice's id, so pressing again created a second draft for one act of
/// selling. The key now travels with the request: the retry is answered with
/// the invoice that key already created, and the unique index on
/// (companyId, idempotencyKey) holds that even for two simultaneous retries.
function serviceWith(rows: Array<{ id: string }>, options: { duplicateOnCreate?: boolean } = {}) {
  const stored: Array<{ id: string; idempotencyKey: string | null }> = [];
  let nextId = 0;
  const prisma = {
    salesInvoice: {
      findFirst: jest.fn(async ({ where }: { where: { idempotencyKey?: string } }) =>
        rows.find(() => true) && where.idempotencyKey
          ? stored.find((row) => row.idempotencyKey === where.idempotencyKey) ?? null
          : null,
      ),
    },
    $transaction: jest.fn(async (work: (tx: unknown) => Promise<unknown>) => work({})),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined), recordRequired: jest.fn().mockResolvedValue(undefined) };
  const service = new SalesInvoicesService(
    prisma as never,
    { next: jest.fn().mockResolvedValue('SI-0001') } as never,
    {} as never,
    {} as never,
    {} as never,
    { resolve: jest.fn() } as never,
    {} as never,
    audit as never,
    {} as never,
    {} as never,
    { assertCanPost: async () => undefined, assertPeriodCanPost: async () => undefined } as never,
  );
  const created: Array<{ id: string; invoiceNumber: string; totalAmount: Prisma.Decimal }> = [];
  jest.spyOn(service, 'createInTransaction').mockImplementation(async (_c, _b, _u, dto: any) => {
    if (options.duplicateOnCreate && stored.some((row) => row.idempotencyKey === dto.idempotencyKey)) {
      throw new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: 'test',
      });
    }
    nextId += 1;
    const row = {
      id: `${INVOICE_ID}-${nextId}`,
      invoiceNumber: `SI-000${nextId}`,
      totalAmount: new Prisma.Decimal(0),
      idempotencyKey: (dto.idempotencyKey ?? '').trim() || null,
    };
    stored.push({ id: row.id, idempotencyKey: row.idempotencyKey });
    created.push(row);
    return row as never;
  });
  jest.spyOn(service, 'findOne').mockImplementation(async (_company, id: string) => {
    const row = stored.find((entry) => entry.id === id);
    return { id, invoiceNumber: row ? `SI-${row.id.slice(-1)}` : 'SI-1' } as never;
  });
  return { service, prisma, created, stored };
}

const body = {
  invoiceDate: '2026-12-15',
  customerId: CUSTOMER_ID,
  lines: [{ itemId: '55555555-5555-4555-8555-555555555555', quantity: '1', unitPrice: '2000' }],
} as never;

describe('SalesInvoicesService.create idempotency', () => {
  it('answers a retry with the invoice the same key already created', async () => {
    const { service, created } = serviceWith([{ id: INVOICE_ID }]);

    const first = await service.create(COMPANY_ID, BRANCH_ID, USER_ID, { ...(body as object), idempotencyKey: 'inv-abc' } as never);
    const second = await service.create(COMPANY_ID, BRANCH_ID, USER_ID, { ...(body as object), idempotencyKey: 'inv-abc' } as never);

    expect(created).toHaveLength(1);
    expect(second.id).toBe(first.id);
  });

  it('creates a new invoice when the screen carries a new key', async () => {
    const { service, created } = serviceWith([{ id: INVOICE_ID }]);

    await service.create(COMPANY_ID, BRANCH_ID, USER_ID, { ...(body as object), idempotencyKey: 'inv-abc' } as never);
    await service.create(COMPANY_ID, BRANCH_ID, USER_ID, { ...(body as object), idempotencyKey: 'inv-def' } as never);

    expect(created).toHaveLength(2);
  });

  it('returns the winner when two retries race and the index refuses the second', async () => {
    const { service, created } = serviceWith([{ id: INVOICE_ID }], { duplicateOnCreate: true });

    const first = await service.create(COMPANY_ID, BRANCH_ID, USER_ID, { ...(body as object), idempotencyKey: 'inv-race' } as never);
    const second = await service.create(COMPANY_ID, BRANCH_ID, USER_ID, { ...(body as object), idempotencyKey: 'inv-race' } as never);

    expect(created).toHaveLength(1);
    expect(second.id).toBe(first.id);
  });

  it('keeps creating invoices with no key, as older clients do', async () => {
    const { service, created } = serviceWith([{ id: INVOICE_ID }]);

    await service.create(COMPANY_ID, BRANCH_ID, USER_ID, { ...(body as object) } as never);
    await service.create(COMPANY_ID, BRANCH_ID, USER_ID, { ...(body as object) } as never);

    expect(created).toHaveLength(2);
  });
});
