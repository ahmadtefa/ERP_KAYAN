import { Prisma } from '@prisma/client';
import { InventoryAnalysisService } from './inventory-analysis.service';

const move = (n: number) => ({
  movementDate: new Date('2026-03-01'), referenceNumber: `M${n}`, referenceType: 'X', direction: 'IN',
  warehouse: { code: 'W1' }, batch: null, quantity: new Prisma.Decimal(1), totalCost: new Prisma.Decimal(2), unitCost: new Prisma.Decimal(2),
});

function service(count: number) {
  const prisma = {
    stockMovement: { findMany: jest.fn(async ({ take }: { take: number }) => Array.from({ length: Math.min(count, take) }, (_, i) => move(i))) },
    $queryRaw: jest.fn(async () => [{ quantity: new Prisma.Decimal(0), value: new Prisma.Decimal(0) }]),
  };
  return new InventoryAnalysisService(prisma as never);
}

describe('item card says when it was cut', () => {
  it('flags a card with more movements than the limit', async () => {
    const result = (await service(8).run('item-card', 'c', { itemId: '00000000-0000-0000-0000-000000000001', limit: 5 })) as { rows: unknown[]; truncated: boolean };
    expect(result.rows).toHaveLength(5);
    expect(result.truncated).toBe(true);
  });
  it('does not flag a complete card', async () => {
    const result = (await service(3).run('item-card', 'c', { itemId: '00000000-0000-0000-0000-000000000001', limit: 5 })) as { rows: unknown[]; truncated: boolean };
    expect(result.rows).toHaveLength(3);
    expect(result.truncated).toBe(false);
  });
});
