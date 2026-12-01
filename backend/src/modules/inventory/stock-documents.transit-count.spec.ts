import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { fakeLedger } from '../../testing/stock-ledger.fake';

import { StockDocumentsService } from './stock-documents.service';

const D = (value: string | number) => new Prisma.Decimal(value);

describe('transfer receipt cost and the warehouse of a count', () => {
  it('receives goods out of transit at the cost they were dispatched at', () => {
    // The lot that sat in transit carries the dispatch cost of 48; the transit
    // warehouse's own average is 54 because a second transfer is passing
    // through it. The receipt must take the lot's cost, not the blend.
    expect(
      StockDocumentsService.receiptCostOutOfTransit({
        sourceIsTransit: true,
        lineCost: D('0'),
        transitLotCost: D('48'),
      })?.toFixed(4),
    ).toBe('48.0000');
  });

  it('lets a cost stated on the line win over the lot and the blend', () => {
    expect(
      StockDocumentsService.receiptCostOutOfTransit({
        sourceIsTransit: true,
        lineCost: D('60'),
        transitLotCost: D('48'),
      })?.toFixed(4),
    ).toBe('60.0000');
  });

  it('leaves an ordinary warehouse receipt to the source shelf average', () => {
    expect(
      StockDocumentsService.receiptCostOutOfTransit({
        sourceIsTransit: false,
        lineCost: D('0'),
        transitLotCost: D('48'),
      }),
    ).toBeNull();
  });

  it('falls back to the existing path when the transit line names no lot', () => {
    expect(
      StockDocumentsService.receiptCostOutOfTransit({
        sourceIsTransit: true,
        lineCost: D('0'),
        transitLotCost: null,
      }),
    ).toBeNull();
  });

  it('treats a zero-cost lot as no cost and falls back to the transit shelf average', () => {
    // A zero is not evidence the goods are worth nothing; before this the
    // receipt landed at zero and dragged the destination average down.
    expect(
      StockDocumentsService.receiptCostOutOfTransit({
        sourceIsTransit: true,
        lineCost: D('0'),
        transitLotCost: D('0'),
      }),
    ).toBeNull();
  });

  const service = () => new StockDocumentsService({} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, fakeLedger() as never);
  const txWith = (count: number): any => ({ warehouse: { count: jest.fn(async () => count) } });

  it('refuses a count that names no warehouse when the branch has more than one', async () => {
    const tx = txWith(2);
    await expect((service() as any).assertCountNamesWarehouse(tx, 'company', 'branch')).rejects.toMatchObject({ response: { code: 'STOCKDOC_COUNT_WAREHOUSE_REQUIRED' } });
    await expect((service() as any).assertCountNamesWarehouse(tx, 'company', 'branch')).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.warehouse.count).toHaveBeenCalledWith({ where: { companyId: 'company', branchId: 'branch', deletedAt: null, isActive: true, isTransit: false } });
  });

  it('lets a branch with a single warehouse count without naming it', async () => {
    await expect((service() as any).assertCountNamesWarehouse(txWith(1), 'company', 'branch')).resolves.toBeUndefined();
  });
});
