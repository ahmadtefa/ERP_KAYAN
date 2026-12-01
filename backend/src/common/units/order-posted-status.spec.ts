import { Prisma, OrderStatus } from '@prisma/client';

import { releaseOrderAllocations, syncPurchaseOrderStatusFromPosted } from './order-invoice-reconciliation';

/// A purchase order tracks supply, not paperwork: its status comes from POSTED
/// invoices only. These tests pin that rule against the two helpers that
/// maintain it, with a mocked transaction client.

const COMPANY = 'company-1';
const ORDER = 'order-1';
const D = (v: string | number) => new Prisma.Decimal(v);

function txWith(status: string, lines: Array<{ id: string; quantity: Prisma.Decimal }>, posted: Array<{ orderLineId: string | null; quantity: Prisma.Decimal }>) {
  return {
    $queryRaw: jest.fn(async () => [{ id: ORDER, status }]),
    purchaseOrderLine: { findMany: jest.fn(async () => lines) },
    purchaseInvoiceLine: { findMany: jest.fn(async () => posted) },
    purchaseOrder: { update: jest.fn(async () => ({})), findFirst: jest.fn(async () => ({ id: ORDER, status })) },
  } as never;
}

describe('syncPurchaseOrderStatusFromPosted', () => {
  it('keeps the order APPROVED when only drafts exist: nothing was received', async () => {
    const tx = txWith('APPROVED', [{ id: 'l1', quantity: D(50) }], [
      // No posted lines: the draft that reserved 50 does not count.
    ]);
    await syncPurchaseOrderStatusFromPosted(tx, COMPANY, ORDER);
    expect((tx as never as { purchaseOrder: { update: jest.Mock } }).purchaseOrder.update).not.toHaveBeenCalled();
    // The query must only count POSTED, non-deleted invoices of this order.
    const where = (tx as never as { purchaseInvoiceLine: { findMany: jest.Mock } }).purchaseInvoiceLine.findMany.mock.calls[0][0].where;
    expect(where.invoice).toMatchObject({ companyId: COMPANY, purchaseOrderId: ORDER, status: 'POSTED', deletedAt: null });
  });

  it('repairs an order that an older draft advanced to FULFILLED with nothing posted', async () => {
    const tx = txWith('FULFILLED', [{ id: 'l1', quantity: D(50) }], []);
    await syncPurchaseOrderStatusFromPosted(tx, COMPANY, ORDER);
    const update = (tx as never as { purchaseOrder: { update: jest.Mock } }).purchaseOrder.update;
    expect(update).toHaveBeenCalledWith({ where: { id: ORDER }, data: { status: OrderStatus.APPROVED } });
  });

  it('advances to PARTIALLY_FULFILLED when some quantity was posted', async () => {
    const tx = txWith('APPROVED', [{ id: 'l1', quantity: D(50) }], [{ orderLineId: 'l1', quantity: D(20) }]);
    await syncPurchaseOrderStatusFromPosted(tx, COMPANY, ORDER);
    const update = (tx as never as { purchaseOrder: { update: jest.Mock } }).purchaseOrder.update;
    expect(update).toHaveBeenCalledWith({ where: { id: ORDER }, data: { status: OrderStatus.PARTIALLY_FULFILLED } });
  });

  it('advances to FULFILLED only when posted invoices cover every line', async () => {
    const tx = txWith('PARTIALLY_FULFILLED', [
      { id: 'l1', quantity: D(50) },
      { id: 'l2', quantity: D(10) },
    ], [
      { orderLineId: 'l1', quantity: D(30) },
      { orderLineId: 'l1', quantity: D(20) },
      { orderLineId: 'l2', quantity: D(10) },
    ]);
    await syncPurchaseOrderStatusFromPosted(tx, COMPANY, ORDER);
    const update = (tx as never as { purchaseOrder: { update: jest.Mock } }).purchaseOrder.update;
    expect(update).toHaveBeenCalledWith({ where: { id: ORDER }, data: { status: OrderStatus.FULFILLED } });
  });

  it('leaves cancelled and draft orders untouched', async () => {
    for (const status of ['CANCELLED', 'DRAFT']) {
      const tx = txWith(status, [{ id: 'l1', quantity: D(50) }], [{ orderLineId: 'l1', quantity: D(50) }]);
      await syncPurchaseOrderStatusFromPosted(tx, COMPANY, ORDER);
      expect((tx as never as { purchaseOrder: { update: jest.Mock } }).purchaseOrder.update).not.toHaveBeenCalled();
      expect((tx as never as { purchaseInvoiceLine: { findMany: jest.Mock } }).purchaseInvoiceLine.findMany).not.toHaveBeenCalled();
    }
  });
});

describe('releaseOrderAllocations for purchase', () => {
  it('frees the counters without writing a counter-based status', async () => {
    const line = { id: 'l1', orderId: ORDER, quantity: D(50), invoicedQuantity: D(50) };
    const tx = {
      $queryRaw: jest.fn(async () => [{ id: ORDER }]),
      purchaseOrder: { findFirst: jest.fn(async () => ({ id: ORDER, status: 'PARTIALLY_FULFILLED' })), update: jest.fn(async () => ({})) },
      purchaseOrderLine: {
        findFirst: jest.fn(async () => line),
        update: jest.fn(async () => ({})),
        findMany: jest.fn(async () => [{ ...line, invoicedQuantity: D(0) }]),
      },
    };
    await releaseOrderAllocations(tx as never, 'purchase', COMPANY, ORDER, [{ orderLineId: 'l1', quantity: D(20) }]);
    expect(tx.purchaseOrderLine.update).toHaveBeenCalledWith({ where: { id: 'l1' }, data: { invoicedQuantity: { decrement: D(20) } } });
    // The status is synced from posted invoices by the caller instead.
    expect(tx.purchaseOrder.update).not.toHaveBeenCalled();
  });
});
