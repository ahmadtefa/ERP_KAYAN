import { Prisma } from '@prisma/client';

import { SalesOrdersService } from './sales-orders.service';

const D = (value: number | string) => new Prisma.Decimal(value);

const ORDER_ID = 'order-1';

function orderRow(deliveryDate: Date | null) {
  return {
    id: ORDER_ID,
    companyId: 'company',
    branchId: 'branch',
    orderNumber: 'SO-1',
    status: 'APPROVED',
    currency: 'EGP',
    customerId: 'customer',
    deliveryDate,
    lines: [
      {
        id: 'line-1',
        lineNumber: 1,
        itemId: 'item-1',
        description: 'Item',
        quantity: D(10),
        invoicedQuantity: D(0),
        unitPrice: D(100),
        discountPercent: D(0),
        taxRate: D(14),
        unitName: null,
        unitFactor: null,
      },
    ],
  };
}

function harness(deliveryDate: Date | null) {
  const row = orderRow(deliveryDate);
  const tx = {
    // The order lock answers with an id, the base-currency read with a currency;
    // one object satisfies both readers.
    $queryRaw: jest.fn(async () => [{ id: ORDER_ID, currency: 'EGP' }]),
    salesOrder: { findFirst: jest.fn(async () => row), update: jest.fn(async () => ({})) },
    salesOrderLine: {
      findMany: jest.fn(async () => [{ ...row.lines[0], invoicedQuantity: D(10) }]),
      update: jest.fn(async () => ({})),
    },
    salesInvoice: { findFirst: jest.fn(async () => null), update: jest.fn(async () => ({})) },
    salesInvoiceLine: { update: jest.fn(async () => ({})) },
  };
  const createInTransaction = jest.fn(
    async (
      _companyId: string,
      _branchId: string,
      _userId: string,
      dto: Record<string, unknown>,
    ) => ({
      id: 'invoice-1',
      invoiceNumber: 'SI-1',
      totalAmount: D(1140),
      lines: [{ id: 'invoice-line-1' }],
    }),
  );
  const service = new SalesOrdersService(
    { $transaction: jest.fn(async (work: (client: unknown) => unknown) => work(tx)) } as never,
    {} as never,
    { get: async () => ({ taxRate: '14' }) } as never,
    { resolvePrice: async () => null } as never,
    { createInTransaction, findOne: jest.fn(async () => ({ id: 'invoice-1' })) } as never,
    { record: async () => {}, recordRequired: async () => {} } as never,
  );
  jest.spyOn(service, 'findOne').mockResolvedValue({ id: ORDER_ID } as never);
  return { service, createInTransaction };
}

const conversionRequest = {
  idempotencyKey: 'task202-delivery-date-0001',
  lines: [{ orderLineId: 'line-1', quantity: '10' }],
};

describe('sales order conversion carries the agreed delivery date', () => {
  it('passes the order delivery date to the invoice it raises', async () => {
    const { service, createInTransaction } = harness(new Date('2026-12-05T00:00:00.000Z'));

    await service.convertToInvoice('company', 'branch', 'user', ORDER_ID, conversionRequest);

    expect(createInTransaction).toHaveBeenCalledTimes(1);
    const sentDto = createInTransaction.mock.calls[0][3];
    expect(sentDto.deliveryDate).toBe('2026-12-05');
    expect(sentDto.customerId).toBe('customer');
    expect(sentDto.invoiceDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('sends no delivery date when the order has none, leaving the payment term on the invoice date', async () => {
    const { service, createInTransaction } = harness(null);

    await service.convertToInvoice('company', 'branch', 'user', ORDER_ID, conversionRequest);

    const sentDto = createInTransaction.mock.calls[0][3];
    expect('deliveryDate' in sentDto).toBe(false);
  });

  it('does not let the caller inject a delivery date the order never agreed', async () => {
    const { service, createInTransaction } = harness(new Date('2026-12-05T00:00:00.000Z'));

    await service.convertToInvoice('company', 'branch', 'user', ORDER_ID, {
      ...conversionRequest,
      deliveryDate: '2020-01-01',
    });

    const sentDto = createInTransaction.mock.calls[0][3];
    expect(sentDto.deliveryDate).toBe('2026-12-05');
  });
});

describe('the invoice an order raises is dated the company day', () => {
  it('uses the company day after local midnight, not the UTC day', async () => {
    // 00:30 in Cairo is still yesterday in UTC. An invoice raised then must
    // carry today, or the day's totals are wrong in the hours this business
    // works.
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-01T00:30:00+02:00'));
    try {
      const { service, createInTransaction } = harness(null);
      (service as any).prisma = {
        ...(service as any).prisma,
        $queryRaw: jest.fn(async () => [{ timezone: 'Africa/Cairo' }]),
      };

      await service.convertToInvoice('company', 'branch', 'user', ORDER_ID, conversionRequest);

      const sentDto = createInTransaction.mock.calls[0][3];
      expect(sentDto.invoiceDate).toBe('2026-12-01');
      expect(new Date().toISOString().slice(0, 10)).toBe('2026-11-30');
    } finally {
      jest.useRealTimers();
    }
  });
});
