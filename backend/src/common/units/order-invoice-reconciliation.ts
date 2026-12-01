import { BadRequestException } from '@nestjs/common';
import { OrderStatus, Prisma } from '@prisma/client';

type Kind = 'sales' | 'purchase';
type Allocation = { orderLineId: string | null; quantity: Prisma.Decimal };

/** Called inside the invoice reversal transaction, before claiming the invoice. */
export async function releaseOrderAllocations(
  tx: Prisma.TransactionClient,
  kind: Kind,
  companyId: string,
  orderId: string,
  allocations: readonly Allocation[],
): Promise<void> {
  const locked = kind === 'sales'
    ? await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`SELECT id FROM sales_orders WHERE id = ${orderId}::uuid AND "companyId" = ${companyId}::uuid AND "deletedAt" IS NULL FOR UPDATE`)
    : await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`SELECT id FROM purchase_orders WHERE id = ${orderId}::uuid AND "companyId" = ${companyId}::uuid AND "deletedAt" IS NULL FOR UPDATE`);
  if (locked.length !== 1) throw new BadRequestException({ code: 'ORDER_REVIEW_REQUIRED', message: 'Related order is missing; manual review required' });
  if (allocations.length === 0) throw new BadRequestException({ code: 'ORDER_REVIEW_REQUIRED', message: 'Order invoice has no allocations; manual review required' });
  const totals = new Map<string, Prisma.Decimal>();
  for (const line of allocations) {
    if (!line.orderLineId || !line.quantity.isFinite() || line.quantity.lessThanOrEqualTo(0)) {
      throw new BadRequestException({ code: 'ORDER_REVIEW_REQUIRED', message: 'Historical order invoice lacks trustworthy allocations; manual review required' });
    }
    totals.set(line.orderLineId, (totals.get(line.orderLineId) ?? new Prisma.Decimal(0)).plus(line.quantity));
  }
  const order = kind === 'sales'
    ? await tx.salesOrder.findFirst({ where: { id: orderId, companyId, deletedAt: null } })
    : await tx.purchaseOrder.findFirst({ where: { id: orderId, companyId, deletedAt: null } });
  if (!order || order.status === OrderStatus.CANCELLED || order.status === OrderStatus.DRAFT) {
    throw new BadRequestException({ code: 'ORDER_REVIEW_REQUIRED', message: 'Related order cannot be reconciled' });
  }
  for (const [id, quantity] of totals) {
    const line = kind === 'sales'
      ? await tx.salesOrderLine.findFirst({ where: { id, orderId } })
      : await tx.purchaseOrderLine.findFirst({ where: { id, orderId } });
    if (!line || line.invoicedQuantity.lessThan(quantity)) {
      throw new BadRequestException({ code: 'ORDER_REVIEW_REQUIRED', message: 'Order allocation is inconsistent; manual review required' });
    }
    if (kind === 'sales') await tx.salesOrderLine.update({ where: { id }, data: { invoicedQuantity: { decrement: quantity } } });
    else await tx.purchaseOrderLine.update({ where: { id }, data: { invoicedQuantity: { decrement: quantity } } });
  }
  if (kind === 'sales') {
    const lines = await tx.salesOrderLine.findMany({ where: { orderId } });
    const status = lines.every((line) => line.invoicedQuantity.isZero()) ? OrderStatus.APPROVED
      : lines.every((line) => line.invoicedQuantity.greaterThanOrEqualTo(line.quantity)) ? OrderStatus.FULFILLED
      : OrderStatus.PARTIALLY_FULFILLED;
    await tx.salesOrder.update({ where: { id: orderId }, data: { status } });
  }
  // For purchase the caller syncs the order with syncPurchaseOrderStatusFromPosted
  // after its own state change lands: a purchase order tracks what was actually
  // received (posted invoices), not drafts, and a reversed invoice only stops
  // counting once it is marked REVERSED.
}

/**
 * Recomputes a purchase order's status from what was actually received: POSTED
 * invoices only. A draft invoice reserves quantities (the invoicedQuantity
 * counters keep over-invoicing out) but must never mark goods as supplied, so
 * order status is derived here rather than from the allocation counters.
 *
 * The order row is locked first so two postings of the same order cannot both
 * advance it from a stale read. Draft and cancelled orders are left alone.
 */
export async function syncPurchaseOrderStatusFromPosted(
  tx: Prisma.TransactionClient,
  companyId: string,
  orderId: string,
): Promise<void> {
  const locked = await tx.$queryRaw<Array<{ id: string; status: OrderStatus }>>(Prisma.sql`
    SELECT id, status FROM purchase_orders
    WHERE id = ${orderId}::uuid AND "companyId" = ${companyId}::uuid AND "deletedAt" IS NULL
    FOR UPDATE
  `);
  if (locked.length !== 1) throw new BadRequestException({ code: 'ORDER_REVIEW_REQUIRED', message: 'Related order is missing; manual review required' });
  if (locked[0].status === OrderStatus.DRAFT || locked[0].status === OrderStatus.CANCELLED) return;
  const lines = await tx.purchaseOrderLine.findMany({ where: { orderId }, select: { id: true, quantity: true } });
  const postedLines = await tx.purchaseInvoiceLine.findMany({
    where: {
      orderLineId: { in: lines.map((line) => line.id) },
      invoice: { companyId, purchaseOrderId: orderId, status: 'POSTED', deletedAt: null },
    },
    select: { orderLineId: true, quantity: true },
  });
  const received = new Map<string, Prisma.Decimal>();
  for (const line of postedLines) {
    if (!line.orderLineId) continue;
    received.set(line.orderLineId, (received.get(line.orderLineId) ?? new Prisma.Decimal(0)).plus(line.quantity));
  }
  const receivedOf = (id: string) => received.get(id) ?? new Prisma.Decimal(0);
  const status = lines.every((line) => receivedOf(line.id).greaterThanOrEqualTo(line.quantity))
    ? OrderStatus.FULFILLED
    : lines.some((line) => receivedOf(line.id).greaterThan(0))
      ? OrderStatus.PARTIALLY_FULFILLED
      : OrderStatus.APPROVED;
  if (status !== locked[0].status) await tx.purchaseOrder.update({ where: { id: orderId }, data: { status } });
}
