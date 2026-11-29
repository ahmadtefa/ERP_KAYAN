import { Prisma } from '@prisma/client';
import { StockService } from './stock.service';

const D = (v: string) => new Prisma.Decimal(v);
const move = (date: string, direction: 'IN' | 'OUT', qty: string, id: string) => ({
  id,
  movementDate: new Date(`${date}T00:00:00.000Z`),
  createdAt: new Date(`${date}T00:00:00.000Z`),
  direction,
  quantity: D(qty),
  unitCost: D('2'),
  totalCost: D(qty).times(2),
  branch: { code: 'B1' },
  warehouse: { code: 'W1', nameEn: 'W', nameAr: 'م' },
  referenceType: null,
  referenceNumber: null,
  notes: null,
});

describe('item ledger date range', () => {
  const rows = [
    move('2026-01-05', 'IN', '10', 'a'),
    move('2026-02-05', 'OUT', '3', 'b'),
    move('2026-03-05', 'IN', '5', 'c'),
  ];
  const service = new StockService({
    item: { findFirst: async () => ({ id: 'i', code: 'I', nameEn: 'I', nameAr: 'ص', unit: 'u' }) },
    stockMovement: { findMany: async () => rows },
  } as never);

  it('starts the running balance from the opening figure', async () => {
    const r: any = await service.itemLedger('c', 'i', true, undefined, null, { from: '2026-02-01', to: '2026-12-31' });
    expect(r.openingQuantity).toBe('10.0000');
    expect(r.movements.map((m: any) => m.id)).toEqual(['b', 'c']);
    expect(r.movements[0].runningQuantity).toBe('7.0000');
    expect(r.movements[1].runningQuantity).toBe('12.0000');
  });

  it('shows everything when no range is given', async () => {
    const r: any = await service.itemLedger('c', 'i');
    expect(r.movements).toHaveLength(3);
    expect(r.openingQuantity).toBe('0.0000');
  });

  it('stops at the end date and ignores later movements', async () => {
    const r: any = await new StockService({
      item: { findFirst: async () => ({ id: 'i', code: 'I', nameEn: 'I', nameAr: 'ص', unit: 'u' }) },
      stockMovement: {
        findMany: async (args: any) => rows.filter((m) => m.movementDate <= args.where.movementDate.lte),
      },
    } as never).itemLedger('c', 'i', true, undefined, null, { to: '2026-02-28' });
    expect(r.movements.map((m: any) => m.id)).toEqual(['a', 'b']);
  });

  it('refuses an impossible calendar day and a reversed range', async () => {
    await expect(service.itemLedger('c', 'i', true, undefined, null, { from: '2026-02-31' })).rejects.toMatchObject({
      response: { code: 'FIELD_BAD_DATE' },
    });
    await expect(
      service.itemLedger('c', 'i', true, undefined, null, { from: '2026-03-01', to: '2026-02-01' }),
    ).rejects.toMatchObject({ response: { code: 'FIELD_BAD_DATE' } });
  });

  it('refuses a malformed date', async () => {
    await expect(service.itemLedger('c', 'i', true, undefined, null, { from: 'yesterday' })).rejects.toMatchObject({
      response: { code: 'FIELD_BAD_DATE' },
    });
  });
});
