import { StockDocumentsService } from './stock-documents.service';

const service = Object.create(StockDocumentsService.prototype) as unknown as {
  soleCostCenter(tx: unknown, companyId: string, day: Date): Promise<string | null>;
};
const tx = (rows: Array<{ id: string }>) => ({ costCenter: { findMany: jest.fn(async () => rows) } });

describe('issue voucher cost centre with a single candidate', () => {
  const day = new Date('2026-11-30T00:00:00Z');
  it('uses the only cost centre that can take postings', async () => {
    expect(await service.soleCostCenter(tx([{ id: 'cc1' }]), 'c', day)).toBe('cc1');
  });
  it('guesses nothing when there are none or several', async () => {
    expect(await service.soleCostCenter(tx([]), 'c', day)).toBeNull();
    expect(await service.soleCostCenter(tx([{ id: 'a' }, { id: 'b' }]), 'c', day)).toBeNull();
  });
  it('asks only for active, non-deleted centres valid on the day', async () => {
    const t = tx([{ id: 'cc1' }]);
    await service.soleCostCenter(t, 'c', day);
    expect(t.costCenter.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ companyId: 'c', deletedAt: null, isActive: true }), take: 2 }));
  });
});
