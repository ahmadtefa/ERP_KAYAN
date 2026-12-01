import { StockLedgerService } from './stock-ledger.service';

describe('stock leaving a warehouse that is being counted', () => {
  const target = { companyId: 'c', branchId: 'b', warehouseId: 'w', itemId: 'i' };
  const service = new StockLedgerService();

  it('is refused while a count is open (COUNTING, REVIEW or APPROVED), naming the count', async () => {
    const findFirst = jest.fn().mockResolvedValue({ code: 'ST-7' });
    const tx = { stockTakeSession: { findFirst }, $executeRaw: jest.fn() } as never;
    await expect(service.post(tx, { ...target, quantity: '-1', value: '-5' })).rejects.toMatchObject({
      response: { code: 'STOCK_FROZEN_BY_COUNT', params: { code: 'ST-7' } },
    });
    expect(findFirst.mock.calls[0][0].where).toMatchObject({ companyId: 'c', status: { in: ['COUNTING', 'REVIEW', 'APPROVED'] } });
  });

  it('an open count is not hidden by a finished (POSTED) session on the same shelf', async () => {
    const findFirst = jest.fn(async (args: { where: { status: { in: string[] } } }) =>
      args.where.status.in.includes('COUNTING') ? { code: 'ST-OPEN', status: 'COUNTING' } : { code: 'ST-OLD', status: 'POSTED', documentId: 'd1', postedAt: new Date() });
    const documents = { findFirst: jest.fn().mockResolvedValue({ id: 'd1' }) };
    const tx = { stockTakeSession: { findFirst }, stockDocument: documents, $executeRaw: jest.fn() } as never;
    await expect(service.post(tx, { ...target, quantity: '-1', value: '-5' })).rejects.toMatchObject({
      response: { code: 'STOCK_FROZEN_BY_COUNT', params: { code: 'ST-OPEN' } },
    });
  });

  it('also refuses stock coming in to an item that is being counted', async () => {
    const findFirst = jest.fn().mockResolvedValue({ code: 'ST-7' });
    const tx = { stockTakeSession: { findFirst }, $executeRaw: jest.fn() } as never;
    await expect(service.post(tx, { ...target, quantity: '1', value: '5' })).rejects.toMatchObject({
      response: { code: 'STOCK_FROZEN_BY_COUNT', params: { code: 'ST-7' } },
    });
  });

  it('lets stock in when no count is running on the item', async () => {
    const findFirst = jest.fn().mockResolvedValue(null);
    const tx = { stockTakeSession: { findFirst }, stockBalance: { createMany: jest.fn().mockRejectedValue(new Error('stop')) }, $executeRaw: jest.fn() } as never;
    await expect(service.post(tx, { ...target, quantity: '1', value: '5' })).rejects.toThrow('stop');
    expect(findFirst).toHaveBeenCalled();
  });

  it('takes the shared half of the count-opening lock before reading sessions', async () => {
    // The count's opening transaction holds the exclusive half while it
    // freezes its snapshot; a movement that started earlier must wait here,
    // then see the new session, instead of slipping between snapshot and commit.
    const findFirst = jest.fn().mockResolvedValue(null);
    const executeRaw = jest.fn();
    const tx = { stockTakeSession: { findFirst }, stockBalance: { createMany: jest.fn().mockRejectedValue(new Error('stop')) }, $executeRaw: executeRaw } as never;
    await expect(service.post(tx, { ...target, quantity: '1', value: '5' })).rejects.toThrow('stop');
    expect(executeRaw).toHaveBeenCalledTimes(1);
    const [strings, key] = executeRaw.mock.calls[0];
    expect(strings.join('?')).toContain('pg_advisory_xact_lock_shared');
    expect(key).toBe('stocktake-open:w');
    expect(executeRaw.mock.invocationCallOrder[0]).toBeLessThan(findFirst.mock.invocationCallOrder[0]);
  });

  it('keeps the freeze while a claimed count has not booked its adjustment yet', async () => {
    const findFirst = jest.fn().mockResolvedValue({ code: 'ST-9', status: 'POSTED', documentId: 'd1', postedAt: new Date() });
    const documents = { findFirst: jest.fn().mockResolvedValue(null) };
    const tx = { stockTakeSession: { findFirst }, stockDocument: documents, $executeRaw: jest.fn() } as never;
    await expect(service.post(tx, { ...target, quantity: '-1', value: '-5' })).rejects.toMatchObject({
      response: { code: 'STOCK_FROZEN_BY_COUNT', params: { code: 'ST-9' } },
    });
    expect(documents.findFirst.mock.calls[0][0].where).toMatchObject({ id: 'd1', status: 'POSTED' });
  });

  it('lifts the freeze once the claimed count has booked its adjustment', async () => {
    const findFirst = jest.fn().mockResolvedValue({ code: 'ST-9', status: 'POSTED', documentId: 'd1', postedAt: new Date() });
    const documents = { findFirst: jest.fn().mockResolvedValue({ id: 'd1' }) };
    const tx = { stockTakeSession: { findFirst }, stockDocument: documents, stockBalance: { createMany: jest.fn().mockRejectedValue(new Error('stop')) }, $executeRaw: jest.fn() } as never;
    await expect(service.post(tx, { ...target, quantity: '1', value: '5' })).rejects.toThrow('stop');
  });

  it('lets a dead claim with no document age out instead of freezing the warehouse for good', async () => {
    const findFirst = jest.fn().mockResolvedValue({ code: 'ST-9', status: 'POSTED', documentId: null, postedAt: new Date(Date.now() - 600_000) });
    const tx = { stockTakeSession: { findFirst }, stockBalance: { createMany: jest.fn().mockRejectedValue(new Error('stop')) }, $executeRaw: jest.fn() } as never;
    await expect(service.post(tx, { ...target, quantity: '1', value: '5' })).rejects.toThrow('stop');
  });

  it('freezes the branch book too while a branch-wide count is claimed and fresh', async () => {
    const findFirst = jest.fn().mockResolvedValue({ code: 'ST-9', status: 'POSTED', documentId: null, postedAt: new Date() });
    const tx = { stockTakeSession: { findFirst }, $executeRaw: jest.fn() } as never;
    await expect(service.post(tx, { companyId: 'c', branchId: 'b', itemId: 'i', quantity: '-1', value: '-5' })).rejects.toMatchObject({
      response: { code: 'STOCK_FROZEN_BY_COUNT' },
    });
    expect(findFirst.mock.calls[0][0].where).toMatchObject({ warehouseId: null, branchId: 'b' });
  });

  it('pins the latent path: a posting that names no warehouse takes no count lock and is checked only against branch-wide counts', async () => {
    // No production caller posts without a warehouse today (every document
    // path resolves one first), but the ledger accepts it. What it does must
    // not change unnoticed: the shared count-opening lock belongs to a named
    // warehouse, and the freeze lookup is limited to counts that never named
    // one, so a warehouse count does not freeze a warehouse-less posting.
    const findFirst = jest.fn().mockResolvedValue(null);
    const executeRaw = jest.fn();
    const tx = { stockTakeSession: { findFirst }, stockBalance: { createMany: jest.fn().mockRejectedValue(new Error('stop')) }, $executeRaw: executeRaw, $queryRaw: jest.fn().mockRejectedValue(new Error('stop')) } as never;
    await expect(service.post(tx, { companyId: 'c', branchId: 'b', warehouseId: null, itemId: 'i', quantity: '1', value: '5' })).rejects.toThrow('stop');
    expect(findFirst).toHaveBeenCalled();
    for (const call of findFirst.mock.calls) {
      expect(call[0].where).toMatchObject({ warehouseId: null, branchId: 'b' });
      expect(call[0].where.OR).toBeUndefined();
    }
    const locked = (executeRaw.mock.calls as unknown[][]).some((call) => String((call[0] as string[]).join('?')).includes('stocktake-open') || call[1] === 'stocktake-open:w');
    expect(locked).toBe(false);
  });
});
