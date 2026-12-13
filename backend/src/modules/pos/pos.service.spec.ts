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
    bankAccountId: 'bank-1',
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
  invoiceError?: unknown;
  /// Which receipt the cash module refuses: by the account it is posted to.
  failReceiptOn?: string;
  /// Customers that already exist in the company, by phone.
  customers?: Array<{ id: string; phone: string | null }>;
  /// The account a badge or a sign-in resolves to in the device's branch.
  cashier?: Record<string, unknown> | null;
  /// Customers the company has, as the till would read them.
  customerRows?: Array<Record<string, unknown>>;
  roster?: Array<Record<string, unknown>>;
  warehouseRows?: number;
  /// The company's warehouses, as the till lists them.
  warehouseList?: Array<Record<string, unknown>>;
  loginError?: unknown;
} = {}) {
  const customers = [...(options.customers ?? [])];
  const tx = {
    salesInvoice: {
      update: jest.fn(async () => ({ id: 'inv-1', invoiceNumber: 'SI-000001', totalAmount: D('500') })),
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
      update: jest.fn((...args: unknown[]) => {
        void args;
        return Promise.resolve({});
      }),
    },
    // The lookup compares digits only, in SQL; the mock does the same.
    $queryRaw: jest.fn(async (query: { values: unknown[] }) => {
      const like = String(query.values[1]).slice(1);
      const pool = [...customers, ...(options.customerRows ?? [])];
      return pool.filter((c) => String(c.phone ?? '').replace(/\D/g, '').includes(like));
    }),
    user: {
      findFirst: jest.fn(async () => {
        if (options.cashier === null) return null;
        return options.cashier ?? { id: 'cashier-1', username: 'mahmoud', fullNameAr: 'محمود', fullNameEn: 'Mahmoud' };
      }),
      findMany: jest.fn(async () => options.roster ?? []),
      update: jest.fn(async () => ({})),
    },
    userWarehouseAccess: { count: jest.fn(async () => options.warehouseRows ?? 1), create: jest.fn(async () => ({})) },
    warehouse: {
      // Every warehouse of the company, as the till lists them (1068 v5, 4.3).
      findMany: jest.fn(async () => options.warehouseList ?? [
        { id: WAREHOUSE, code: 'W1', nameAr: 'مخزن المحل', nameEn: 'Shop', isActive: true },
        { id: 'wh-2', code: 'W2', nameAr: 'مخزن الفرع', nameEn: 'Branch', isActive: true },
      ]),
      findFirst: jest.fn(async () => ({ id: WAREHOUSE, isActive: true })),
    },
    // The cash boxes and banks a till sells and banks into, named for the list.
    cashAccount: { findMany: jest.fn(async () => []) },
    permission: {
      findMany: jest.fn(async () => [{ id: 'p-read' }, { id: 'p-create' }, { id: 'p-post' }]),
      // Whether a till may see the office's shelves is a person-or-role grant
      // (pos.companywarehouses.read). This mock holds neither, which is the
      // ordinary till: it is told about its own store and nothing else.
      findFirst: jest.fn(async () => null),
    },
    userPermission: { create: jest.fn(async () => ({})), findFirst: jest.fn(async () => null) },
    userRole: { findMany: jest.fn(async () => []) },
    rolePermission: { findFirst: jest.fn(async () => null) },
    customer: {
      // The till reads the customers it may name on a sale, and finds one by
      // a phone typed with spaces or without them.
      findMany: jest.fn(async (args?: { where?: { OR?: Array<Record<string, { contains?: string; in?: string[] }>> } }) => {
        const rows = options.customerRows ?? [];
        const or = args?.where?.OR;
        if (!or) return rows;
        return rows.filter((row) =>
          or.some((entry) => {
            if (entry.id?.in) return entry.id.in.includes(String(row.id));
            if (entry.phone?.contains) return String(row.phone ?? '').replace(/\D/g, '').includes(entry.phone.contains);
            if (entry.code?.contains) return String(row.code ?? '').toLowerCase().includes(entry.code.contains.toLowerCase());
            if (entry.nameAr?.contains) return String(row.nameAr ?? '').includes(entry.nameAr.contains);
            if (entry.nameEn?.contains) return String(row.nameEn ?? '').toLowerCase().includes(entry.nameEn.contains.toLowerCase());
            return false;
          }),
        );
      }),
      create: jest.fn(async (args: { data: { phone: string } }) => {
        const row = { id: `cust-new-${customers.length + 1}`, phone: args.data.phone };
        customers.push(row);
        return { id: row.id };
      }),
    },
    cashVoucher: { findFirst: jest.fn(async () => null) },
    posSyncBatch: { create: jest.fn(async () => ({})), updateMany: jest.fn(async () => ({ count: 1 })) },
    item: {
      findMany: jest.fn(async () => [
        options.item ?? { id: 'item-1', code: 'IT-1', nameAr: 'صنف', isStockTracked: true, purchasePrice: null, salePrice: D(100) },
      ]),
    },
    warehouseStockBalance: {
      findMany: jest.fn(async () => options.stock ?? [{ itemId: 'item-1', quantity: D(2), value: D(100) }]),
    },
    salesInvoice: {
      findFirst: jest.fn(async () => ({
        id: 'inv-1',
        invoiceNumber: 'SI-000001',
        totalAmount: D(500),
        customerId: CUSTOMER,
        lines: [{ itemId: 'item-1', quantity: D(5), unitPrice: D(100) }],
      })),
      findMany: jest.fn(async () => []),
    },
    company: { findFirst: jest.fn(async () => ({ nameAr: 'شركة', nameEn: 'Co', currency: 'EGP' })) },
    companySetting: { findUnique: jest.fn(async () => ({ posMinClientVersion: null })) },
    $transaction: jest.fn(async (input: unknown) =>
      typeof input === 'function' ? (input as (t: typeof tx) => unknown)(tx) : Promise.all(input as Array<Promise<unknown>>),
    ),
  };

  Object.assign(tx, { userWarehouseAccess: prisma.userWarehouseAccess, permission: prisma.permission, userPermission: prisma.userPermission });

  const sales = {
    createInTransaction: jest.fn((...args: unknown[]) => {
      void args;
      if (options.invoiceError) return Promise.reject(options.invoiceError);
      return Promise.resolve({ id: 'inv-1', invoiceNumber: 'SI-000001' });
    }),
    post: jest.fn(async () => {
      if (options.postError) throw options.postError;
      return { id: 'inv-1' };
    }),
  };
  const stockDocuments = {
    create: jest.fn(async () => ({ id: 'doc-1' })),
    post: jest.fn(async () => ({ id: 'doc-1' })),
    reverse: jest.fn(async () => ({ id: 'doc-1-reversed' })),
  };
  /// The office's transfer engine: the till only asks, the engine decides the
  /// stages and the receipt.
  const stockTransfers = {
    create: jest.fn(async () => ({ id: 'xfer-1', documentNumber: 'ST-0001', status: 'REQUESTED' })),
    receive: jest.fn(async () => ({ id: 'xfer-1', documentNumber: 'ST-0001', status: 'RECEIVED' })),
  };
  const notifications = { raiseSafely: jest.fn(async () => undefined) };
  const audit = { record: jest.fn(async () => undefined) };
  let voucherCount = 0;
  const cashVouchers = {
    create: jest.fn(async (...args: unknown[]) => {
      const dto = args[3] as { cashAccountId: string };
      if (options.failReceiptOn && dto.cashAccountId === options.failReceiptOn) {
        throw codedError('CASH_ACCOUNT_INACTIVE', 'That cash account is inactive');
      }
      voucherCount += 1;
      return { id: `rv-${voucherCount}` };
    }),
    post: jest.fn(async () => ({})),
    cancelDraft: jest.fn(async () => undefined),
    reverse: jest.fn(async (...args: unknown[]) => {
      void args;
      return {};
    }),
  };

  const auth = {
    login: jest.fn(async (...args: unknown[]) => {
      if (options.loginError) throw options.loginError;
      void args;
      return { accessToken: 'a', refreshToken: 'r', user: { id: 'cashier-1' } };
    }),
    logout: jest.fn(async () => undefined),
  };
  const service = new PosService(
    prisma as never,
    sales as never,
    stockDocuments as never,
    stockTransfers as never,
    notifications as never,
    audit as never,
    cashVouchers as never,
    auth as never,
    {} as never,
  );
  return { service, prisma, sales, auth, stockDocuments, stockTransfers, notifications, audit, tx, cashVouchers };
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

  // 1068 v5, 2.4: a count made at the till is the office's count document on
  // the till's own warehouse, and it waits for a manager to post it.
  it('a stock count from the till is a draft count document on its own warehouse, waiting for approval', async () => {
    const t = build({ item: { id: 'item-1', code: 'IT-1', nameAr: 'صنف', nameEn: 'Item', unit: 'pc', isStockTracked: true, isActive: true, deletedAt: null, updatedAt: new Date('2026-12-01'), barcode: null, purchasePrice: null, taxRate: null, salePrice: D(100) } });
    const answer = (await t.service.counts(COMPANY, USER, {
      idempotencyKey: 'C-1',
      documentDate: '2026-12-06',
      lines: [{ itemId: 'item-1', countedQuantity: '11' }],
    })) as unknown as { documentId: string; status: string };
    expect(answer.status).toBe('WAITING_APPROVAL');
    expect(t.stockDocuments.create).toHaveBeenCalledWith(
      COMPANY,
      BRANCH,
      USER,
      expect.objectContaining({
        kind: 'COUNT',
        toWarehouseId: WAREHOUSE,
        idempotencyKey: 'pos-count-C-1',
        lines: [{ itemId: 'item-1', quantity: '11', countedQuantity: '11' }],
      }),
      true,
    );
    // the till never posts stock: a manager does, in the office
    expect(t.stockDocuments.post).not.toHaveBeenCalled();
    const raised = (t.notifications.raiseSafely.mock.calls as unknown as Array<[Record<string, any>]>)
      .map((call) => call[0])
      .find((row) => row.type === 'STOCKTAKE_PENDING_APPROVAL');
    expect(raised).toBeTruthy();
    expect(raised!.permission).toBe('inventory.stocktake.approve');
    expect(raised!.warehouseId).toBe(WAREHOUSE);
  });

  it('an empty count is refused before anything is written', async () => {
    const t = build();
    await expect(t.service.counts(COMPANY, USER, { lines: [] })).rejects.toMatchObject({ response: { code: 'POS_COUNT_EMPTY' } });
    expect(t.stockDocuments.create).not.toHaveBeenCalled();
  });

  // 1068 v5, 5.4: a sale rung offline at an older price is booked at the price
  // the customer paid, and the owner is told both prices and the difference.
  it('a sale booked at a price the office has since changed is posted and reported, never refused', async () => {
    const t = build({ item: { id: 'item-1', code: 'IT-1', nameAr: 'صنف', nameEn: 'Item', unit: 'pc', isStockTracked: true, isActive: true, deletedAt: null, updatedAt: new Date('2026-12-01'), barcode: null, purchasePrice: null, taxRate: null, salePrice: D(120) } });
    const answer = (await t.service.syncSales(COMPANY, USER, { sales: [sale()] } as never)) as unknown as { synced: number };
    expect(answer.synced).toBe(1);
    const raised = (t.notifications.raiseSafely.mock.calls as unknown as Array<[Record<string, any>]>)
      .map((call) => call[0])
      .find((row) => row.type === 'POS_PRICE_CHANGED');
    expect(raised).toBeTruthy();
    // the price paid, the office's price now, and the difference on the line
    expect(raised!.bodyAr).toContain('100.00');
    expect(raised!.bodyAr).toContain('120.00');
    // 5 units at 20.00 below the office price
    expect(raised!.bodyAr).toContain('-100.00');
    expect(raised!.dedupe).toContain('POS-01-000001');
  });

  it('a sale at the office price raises no price note', async () => {
    const t = build({ item: { id: 'item-1', code: 'IT-1', nameAr: 'صنف', nameEn: 'Item', unit: 'pc', isStockTracked: true, isActive: true, deletedAt: null, updatedAt: new Date('2026-12-01'), barcode: null, purchasePrice: null, taxRate: null, salePrice: D(100) } });
    await t.service.syncSales(COMPANY, USER, { sales: [sale()] } as never);
    const raised = (t.notifications.raiseSafely.mock.calls as unknown as Array<[Record<string, any>]>)
      .map((call) => call[0])
      .filter((row) => row.type === 'POS_PRICE_CHANGED');
    expect(raised).toHaveLength(0);
  });

  // The owner's rule for this phase: a till sells on its own shelf only. A sale
  // that names somebody else's shelf is therefore refused outright, not quietly
  // moved to the till's own store - a silent redirect would hide the machine
  // asking for the wrong shelf, and the shop would never learn it happened.
  it('a sale that names another warehouse is refused, on the first send and on a retry', async () => {
    const t = build({ item: { id: 'item-1', code: 'IT-1', nameAr: 'صنف', nameEn: 'Item', unit: 'pc', isStockTracked: true, isActive: true, deletedAt: null, updatedAt: new Date('2026-12-01'), barcode: null, purchasePrice: null, taxRate: null, salePrice: D(100) } });
    // The till's own request tries to name somebody else's shelf.
    const body = { sales: [{ ...(sale() as unknown as Record<string, unknown>), warehouseId: 'wh-somewhere-else' }] } as never;
    await expect(t.service.syncSales(COMPANY, USER, body)).rejects.toMatchObject({
      response: { code: 'POS_OTHER_WAREHOUSE' },
    });
    // Nothing was booked, on any shelf.
    expect(t.sales.createInTransaction).not.toHaveBeenCalled();
    expect(t.prisma.warehouseStockBalance.findMany).not.toHaveBeenCalled();
    // A retried offline sale sends the same body again: it is refused the same
    // way, so a retry can never land on somebody else's warehouse either.
    await expect(t.service.syncSales(COMPANY, USER, body)).rejects.toMatchObject({
      response: { code: 'POS_OTHER_WAREHOUSE' },
    });
    expect(t.sales.createInTransaction).not.toHaveBeenCalled();
    // The till's own shelf is still what a sale that names nothing books on.
    await t.service.syncSales(COMPANY, USER, { sales: [sale()] } as never);
    expect(t.sales.createInTransaction).toHaveBeenCalledTimes(1);
    expect(t.prisma.warehouseStockBalance.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ warehouseId: WAREHOUSE }) }),
    );
  });

  // Scenario 2 of the sync sheet: the same key with different content is
  // refused and recorded, and the invoice already booked is left alone.
  it('is refused and recorded when the same key arrives with different content', async () => {
    const { service, prisma, audit, sales } = build({
      seen: { status: 'SYNCED', invoiceId: 'inv-1', reason: null, message: null, payloadHash: 'a-different-fingerprint' },
    });
    const different = sale({ lines: [{ itemId: 'item-1', quantity: '3', unitPrice: '100.0000' }] });
    const result = await service.syncSales(COMPANY, USER, { batchKey: 'b1', sales: [different] });

    expect(result.sales[0]).toMatchObject({ status: 'REFUSED', reason: 'POS_CLIENT_KEY_REUSED', invoiceId: 'inv-1' });
    // One refused sale does not fail the rest of the batch.
    expect(result.sales[0].message).toContain('محتوى مختلف');
    // The trail: how many, which content, what differed, who and when.
    expect(prisma.posSale.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          refusedAttempts: { increment: 1 },
          lastRefusedHash: hashOf(different),
          lastRefusedBy: USER,
          lastRefusedAt: expect.any(Date),
        }),
      }),
    );
    const trail = prisma.posSale.update.mock.calls[0][0] as { data: { lastRefusedDiff: string } };
    // What differed, not just that something did.
    expect(trail.data.lastRefusedDiff).toContain('quantity 5.0000 vs 3.0000');
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ entity: 'pos_sales', userId: USER }));
    // Nothing is booked, posted or reversed by a refusal.
    expect(sales.createInTransaction).not.toHaveBeenCalled();
    expect(sales.post).not.toHaveBeenCalled();
    expect(prisma.posSale.create).not.toHaveBeenCalled();
  });

  // Scenario 6 of the sync sheet: a sale that has been synced cannot be undone
  // from the till. There is no cancel route at all, and sending the sale again
  // answers with the same invoice instead of raising a credit note.
  it('cannot be cancelled from the till once it is synced', async () => {
    const { service, prisma, sales, stockDocuments } = build({
      seen: { status: 'SYNCED', invoiceId: 'inv-1', reason: null, message: null, payloadHash: hashOf(sale()) },
    });
    const result = await service.syncSales(COMPANY, USER, { batchKey: 'b2', sales: [sale()] });

    expect(result.sales[0]).toMatchObject({ status: 'SYNCED', invoiceId: 'inv-1' });
    expect(sales.createInTransaction).not.toHaveBeenCalled();
    expect(sales.post).not.toHaveBeenCalled();
    expect(stockDocuments.create).not.toHaveBeenCalled();
    expect(prisma.posSale.create).not.toHaveBeenCalled();
    // The service offers no way to void a synced sale: the reversal belongs to
    // the KAYAN screen, where a credit note is a document a person signs.
    const methodNames = Object.getOwnPropertyNames(Object.getPrototypeOf(service));
    expect(methodNames.filter((name) => /cancel|void|reverse/i.test(name))).toEqual([]);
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

  // Scenario 5 of the sync sheet: the customer was told the till's price, so
  // the till's price is what is booked, and the difference is written down.
  it('books the till price and notes where it differs from the server', async () => {
    const { service, sales } = build({
      item: { id: 'item-1', code: 'IT-1', nameAr: 'صنف', isStockTracked: true, purchasePrice: null, salePrice: D(130) },
    });
    await service.syncSales(COMPANY, USER, { batchKey: 'b1', sales: [sale()] });

    const dto = sales.createInTransaction.mock.calls[0][3] as {
      lines: Array<{ unitPrice: string }>;
      notes: string;
    };
    expect(dto.lines[0].unitPrice).toBe('100.0000');
    expect(dto.notes).toContain('فرق سعر البيع');
    expect(dto.notes).toContain('100.00');
    expect(dto.notes).toContain('130.00');
  });

  it('tells the till the balance left on its shelf the moment the sale is booked', async () => {
    const { service } = build({ stock: [{ itemId: 'item-1', quantity: D(2), value: D(100) }] });
    const result = await service.syncSales(COMPANY, USER, { batchKey: 'b1', sales: [sale()] });
    expect(result.sales[0].status).toBe('SYNCED');
    // The machine shows the new balance without waiting for its next pull.
    expect(result.sales[0].stock).toEqual([{ itemId: 'item-1', quantity: '2.0000' }]);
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

/// A database for the pairing route, with the till's own store in whatever
/// state the test needs it: live, missing, or deleted by mistake.
function pairingPrisma(options: { shelf?: { id: string; deletedAt: Date | null } | null; taken?: string[] } = {}) {
  const created: Array<Record<string, unknown>> = [];
  const prisma = {
    posDevice: {
      findMany: jest.fn(async () => [
        {
          ...deviceRow({
            pairingCodeHash: hashText('ABC12345'),
            revokedAt: null,
            createdBy: USER,
          }),
        },
      ]),
      update: jest.fn(async () => ({})),
    },
    user: {
      findFirst: jest.fn(async () => ({ id: USER, username: 'pos-pos-01' })),
      update: jest.fn(async () => ({})),
    },
    refreshToken: { updateMany: jest.fn(async () => ({ count: 0 })) },
    warehouse: {
      findFirst: jest.fn(async () => (options.shelf === undefined ? { id: WAREHOUSE, deletedAt: null } : options.shelf)),
      findMany: jest.fn(async () => (options.taken ?? []).map((code) => ({ code }))),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        created.push(data);
        return { id: 'wh-new' };
      }),
    },
    userWarehouseAccess: { create: jest.fn(async () => ({})) },
    permission: { findMany: jest.fn(async () => []) },
    userPermission: { create: jest.fn(async () => ({})) },
    auditLog: { create: jest.fn(async () => ({})) },
    $transaction: jest.fn(async (input: unknown): Promise<unknown> =>
      typeof input === 'function'
        ? (input as (t: unknown) => unknown)(prisma)
        : Promise.all(input as Array<Promise<unknown>>),
    ),
  };
  return { prisma, created };
}

describe('pairing a till', () => {
  it('spends the code and sets a fresh password', async () => {
    const { prisma } = pairingPrisma();
    const audit = { record: jest.fn(async () => undefined) };
    const service = new PosService(prisma as never, {} as never, {} as never, {} as never, {} as never, audit as never, {} as never, {} as never, {} as never);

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
    const service = new PosService(prisma as never, {} as never, {} as never, {} as never, {} as never, { record: jest.fn() } as never, {} as never, {} as never, {} as never);
    await expect(service.pair({ deviceCode: 'POS-01', pairingCode: 'WRONGCODE' })).rejects.toMatchObject({
      response: { code: 'POS_PAIRING_INVALID' },
    });
  });

  it('gives the till a store named after the machine when it pairs without one', async () => {
    const { prisma, created } = pairingPrisma({ shelf: null });
    const audit = { record: jest.fn(async () => undefined) };
    const service = new PosService(prisma as never, {} as never, {} as never, {} as never, {} as never, audit as never, {} as never, {} as never, {} as never);

    await service.pair({ deviceCode: 'pos-01', pairingCode: 'abc12345' });

    expect(created).toHaveLength(1);
    expect(created[0].nameAr).toBe('مخزن المروه لايت — كاشير 1');
    expect(created[0].nameEn).toBe('Almarwa Lite store — Till 1');
    expect(created[0].code).toBe('POS-01');
    // The machine now sells from the store it was given, and the store is
    // granted to the machine's own account.
    expect(prisma.posDevice.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { warehouseId: 'wh-new' } }),
    );
    expect(prisma.userWarehouseAccess.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ warehouseId: 'wh-new', canIssue: true }) }),
    );
  });

  it('never creates a second store for a till that already has one', async () => {
    const { prisma, created } = pairingPrisma({ shelf: { id: WAREHOUSE, deletedAt: null } });
    const service = new PosService(prisma as never, {} as never, {} as never, {} as never, {} as never, { record: jest.fn() } as never, {} as never, {} as never, {} as never);

    await service.pair({ deviceCode: 'pos-01', pairingCode: 'abc12345' });

    expect(created).toHaveLength(0);
    expect(prisma.warehouse.create).not.toHaveBeenCalled();
  });

  it('makes the store again after it was deleted, with a free code', async () => {
    const { prisma, created } = pairingPrisma({
      shelf: { id: WAREHOUSE, deletedAt: new Date('2026-12-01T00:00:00.000Z') },
      taken: ['POS-01', 'POS-01-2'],
    });
    const audit = { record: jest.fn(async () => undefined) };
    const service = new PosService(prisma as never, {} as never, {} as never, {} as never, {} as never, audit as never, {} as never, {} as never, {} as never);

    await service.pair({ deviceCode: 'pos-01', pairingCode: 'abc12345' });

    expect(created).toHaveLength(1);
    expect(created[0].code).toBe('POS-01-3');
    // The replacement is on the trail: a store that vanished and came back is
    // something the owner must be able to see.
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ entity: 'warehouses', entityId: 'wh-new' }),
    );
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
    const service = new PosService(prisma as never, {} as never, {} as never, {} as never, {} as never, { record: jest.fn() } as never, {} as never, {} as never, {} as never);

    await expect(service.revoke(COMPANY, 'admin-1', DEVICE)).resolves.toEqual({ id: DEVICE, revoked: true });
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ isActive: false }) }),
    );
    expect(prisma.refreshToken.updateMany).toHaveBeenCalled();
  });
});


/// A database for moving a till from one shelf to another: the till, the shelf
/// it sells from now, and how many documents are still waiting to be booked.
function movePrisma(options: {
  device?: Record<string, unknown> | null;
  target?: Record<string, unknown> | null;
  taken?: string | null;
  held?: number;
  waiting?: number;
} = {}) {
  const prisma = {
    posDevice: {
      findFirst: jest.fn(async (args?: { where?: { id?: string; warehouseId?: string } }) => {
        // Two questions: the device by its id, then whether another machine
        // already sells from the shelf being asked for.
        if (typeof args?.where?.id === 'string') {
          return options.device === undefined
            ? {
                id: DEVICE,
                code: 'POS-01',
                nameAr: 'كاشير 1',
                nameEn: 'Till 1',
                branchId: BRANCH,
                warehouseId: WAREHOUSE,
                userId: USER,
                revokedAt: null,
              }
            : options.device;
        }
        return options.taken ? { code: options.taken } : null;
      }),
      update: jest.fn(async () => ({})),
    },
    warehouse: {
      findFirst: jest.fn(async (args?: { where?: { id?: string } }) =>
        args?.where?.id === WAREHOUSE
          ? { id: WAREHOUSE, code: 'POS-01', nameAr: 'مخزن المروه لايت — كاشير 1', nameEn: 'Lite', isActive: true, branchId: BRANCH, deletedAt: null }
          : options.target === undefined
            ? { id: 'wh-2', code: 'SHOP', nameAr: 'مخزن المحل', nameEn: 'Shop shelf', isActive: true, branchId: BRANCH, deletedAt: null }
            : options.target,
      ),
    },
    posSale: { count: jest.fn(async () => options.held ?? 0) },
    posReturn: { count: jest.fn(async () => options.waiting ?? 0) },
    userWarehouseAccess: {
      deleteMany: jest.fn(async () => ({ count: 1 })),
      create: jest.fn(async () => ({})),
    },
    permission: { findMany: jest.fn(async () => [{ id: 'perm-stock-read' }]) },
    userPermission: {
      deleteMany: jest.fn(async () => ({ count: 1 })),
      create: jest.fn(async () => ({})),
    },
    $transaction: jest.fn(async (input: unknown): Promise<unknown> =>
      typeof input === 'function' ? (input as (t: unknown) => unknown)(prisma) : Promise.all(input as Array<Promise<unknown>>),
    ),
  };
  return prisma;
}

function moveService(prisma: Record<string, unknown>) {
  const audit = { record: jest.fn(async () => undefined) };
  const service = new PosService(prisma as never, {} as never, {} as never, {} as never, {} as never, audit as never, {} as never, {} as never, {} as never);
  return { service, audit };
}

describe('moving a till to another shelf', () => {
  it('moves the till and writes the old shelf and the new one on the trail', async () => {
    const prisma = movePrisma();
    const { service, audit } = moveService(prisma);

    const answer = await service.changeWarehouse(COMPANY, 'admin-1', DEVICE, 'wh-2');

    expect(prisma.posDevice.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: DEVICE }, data: { warehouseId: 'wh-2' } }),
    );
    expect(answer).toMatchObject({ id: DEVICE, warehouseId: 'wh-2', warehouseCode: 'SHOP' });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'UPDATE',
        entity: 'pos_devices',
        entityId: DEVICE,
        before: { warehouseId: WAREHOUSE, warehouseCode: 'POS-01' },
        after: { warehouseId: 'wh-2', warehouseCode: 'SHOP' },
      }),
    );
  });

  it('moves the receiving grants to the new shelf and takes the old ones away', async () => {
    const prisma = movePrisma();
    const { service } = moveService(prisma);

    await service.changeWarehouse(COMPANY, 'admin-1', DEVICE, 'wh-2');

    // The old shelf's access row is gone: a till that kept both would be
    // restricted to neither.
    expect(prisma.userWarehouseAccess.deleteMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { companyId: COMPANY, userId: USER } }),
    );
    expect(prisma.userWarehouseAccess.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ warehouseId: 'wh-2', canReceive: true, canIssue: true }) }),
    );
    // Written again for the new shelf, exactly as registration writes them,
    // and the old row replaced rather than duplicated.
    expect(prisma.userPermission.deleteMany).toHaveBeenCalled();
    expect(prisma.userPermission.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ userId: USER, permissionId: 'perm-stock-read' }) }),
    );
  });

  it('refuses while a held sale is still waiting, and says how many', async () => {
    const prisma = movePrisma({ held: 2 });
    const { service, audit } = moveService(prisma);

    await expect(service.changeWarehouse(COMPANY, 'admin-1', DEVICE, 'wh-2')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'POS_WAREHOUSE_DOCUMENTS_WAITING' }),
    });
    expect(prisma.posDevice.update).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('names the held sales and the waiting returns in the refusal', async () => {
    const prisma = movePrisma({ held: 2, waiting: 1 });
    const { service } = moveService(prisma);

    await expect(service.changeWarehouse(COMPANY, 'admin-1', DEVICE, 'wh-2')).rejects.toMatchObject({
      response: expect.objectContaining({
        message: expect.stringContaining('2 فواتير غير مرحلة و1 مرتجع معلّق'),
      }),
    });
  });

  it('refuses while a return is still waiting', async () => {
    const prisma = movePrisma({ waiting: 1 });
    const { service } = moveService(prisma);

    await expect(service.changeWarehouse(COMPANY, 'admin-1', DEVICE, 'wh-2')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'POS_WAREHOUSE_DOCUMENTS_WAITING' }),
    });
    expect(prisma.posDevice.update).not.toHaveBeenCalled();
  });

  it('refuses a shelf another till already sells from', async () => {
    const prisma = movePrisma({ taken: 'POS-02' });
    const { service } = moveService(prisma);

    await expect(service.changeWarehouse(COMPANY, 'admin-1', DEVICE, 'wh-2')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'POS_WAREHOUSE_TAKEN' }),
    });
    expect(prisma.posDevice.update).not.toHaveBeenCalled();
  });

  it('refuses a shelf that is stopped, or in another branch', async () => {
    const stopped = movePrisma({ target: { id: 'wh-2', code: 'SHOP', nameAr: 'مخزن', nameEn: 'Shop', isActive: false, branchId: BRANCH, deletedAt: null } });
    await expect(moveService(stopped).service.changeWarehouse(COMPANY, 'admin-1', DEVICE, 'wh-2')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'POS_WAREHOUSE_INACTIVE' }),
    });

    const otherBranch = movePrisma({ target: { id: 'wh-2', code: 'SHOP', nameAr: 'مخزن', nameEn: 'Shop', isActive: true, branchId: 'branch-2', deletedAt: null } });
    await expect(moveService(otherBranch).service.changeWarehouse(COMPANY, 'admin-1', DEVICE, 'wh-2')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'POS_WAREHOUSE_OTHER_BRANCH' }),
    });
  });
});

describe('a sale whose invoice never appears', () => {
  // The stock adjustment exists so the shelf can cover the sale. Stock added
  // for an invoice that does not exist is a phantom the next stocktake chases.
  it('reverses the adjustment instead of leaving phantom stock', async () => {
    const { service, stockDocuments, prisma } = build({ invoiceError: codedError('PERIOD_CLOSED', 'الفترة مقفولة') });
    const result = await service.syncSales(COMPANY, USER, { batchKey: 'b1', sales: [sale()] });

    expect(stockDocuments.create).toHaveBeenCalledTimes(1);
    expect(stockDocuments.reverse).toHaveBeenCalledWith(COMPANY, USER, 'doc-1', true, BRANCH);
    expect(result.sales[0].status).toBe('REFUSED');
    expect(prisma.posSale.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'REFUSED' }) }),
    );
  });

  it('holds the sale for a person when the reversal itself fails', async () => {
    const { service, stockDocuments } = build({ invoiceError: codedError('PERIOD_CLOSED', 'الفترة مقفولة') });
    stockDocuments.reverse.mockRejectedValueOnce(new Error('posting refused'));
    const result = await service.syncSales(COMPANY, USER, { batchKey: 'b1', sales: [sale()] });

    expect(result.sales[0]).toMatchObject({ status: 'HELD', reason: 'STOCK_REVERSE_FAILED' });
  });
});

describe('one wrong sale in a batch', () => {
  it('does not stop the sales beside it', async () => {
    const { service, sales, prisma } = build();
    sales.createInTransaction.mockRejectedValue(codedError('POS_CLIENT_KEY_REUSED', 'مسجلة بالفعل'));
    const result = await service.syncSales(COMPANY, USER, {
      batchKey: 'b1',
      sales: [sale({ clientKey: 'POS-01-000001' }), sale({ clientKey: 'POS-01-000002' })],
    });

    expect(result.sales).toHaveLength(2);
    expect(result.sales.map((row) => row.status)).toEqual(['REFUSED', 'REFUSED']);
    expect(prisma.posSale.create).toHaveBeenCalledTimes(2);
  });

  it('stores the invoice total, not the sum of the lines', async () => {
    const { service, prisma, tx } = build();
    tx.salesInvoice.update.mockResolvedValueOnce({ id: 'inv-1', invoiceNumber: 'SI-000001', totalAmount: D('471.50') });
    await service.syncSales(COMPANY, USER, { batchKey: 'b1', sales: [sale()] });

    expect(prisma.posSale.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ totalAmount: D('471.50') }) }),
    );
  });
});

describe('guessing a pairing code', () => {
  it('is stopped after ten wrong codes for one machine', async () => {
    const prisma = { posDevice: { findMany: jest.fn(async () => []) } };
    const service = new PosService(prisma as never, {} as never, {} as never, {} as never, {} as never, { record: jest.fn() } as never, {} as never, {} as never, {} as never);
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await expect(service.pair({ deviceCode: 'POS-09', pairingCode: 'WRONGCODE1' }, '10.0.0.5')).rejects.toMatchObject({
        response: { code: 'POS_PAIRING_INVALID' },
      });
    }
    await expect(service.pair({ deviceCode: 'POS-09', pairingCode: 'WRONGCODE1' }, '10.0.0.5')).rejects.toMatchObject({
      response: { code: 'POS_PAIRING_THROTTLED' },
    });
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


/// The money side of a sale: each synced sale settles its own invoice with a
/// receipt per payment part. The invoice total is 500 in these tests.
describe('settling a sale with the cash box and the bank', () => {
  const paid = (overrides: Record<string, unknown> = {}) => sale({ cashAmount: '300', cardAmount: '200', ...overrides });

  it('posts the card part to the bank account and the rest to the cash account', async () => {
    const t = build();
    const result = await t.service.syncSales(COMPANY, USER, { batchKey: 'b1', sales: [paid()] });

    expect(result.sales[0]).toMatchObject({ status: 'SYNCED', invoiceId: 'inv-1' });
    expect(t.cashVouchers.create).toHaveBeenCalledTimes(2);
    const [cashCall, cardCall] = t.cashVouchers.create.mock.calls.map((call) => call[3]);
    expect(cashCall).toMatchObject({
      kind: 'RECEIPT',
      cashAccountId: 'cash-1',
      amount: '300.0000',
      customerId: CUSTOMER,
      allocations: [{ salesInvoiceId: 'inv-1', amount: '300.0000' }],
    });
    expect(cardCall).toMatchObject({
      kind: 'RECEIPT',
      cashAccountId: 'bank-1',
      amount: '200.0000',
      allocations: [{ salesInvoiceId: 'inv-1', amount: '200.0000' }],
    });
    expect(t.cashVouchers.post).toHaveBeenCalledTimes(2);
    expect(t.prisma.posSale.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ settledAt: expect.any(Date) }) }),
    );
  });

  it('a part left on the customer\'s account is not receipted: only cash and card are', async () => {
    const t = build();
    await t.service.syncSales(COMPANY, USER, { batchKey: 'b1', sales: [paid({ cashAmount: '100', cardAmount: '200', creditAmount: '200' })] });
    expect(t.cashVouchers.create).toHaveBeenCalledTimes(2);
    const amounts = t.cashVouchers.create.mock.calls.map((call) => (call[3] as { amount: string }).amount).sort();
    // total 500: card 200, credit 200 stays open, so the cash receipt is the 100 that is left
    expect(amounts).toEqual(['100.0000', '200.0000']);
  });

  it('settles a card-only sale entirely on the bank account', async () => {
    const t = build();
    await t.service.syncSales(COMPANY, USER, { batchKey: 'b1', sales: [paid({ cashAmount: '0', cardAmount: '500' })] });
    expect(t.cashVouchers.create).toHaveBeenCalledTimes(1);
    expect(t.cashVouchers.create.mock.calls[0][3]).toMatchObject({ cashAccountId: 'bank-1', amount: '500.0000' });
  });

  it('uses the invoice total for the cash part when the till total differed', async () => {
    const t = build();
    await t.service.syncSales(COMPANY, USER, { batchKey: 'b1', sales: [paid({ cashAmount: '290', cardAmount: '200' })] });
    expect(t.cashVouchers.create.mock.calls[0][3]).toMatchObject({ cashAccountId: 'cash-1', amount: '300.0000' });
  });

  it('keeps no receipt half-posted: when the card receipt fails the cash receipt is reversed and the sale stays unsent', async () => {
    const t = build({ failReceiptOn: 'bank-1' });
    const result = await t.service.syncSales(COMPANY, USER, { batchKey: 'b1', sales: [paid()] });

    // The invoice stays booked; the till is told to keep the sale and resend.
    expect(result.sales[0]).toMatchObject({ status: 'SETTLING', invoiceId: 'inv-1', reason: 'CASH_ACCOUNT_INACTIVE' });
    expect(t.cashVouchers.reverse).toHaveBeenCalledTimes(1);
    expect(t.cashVouchers.reverse.mock.calls[0][2]).toBe('rv-1');
    expect(t.prisma.posSale.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ settledAt: expect.any(Date) }) }),
    );
  });

  it('finishes the receipts on the resend without booking a second invoice', async () => {
    const t = build({
      seen: { status: 'SYNCED', invoiceId: 'inv-1', reason: null, message: null, payloadHash: hashOf(paid()), cashVoucherId: null, cardVoucherId: null, settledAt: null },
    });
    const result = await t.service.syncSales(COMPANY, USER, { batchKey: 'b2', sales: [paid()] });
    expect(result.sales[0]).toMatchObject({ status: 'SYNCED' });
    expect(t.sales.createInTransaction).not.toHaveBeenCalled();
    expect(t.cashVouchers.create).toHaveBeenCalledTimes(2);
  });

  it('does not post a receipt twice once the sale is settled', async () => {
    const t = build({
      seen: { status: 'SYNCED', invoiceId: 'inv-1', reason: null, message: null, payloadHash: hashOf(paid()), cashVoucherId: 'rv-1', cardVoucherId: 'rv-2', settledAt: new Date() },
    });
    const result = await t.service.syncSales(COMPANY, USER, { batchKey: 'b3', sales: [paid()] });
    expect(result.sales[0]).toMatchObject({ status: 'SYNCED' });
    expect(t.cashVouchers.create).not.toHaveBeenCalled();
  });

  it('waits, without losing the sale, when a card part has no bank account to land on', async () => {
    const t = build({ device: deviceRow({ bankAccountId: null }) });
    const result = await t.service.syncSales(COMPANY, USER, { batchKey: 'b1', sales: [paid()] });
    expect(result.sales[0]).toMatchObject({ status: 'SETTLING', reason: 'POS_BANK_ACCOUNT_MISSING' });
    expect(t.cashVouchers.create).not.toHaveBeenCalled();
  });

  it('refuses to settle a card amount larger than the invoice', async () => {
    const t = build();
    const result = await t.service.syncSales(COMPANY, USER, { batchKey: 'b1', sales: [paid({ cardAmount: '600' })] });
    expect(result.sales[0]).toMatchObject({ status: 'SETTLING', reason: 'POS_CARD_EXCEEDS_TOTAL' });
    expect(t.cashVouchers.create).not.toHaveBeenCalled();
  });

  it('settles a card that is a rounding piaster over the invoice instead of holding a paid sale', async () => {
    // The till's total is the printed one; the invoice took the VAT out line
    // by line, so it can come out a fraction under it.
    const t = build();
    const result = await t.service.syncSales(COMPANY, USER, { batchKey: 'round', sales: [paid({ cardAmount: '500.01' })] });
    expect(result.sales[0]).toMatchObject({ status: 'SYNCED' });
    // More than a piaster is still a refusal: that is not rounding.
    const over = build();
    const refused = await over.service.syncSales(COMPANY, USER, { batchKey: 'over', sales: [paid({ cardAmount: '500.02' })] });
    expect(refused.sales[0]).toMatchObject({ status: 'SETTLING', reason: 'POS_CARD_EXCEEDS_TOTAL' });
  });

  it('leaves a sale with no payment figures exactly as before', async () => {
    const t = build();
    const result = await t.service.syncSales(COMPANY, USER, { batchKey: 'b1', sales: [sale()] });
    expect(result.sales[0]).toMatchObject({ status: 'SYNCED' });
    expect(t.cashVouchers.create).not.toHaveBeenCalled();
  });
});

describe('the optional customer phone on a till sale', () => {
  const invoiceCustomer = (t: ReturnType<typeof build>) =>
    (t.sales.createInTransaction.mock.calls[0][3] as { customerId: string }).customerId;

  it('no phone: the walk-in customer, nothing created', async () => {
    const t = build();
    const r = await t.service.syncSales(COMPANY, USER, { batchKey: 'b1', sales: [sale()] });
    expect(r.sales[0].status).toBe('SYNCED');
    expect(invoiceCustomer(t)).toBe(CUSTOMER);
    expect(t.prisma.customer.create).not.toHaveBeenCalled();
    expect(t.prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('a blank or junk phone never blocks the sale and posts to the walk-in customer', async () => {
    for (const customerPhone of ['', '   ', 'abc', '12']) {
      const t = build();
      const r = await t.service.syncSales(COMPANY, USER, { batchKey: 'b1', sales: [sale({ customerPhone })] });
      expect(r.sales[0].status).toBe('SYNCED');
      expect(invoiceCustomer(t)).toBe(CUSTOMER);
      expect(t.prisma.customer.create).not.toHaveBeenCalled();
    }
  });

  it('a number that exists is that customer, however it is typed', async () => {
    for (const customerPhone of ['01001234567', '+20 100 123 4567', '0020-100-123-4567', '٠١٠٠١٢٣٤٥٦٧']) {
      const t = build({ customers: [{ id: 'cust-ali', phone: '010 0123 4567' }] });
      await t.service.syncSales(COMPANY, USER, { batchKey: 'b1', sales: [sale({ customerPhone })] });
      expect(invoiceCustomer(t)).toBe('cust-ali');
      expect(t.prisma.customer.create).not.toHaveBeenCalled();
    }
  });

  it('a new number creates a customer, and the next sale finds him', async () => {
    const t = build();
    await t.service.syncSales(COMPANY, USER, { batchKey: 'b1', sales: [sale({ customerPhone: '01112223334' })] });
    expect(t.prisma.customer.create).toHaveBeenCalledTimes(1);
    expect(t.prisma.customer.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ companyId: COMPANY, phone: '01112223334', code: 'PH-01112223334' }) }),
    );
    const first = invoiceCustomer(t);
    expect(first).not.toBe(CUSTOMER);

    await t.service.syncSales(COMPANY, USER, { batchKey: 'b2', sales: [sale({ clientKey: 'POS-01-000002', customerPhone: '+201112223334' })] });
    expect(t.prisma.customer.create).toHaveBeenCalledTimes(1);
    expect((t.sales.createInTransaction.mock.calls[1][3] as { customerId: string }).customerId).toBe(first);
  });

  it('an offline sale queued with a number lands on that customer when it syncs later, receipts included', async () => {
    const t = build({ customers: [{ id: 'cust-ali', phone: '01001234567' }] });
    // The sale was made hours ago with no connection; the batch arrives now.
    const queued = sale({ soldAt: '2026-12-05T08:00:00.000Z', customerPhone: '01001234567', cashAmount: '300', cardAmount: '200' });
    const r = await t.service.syncSales(COMPANY, USER, { batchKey: 'late', sales: [queued] });
    expect(r.sales[0].status).toBe('SYNCED');
    expect(invoiceCustomer(t)).toBe('cust-ali');
    expect(t.cashVouchers.create).toHaveBeenCalledTimes(2);
  });

  it('a lookup that fails still posts the sale, to the walk-in customer', async () => {
    const t = build();
    t.prisma.$queryRaw.mockRejectedValue(new Error('database busy'));
    const r = await t.service.syncSales(COMPANY, USER, { batchKey: 'b1', sales: [sale({ customerPhone: '01001234567' })] });
    expect(r.sales[0].status).toBe('SYNCED');
    expect(invoiceCustomer(t)).toBe(CUSTOMER);
  });
});

describe('a cashier at the till', () => {
  it('a known badge signs the cashier in', async () => {
    const t = build();
    const cashier = await t.service.cashierBadge(COMPANY, USER, { code: 'EMP-0042' });
    expect(cashier).toEqual({ userId: 'cashier-1', username: 'mahmoud', nameAr: 'محمود', nameEn: 'Mahmoud' });
    // The lookup is by fingerprint, in this company, active accounts only.
    const where = (t.prisma.user.findFirst.mock.calls[0] as unknown as [{ where: Record<string, unknown> }])[0].where;
    expect(where).toMatchObject({ companyId: COMPANY, isActive: true, deletedAt: null });
    expect(JSON.stringify(where)).not.toContain('EMP-0042');
  });

  it('an unknown badge says so and signs nobody in', async () => {
    const t = build({ cashier: null });
    await expect(t.service.cashierBadge(COMPANY, USER, { code: 'NOPE-0000' })).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'POS_BADGE_UNKNOWN' }),
    });
  });

  it('a scanner firing at random is stopped after a few wrong codes', async () => {
    const t = build({ cashier: null });
    for (let i = 0; i < 8; i += 1) await t.service.cashierBadge(COMPANY, USER, { code: `NOPE-${i}000` }).catch(() => undefined);
    await expect(t.service.cashierBadge(COMPANY, USER, { code: 'NOPE-9000' })).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'POS_SIGNIN_THROTTLED' }),
    });
  });

  it('a password sign-in goes through the program\'s own sign-in and closes the session it opened', async () => {
    const t = build();
    const cashier = await t.service.cashierSignIn(COMPANY, USER, { username: 'mahmoud', password: 'secret-pass-1' }, '10.0.0.5');
    expect(cashier.userId).toBe('cashier-1');
    expect(t.auth.login).toHaveBeenCalledTimes(1);
    expect(t.auth.logout).toHaveBeenCalledWith('cashier-1', 'r');
  });

  it('a wrong password is refused by that same sign-in and nothing is returned', async () => {
    const t = build({ loginError: Object.assign(new Error('Invalid username or password'), { status: 401 }) });
    await expect(t.service.cashierSignIn(COMPANY, USER, { username: 'mahmoud', password: 'bad' })).rejects.toThrow('Invalid username or password');
    expect(t.auth.logout).not.toHaveBeenCalled();
  });

  it('a valid account from another branch cannot sit at this till', async () => {
    const t = build({ cashier: null });
    await expect(t.service.cashierSignIn(COMPANY, USER, { username: 'other', password: 'secret-pass-1' })).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'POS_CASHIER_NOT_ALLOWED' }),
    });
  });

  it('the catalogue carries the badge fingerprints so a scan works with no network, and no password hashes', async () => {
    const t = build({ item: { id: 'item-1', code: 'IT-1', nameAr: 'صنف', nameEn: 'Item', unit: 'pc', isStockTracked: true, isActive: true, deletedAt: null, updatedAt: new Date('2026-12-01'), barcode: null, purchasePrice: null, taxRate: null, salePrice: D(100) }, roster: [{ id: 'cashier-1', username: 'mahmoud', fullNameAr: 'محمود', fullNameEn: 'Mahmoud', badgeCodeHash: 'abc123' }] });
    const answer = (await t.service.bootstrap(COMPANY, USER)) as unknown as { cashiers: Array<Record<string, unknown>> };
    expect(answer.cashiers).toEqual([{ userId: 'cashier-1', username: 'mahmoud', nameAr: 'محمود', nameEn: 'Mahmoud', badgeHash: 'abc123' }]);
    expect(JSON.stringify(answer.cashiers)).not.toMatch(/passwordHash/);
  });

  it('the bootstrap carries the company customers for the till to copy, read only', async () => {
    const t = build({
      item: { id: 'item-1', code: 'IT-1', nameAr: 'صنف', nameEn: 'Item', unit: 'pc', isStockTracked: true, isActive: true, deletedAt: null, updatedAt: new Date('2026-12-01'), barcode: null, purchasePrice: null, taxRate: null, salePrice: D(100) },
      customerRows: [{ id: 'cust-1', code: 'C-1', nameAr: 'أحمد', nameEn: 'Ahmed', phone: '0100 123 4567', isActive: true, creditLimit: D(5000), paymentTermDays: 30, updatedAt: new Date('2026-12-01') }],
    });
    const boot = (await t.service.bootstrap(COMPANY, USER)) as unknown as { customers: Array<Record<string, unknown>> };
    expect(boot.customers).toEqual([
      expect.objectContaining({ id: 'cust-1', code: 'C-1', phone: '0100 123 4567', creditLimit: '5000.0000' }),
    ]);
  });

  it('reissuing a pairing code keeps the same till and writes a new code that expires', async () => {
    const t = build();
    const answer = await t.service.reissuePairingCode(COMPANY, 'admin-1', BRANCH, DEVICE);
    expect(answer.deviceId).toBe(DEVICE);
    expect(answer.code).toBe('POS-01');
    expect(answer.pairingCode).toMatch(/^[0-9A-F]{12}$/);
    const update = (t.prisma.posDevice.update.mock.calls as unknown as Array<[{ where: { id: string }; data: Record<string, unknown> }]>)[0][0];
    expect(update.where.id).toBe(DEVICE);
    expect(update.data.pairingCodeHash).toEqual(expect.any(String));
    expect(update.data.pairingExpiresAt).toBeInstanceOf(Date);
    // Same record: a reissue never registers a second till.
    expect(t.prisma.posDevice.create).not.toHaveBeenCalled();
    expect(t.audit.record).toHaveBeenCalledWith(expect.objectContaining({
      action: 'UPDATE',
      entity: 'pos_devices',
      entityId: DEVICE,
    }));
  });

  it('a revoked till is not given a new pairing code', async () => {
    const t = build({ device: deviceRow({ revokedAt: new Date('2026-12-01') }) });
    await expect(t.service.reissuePairingCode(COMPANY, 'admin-1', BRANCH, DEVICE)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'POS_DEVICE_REVOKED' }),
    });
    expect(t.prisma.posDevice.update).not.toHaveBeenCalled();
  });

  it('a till outside the administrator branch is not found, so no code leaks', async () => {
    const t = build({ device: null });
    await expect(t.service.reissuePairingCode(COMPANY, 'admin-1', BRANCH, DEVICE)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'POS_DEVICE_NOT_FOUND' }),
    });
    expect(t.prisma.posDevice.update).not.toHaveBeenCalled();
  });

  it('a till that says its prices include VAT has the tax taken out, not added on top', async () => {
    const t = build();
    await t.service.syncSales(COMPANY, USER, {
      batchKey: 'tax-in',
      sales: [sale({ pricesIncludeTax: true, lines: [{ itemId: 'item-1', quantity: '1', unitPrice: '145.0000', taxRate: '14' }] })],
    } as never);
    const options = (t.sales.createInTransaction as jest.Mock).mock.calls[0][6] as Record<string, unknown>;
    expect(options).toMatchObject({ pricesIncludeTax: true });

    // A shop that is not registered sends nothing, and its invoice is built as before.
    const plain = build();
    await plain.service.syncSales(COMPANY, USER, { batchKey: 'tax-none', sales: [sale()] } as never);
    const plainOptions = (plain.sales.createInTransaction as jest.Mock).mock.calls[0][6] as Record<string, unknown>;
    expect(plainOptions.pricesIncludeTax).toBeUndefined();
  });

  it('every sale keeps its cashier and shift, also when it arrives late', async () => {
    const t = build();
    await t.service.syncSales(COMPANY, USER, {
      batchKey: 'late',
      sales: [sale({ soldAt: '2026-12-04T22:00:00.000Z', cashierUserId: 'cashier-1', shiftId: 'POS-01-S-20261204-2200' })],
    });
    expect(t.prisma.posSale.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ cashierUserId: 'cashier-1', shiftId: 'POS-01-S-20261204-2200' }) }),
    );
  });

  it('a sale with no cashier or shift is still booked', async () => {
    const t = build();
    const r = await t.service.syncSales(COMPANY, USER, { batchKey: 'b', sales: [sale()] });
    expect(r.sales[0].status).toBe('SYNCED');
  });
});

describe('what a till may do to stock', () => {
  it('a till with no warehouse row is limited to its own warehouse, once, with removable permissions', async () => {
    const t = build({ item: { id: 'item-1', code: 'IT-1', nameAr: 'صنف', nameEn: 'Item', unit: 'pc', isStockTracked: true, isActive: true, deletedAt: null, updatedAt: new Date('2026-12-01'), barcode: null, purchasePrice: null, taxRate: null, salePrice: D(100) }, warehouseRows: 0 });
    await t.service.bootstrap(COMPANY, USER);
    expect(t.prisma.userWarehouseAccess.create).toHaveBeenCalledTimes(1);
    expect(t.prisma.userWarehouseAccess.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ userId: USER, warehouseId: WAREHOUSE, canView: true, canReceive: true, canTransfer: false, canApprove: false, canSeeCost: false }),
    });
    expect(t.prisma.permission.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { code: { in: ['inventory.stock.read', 'inventory.stock.voucher.create', 'inventory.stock.voucher.post'] } } }),
    );
    // ordinary user permissions, so the permissions screen can take them away
    expect(t.prisma.userPermission.create).toHaveBeenCalledTimes(3);
  });

  it('a till the administrator already set up is left exactly as he set it', async () => {
    const t = build({ item: { id: 'item-1', code: 'IT-1', nameAr: 'صنف', nameEn: 'Item', unit: 'pc', isStockTracked: true, isActive: true, deletedAt: null, updatedAt: new Date('2026-12-01'), barcode: null, purchasePrice: null, taxRate: null, salePrice: D(100) }, warehouseRows: 1 });
    await t.service.bootstrap(COMPANY, USER);
    expect(t.prisma.userWarehouseAccess.create).not.toHaveBeenCalled();
    expect(t.prisma.userPermission.create).not.toHaveBeenCalled();
  });
  it('a company with no till yet is an empty page, not a missing record', async () => {
    const t = build();
    const page = await t.service.list(COMPANY, null);
    expect(page).toEqual({ items: [], total: 0 });
  });
});
