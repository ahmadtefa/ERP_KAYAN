import { Prisma } from '@prisma/client';

import { BatchesService } from './batches.service';

const COMPANY = '11111111-1111-4111-8111-111111111111';
const WAREHOUSE = '33333333-3333-4333-8333-333333333333';

const D = (value: string | number) => new Prisma.Decimal(value);
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

/// recordLotInTx: what happens when goods arrive for a lot number the
/// warehouse already knows.
///
/// Two things must never happen again: a dated receipt into an undated lot
/// losing its dates (the lot would stay invisible to the expiry report and
/// last in every FEFO pick), and already-expired goods landing on the shelf
/// marked like good stock.
describe('recordLotInTx into an existing lot', () => {
  function makeService(existing: Record<string, unknown> | null) {
    const tx = {
      itemBatch: {
        findFirst: jest.fn(async () => existing),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'lot-new', ...data })),
        update: jest.fn(async () => ({})),
        updateMany: jest.fn(async () => ({ count: 0 })),
      },
    };
    const service = new BatchesService(
      null as never, null as never, null as never, null as never,
      null as never, null as never, null as never,
    );
    return { service, tx };
  }

  const receipt = {
    companyId: COMPANY,
    userId: 'user-1',
    warehouse: { id: WAREHOUSE, branchId: 'branch-1' },
    item: { id: 'item-1', code: 'MILK', unit: 'L' },
    batchNumber: 'LOT-1',
    quantity: D('5'),
    unitCost: D('7'),
    date: day('2026-12-01'),
  };

  it('an undated lot learns the dates of the first dated receipt', async () => {
    const existing = {
      id: 'lot-1',
      status: 'OPEN',
      productionDate: null,
      expiryDate: null,
      remainingQuantity: D('10'),
      unitCost: D('7'),
    };
    const { service, tx } = makeService(existing);
    await service.recordLotInTx(tx as never, {
      ...receipt,
      productionDate: '2026-11-01',
      expiryDate: '2027-05-01',
    });
    const written = (tx.itemBatch.update.mock.calls[0] as any[])[0].data;
    expect(written.productionDate).toEqual(day('2026-11-01'));
    expect(written.expiryDate).toEqual(day('2027-05-01'));
    expect(written.status).toBe('OPEN');
  });

  it('a dated lot keeps its own dates when the receipt repeats them', async () => {
    const existing = {
      id: 'lot-1',
      status: 'OPEN',
      productionDate: day('2026-10-01'),
      expiryDate: day('2027-05-01'),
      remainingQuantity: D('10'),
      unitCost: D('7'),
    };
    const { service, tx } = makeService(existing);
    await service.recordLotInTx(tx as never, {
      ...receipt,
      productionDate: '2026-11-01',
      expiryDate: '2027-05-01',
    });
    const written = (tx.itemBatch.update.mock.calls[0] as any[])[0].data;
    expect(written.productionDate).toBeUndefined();
    expect(written.expiryDate).toBeUndefined();
  });

  it('goods that arrive already expired are flagged EXPIRED at the door', async () => {
    const existing = {
      id: 'lot-1',
      status: 'OPEN',
      productionDate: null,
      expiryDate: null,
      remainingQuantity: D('10'),
      unitCost: D('7'),
    };
    const { service, tx } = makeService(existing);
    await service.recordLotInTx(tx as never, { ...receipt, expiryDate: '2026-01-01' });
    expect((tx.itemBatch.update.mock.calls[0] as any[])[0].data.status).toBe('EXPIRED');
  });

  it('the lot of an expired receipt keeps its expired date and is flagged', async () => {
    const existing = {
      id: 'lot-1',
      status: 'OPEN',
      productionDate: null,
      expiryDate: day('2026-01-01'),
      remainingQuantity: D('10'),
      unitCost: D('7'),
    };
    const { service, tx } = makeService(existing);
    await service.recordLotInTx(tx as never, { ...receipt, expiryDate: '2026-01-01' });
    const written = (tx.itemBatch.update.mock.calls[0] as any[])[0].data;
    expect(written.status).toBe('EXPIRED');
    expect(written.expiryDate).toBeUndefined();
  });

  it('a brand-new lot of expired goods is flagged EXPIRED from the start', async () => {
    const { service, tx } = makeService(null);
    await service.recordLotInTx(tx as never, { ...receipt, expiryDate: '2026-01-01' });
    expect((tx.itemBatch.create.mock.calls[0] as any[])[0].data.status).toBe('EXPIRED');
  });
});
