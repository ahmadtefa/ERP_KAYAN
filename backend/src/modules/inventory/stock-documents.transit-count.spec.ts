import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { fakeLedger } from '../../testing/stock-ledger.fake';

import { StockDocumentsService } from './stock-documents.service';

const D = (value: string | number) => new Prisma.Decimal(value);

describe('transfer receipt cost and the warehouse of a count', () => {
  it('receives each transfer at the cost it was sent at, not the blend of the transit shelf', () => {
    // Two open transfers of one item, sent at 48 and 60: the transit shelf averages 54.
    expect(StockDocumentsService.transitReceiptCost(true, D('48'))?.toFixed(4)).toBe('48.0000');
    expect(StockDocumentsService.transitReceiptCost(true, D('60'))?.toFixed(4)).toBe('60.0000');
  });

  it('leaves an ordinary warehouse, or a line without a cost, to the source shelf average', () => {
    expect(StockDocumentsService.transitReceiptCost(false, D('48'))).toBeNull();
    expect(StockDocumentsService.transitReceiptCost(true, D('0'))).toBeNull();
  });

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
