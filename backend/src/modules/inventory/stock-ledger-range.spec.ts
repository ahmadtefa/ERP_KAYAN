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
  // The service asks for the signed totals through two aggregate calls; the
  // fake answers them from the same rows the findMany serves.
  const aggregate = async (args: any) => {
    const direction = args.where.direction;
    const end = args.where.movementDate?.lte;
    const total = rows
      .filter((m) => m.direction === direction && (!end || m.movementDate <= end))
      .reduce((sum, m) => sum.plus(m.quantity), new Prisma.Decimal(0));
    const value = rows
      .filter((m) => m.direction === direction && (!end || m.movementDate <= end))
      .reduce((sum, m) => sum.plus(m.totalCost), new Prisma.Decimal(0));
    return { _sum: { quantity: total, totalCost: value } };
  };
  const service = new StockService({
    item: { findFirst: async () => ({ id: 'i', code: 'I', nameEn: 'I', nameAr: 'ص', unit: 'u' }) },
    // Newest first, as the service asks; it reverses for display.
    stockMovement: { findMany: async () => [...rows].reverse(), aggregate },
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
        findMany: async (args: any) => rows.filter((m) => m.movementDate <= args.where.movementDate.lte).reverse(),
        aggregate,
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

describe('the item ledger window cap', () => {
  it('keeps the newest rows when the window is cut, with exact opening and closing', async () => {
    const many: Array<ReturnType<typeof move>> = [];
    for (let i = 0; i < 2001; i++) {
      const date = new Date(Date.UTC(2026, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);
      many.push(move(date, 'IN', '1', `m${i}`));
    }
    const aggregate = async (args: any) => {
      const direction = args.where.direction;
      const picked = many.filter((m) => m.direction === direction);
      return {
        _sum: {
          quantity: picked.reduce((sum, m) => sum.plus(m.quantity), new Prisma.Decimal(0)),
          totalCost: picked.reduce((sum, m) => sum.plus(m.totalCost), new Prisma.Decimal(0)),
        },
      };
    };
    const service = new StockService({
      item: { findFirst: async () => ({ id: 'i', code: 'I', nameEn: 'I', nameAr: 'ص', unit: 'u' }) },
      stockMovement: {
        // Newest first, capped at what the service asks for, as the database would.
        findMany: async (args: any) => [...many].reverse().slice(0, args.take),
        aggregate,
      },
    } as never);

    const r: any = await service.itemLedger('c', 'i');

    expect(r.truncated).toBe(true);
    expect(r.truncatedNote).toBeTruthy();
    expect(r.movements).toHaveLength(2000);
    // The oldest row was dropped, never the newest.
    expect(r.movements[0].id).toBe('m1');
    expect(r.movements[r.movements.length - 1].id).toBe('m2000');
    // The dropped row is exactly what the opening figure explains.
    expect(r.openingQuantity).toBe('1.0000');
    expect(r.closingQuantity).toBe('2001.0000');
    expect(r.movements[r.movements.length - 1].runningQuantity).toBe('2001.0000');
  });
});
