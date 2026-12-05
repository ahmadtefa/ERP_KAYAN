import { createHash } from 'node:crypto';

import { Prisma } from '@prisma/client';

import { PosService } from './pos.service';

/// A till's behaviour, proven against a mocked database.
///
/// What these tests are for: the money. A sale that arrives twice must become
/// one invoice; a sale larger than the shelf must never vanish; a sale whose
/// posting is refused must still leave the draft behind. Each of those is a
/// way a real shop loses or doubles money, and none of them needs a database
/// to prove the decision - only the calls the service makes.
const COMPANY = 'company-1';
const BRANCH = 'branch-1';
const WAREHOUSE = 'wh-1';
const CUSTOMER = 'cust-1';
const USER = 'user-1';
const DEVICE = 'dev-1';

const D = (value: string | number) => new Prisma.Decimal(value);

function deviceRow(overrides: Record<string, unknown> = {}) {
  return {
    id: DEVICE,
    companyId: COMPANY,
    branchId: BRANCH,
    code: 'POS-01',
    nameAr: 'كاشير 1',
    nameEn: 'Till 1',
    warehouseId: WAREHOUSE,
    cashAccountId: 'cash-1',
    customerId: CUSTOMER,
    userId: USER,
    allowOverIssue: true,
    revokedAt: null,
    ...overrides,
  };
}

function sale(overrides: Record<string, unknown> = {}) {
  return {
    clientKey: 'POS-01-000001',
    receiptNumber: 'R-1',
    invoiceDate: '2026-12-05',
    soldAt: '2026-12-05T10:00:00.000Z',
    lines: [{ itemId: 'item-1', quantity: '5', unitPrice: '100.0000' }],
    ...overrides,
  } as never;
}

function build(options: {
  device?: Record<string, unknown> | null;
  stock?: Array<{ itemId: string; quantity: Prisma.Decimal; value: Prisma.Decimal }>;
  item?: Record<string, unknown>;
  seen?: Record<string, unknown> | null;
  postError?: unknown;
} = {}) {
  const tx = {
    salesInvoice: {
      update: jest.fn(async () => ({ id: 'inv-1', invoiceNumber: 'SI-000001' })),
    },
  };

  const prisma = {
    posDevice: {
      findFirst: jest.fn(async () => ('device' in options ? options.device : deviceRow())),
      findMany: jest.fn(async () => []),
      create: jest.fn(),
      update: jest.fn(async () => ({})),
    },
    posSale: {
      findUnique: jest.fn(async () => options.seen ?? null),
      findMany: jest.fn(async () => []),
      create: jest.fn(async () => ({})),
    },
    posSyncBatch: { create: jest.fn(async () => ({})), updateMany: jest.fn(async () => ({ count: 1 })) },
    item: {
      findMany: jest.fn(async () => [
        options.item ?? { id: 'item-1', code: 'IT-1', nameAr: 'صنف', isStockTracked: true, purchasePrice: null },
      ]),
    },
    warehouseStockBalance: {
      findMany: jest.fn(async () => options.stock ?? [{ itemId: 'item-1', quantity: D(2), value: D(100) }]),
    },
    salesInvoice: {
      findFirst: jest.fn(async () => ({ id: 'inv-1', invoiceNumber: 'SI-000001' })),
      findMany: jest.fn(async () => []),
    },
    company: { findFirst: jest.fn(async () => ({ nameAr: 'شركة', nameEn: 'Co', currency: 'EGP' })) },
    $transaction: jest.fn(async (input: unknown) =>
      typeof input === 'function' ? (input as (t: typeof tx) => unknown)(tx) : Promise.all(input as Array<Promise<unknown>>),
    ),
  };

  const sales = {
    createInTransaction: jest.fn(async () => ({ id: 'inv-1', invoiceNumber: 'SI-000001' })),
    post: jest.fn(async () => {
      if (options.postError) throw options.postError;
      return { id: 'inv-1' };
    }),
  };
  const stockDocuments = {
    create: jest.fn(async () => ({ id: 'doc-1' })),
    post: jest.fn(async () => ({ id: 'doc-1' })),
  };
  const notifications = { raiseSafely: jest.fn(async () => undefined) };
  const audit = { record: jest.fn(async () => undefined) };

  const service = new PosService(
    prisma as never,
    sales as never,
    stockDocuments as never,
    notifications as never,
    audit as never,
  );
  return { service, prisma, sales, stockDocuments, notifications, tx };
}

const codedError = (code: string, message = 'refused') =>
  Object.assign(new Error(message), { getResponse: () => ({ code, message }) });

describe('a sale from a till', () => {
  it('becomes one invoice, and a resent batch books nothing twice', async () => {
    const first = build();
    const result = await first.service.syncSales(COMPANY, USER, { batchKey: 'b1', sales: [sale()] });

    expect(result.sales[0]).toMatchObject({ status: 'SYNCED', invoiceId: 'inv-1', invoiceNumber: 'SI-000001' });
    expect(first.sales.createInTransaction).toHaveBeenCalledTimes(1);
    expect(first.sales.post).toHaveBeenCalledTimes(1);
    // The key is written with the invoice, not after it.
    expect(first.tx.salesInvoice.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ posDeviceId: DEVICE, clientKey: 'POS-01-000001' }) }),
    );

    // The machine lost the answer and sent the batch again.
    const replay = build({ seen: { status: 'SYNCED', invoiceId: 'inv-1', reason: null, message: null, payloadHash: hashOf(sale()) } });
    const again = await replay.service.syncSales(COMPANY, USER, { batchKey: 'b1', sales: [sale()] });
    expect(again.sales[0]).toMatchObject({ status: 'SYNCED', invoiceId: 'inv-1' });
    expect(replay.sales.createInTransaction).not.toHaveBeenCalled();
  });

  it('is refused when the same key arrives with different content', async () => {
    const { service } = build({ seen: { status: 'SYNCED', invoiceId: 'inv-1', reason: null, message: null, payloadHash: 'a-different-fingerprint' } });
    await expect(service.syncSales(COMPANY, USER, { batchKey: 'b1', sales: [sale()] })).rejects.toMatchObject({
      response: { code: 'POS_CLIENT_KEY_REUSED' },
    });
  });

  it('posts with a recorded difference when the shelf is short and the company allows it', async () => {
    const { service, stockDocuments, notifications, sales } = build();
    const result = await service.syncSales(COMPANY, USER, { batchKey: 'b1', sales: [sale()] });

    expect(result.sales[0].status).toBe('SYNCED');
    // 5 sold, 2 on the shelf: 3 units at the shelf's own average cost (100/2).
    expect(stockDocuments.create).toHaveBeenCalledWith(
      COMPANY,
      BRANCH,
      USER,
      expect.objectContaining({
        kind: 'ADJUSTMENT',
        toWarehouseId: WAREHOUSE,
        idempotencyKey: 'pos-oversell-POS-01-000001',
        lines: [{ itemId: 'item-1', quantity: '3.0000', unitCost: '50.0000' }],
      }),
      true,
      expect.objectContaining({ idempotencyKey: 'pos-oversell-POS-01-000001' }),
    );
    expect(stockDocuments.post).toHaveBeenCalledWith(COMPANY, USER, 'doc-1', true);
    expect(notifications.raiseSafely).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'POS_STOCK_DIFFERENCE', entityId: DEVICE }),
    );
    expect(sales.post).toHaveBeenCalled();
  });

  it('waits for a person when the company forbids selling over the shelf', async () => {
    const { service, sales, stockDocuments, prisma } = build({ device: deviceRow({ allowOverIssue: false }) });
    const result = await service.syncSales(COMPANY, USER, { batchKey: 'b1', sales: [sale()] });

    expect(result.sales[0]).toMatchObject({ status: 'HELD', reason: 'STOCK_SHORT', invoiceId: null });
    expect(sales.createInTransaction).not.toHaveBeenCalled();
    expect(stockDocuments.create).not.toHaveBeenCalled();
    // Held, not lost: the till's figures are kept so the sale can be answered again.
    expect(prisma.posSale.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'HELD', totalAmount: D(500) }) }),
    );
  });

  it('keeps the draft when the posting is refused, so the money is not lost', async () => {
    const { service } = build({ postError: codedError('PERIOD_CLOSED', 'الفترة مقفولة') });
    const result = await service.syncSales(COMPANY, USER, { batchKey: 'b1', sales: [sale({ lines: [{ itemId: 'item-1', quantity: '1', unitPrice: '10' }] })] });

    expect(result.sales[0]).toMatchObject({ status: 'HELD', reason: 'PERIOD_CLOSED', invoiceId: 'inv-1' });
    expect(result.sales[0].message).toContain('الفترة مقفولة');
  });

  it('never treats a service line as a shortfall', async () => {
    const { service, stockDocuments } = build({
      item: { id: 'item-1', code: 'SRV', nameAr: 'خدمة', isStockTracked: false, purchasePrice: null },
      stock: [],
    });
    const result = await service.syncSales(COMPANY, USER, { batchKey: 'b1', sales: [sale()] });
    expect(result.sales[0].status).toBe('SYNCED');
    expect(stockDocuments.create).not.toHaveBeenCalled();
  });

  it('refuses an account that is not a till', async () => {
    const { service } = build({ device: null });
    await expect(service.bootstrap(COMPANY, 'someone-else')).rejects.toMatchObject({
      response: { code: 'POS_DEVICE_UNKNOWN' },
    });
  });
});

describe('pairing a till', () => {
  it('spends the code and sets a fresh password', async () => {
    const prisma = {
      posDevice: {
        findMany: jest.fn(async () => [
          { id: DEVICE, companyId: COMPANY, userId: USER, revokedAt: null, pairingCodeHash: hashText('ABC12345') },
        ]),
        update: jest.fn(async () => ({})),
      },
      user: { findFirst: jest.fn(async () => ({ id: USER, username: 'pos-pos-01' })), update: jest.fn(async () => ({})) },
      refreshToken: { updateMany: jest.fn(async () => ({ count: 0 })) },
      $transaction: jest.fn(async (input: unknown) =>
        typeof input === 'function' ? (input as (t: unknown) => unknown)({}) : Promise.all(input as Array<Promise<unknown>>),
      ),
    };
    const audit = { record: jest.fn(async () => undefined) };
    const service = new PosService(prisma as never, {} as never, {} as never, {} as never, audit as never);

    const answer = await service.pair({ deviceCode: 'pos-01', pairingCode: 'abc12345' });
    expect(answer.username).toBe('pos-pos-01');
    expect(answer.password.length).toBeGreaterThan(20);
    expect(prisma.posDevice.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { pairingCodeHash: null, pairingExpiresAt: null } }),
    );
  });

  it('refuses a code that does not match', async () => {
    const prisma = {
      posDevice: {
        findMany: jest.fn(async () => [
          { id: DEVICE, companyId: COMPANY, userId: USER, revokedAt: null, pairingCodeHash: hashText('REALCODE') },
        ]),
      },
    };
    const service = new PosService(prisma as never, {} as never, {} as never, {} as never, { record: jest.fn() } as never);
    await expect(service.pair({ deviceCode: 'POS-01', pairingCode: 'WRONGCODE' })).rejects.toMatchObject({
      response: { code: 'POS_PAIRING_INVALID' },
    });
  });
});

describe('revoking a till', () => {
  it('stops its account and kills the sessions it holds', async () => {
    const prisma = {
      posDevice: {
        findFirst: jest.fn(async () => ({ id: DEVICE, userId: USER, code: 'POS-01', revokedAt: null })),
        update: jest.fn(async () => ({})),
      },
      user: { update: jest.fn(async () => ({})) },
      refreshToken: { updateMany: jest.fn(async () => ({ count: 2 })) },
      $transaction: jest.fn(async (input: unknown) =>
        typeof input === 'function' ? (input as (t: unknown) => unknown)({}) : Promise.all(input as Array<Promise<unknown>>),
      ),
    };
    const service = new PosService(prisma as never, {} as never, {} as never, {} as never, { record: jest.fn() } as never);

    await expect(service.revoke(COMPANY, 'admin-1', DEVICE)).resolves.toEqual({ id: DEVICE, revoked: true });
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ isActive: false }) }),
    );
    expect(prisma.refreshToken.updateMany).toHaveBeenCalled();
  });
});

// The service hashes the sale with its own canonical form; the tests need the
// same fingerprint to simulate a replay, so they compute it the same way.
function hashText(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function hashOf(value: unknown): string {
  return hashText(canonical(value));
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((entry) => canonical(entry)).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`);
  return `{${entries.join(',')}}`;
}
