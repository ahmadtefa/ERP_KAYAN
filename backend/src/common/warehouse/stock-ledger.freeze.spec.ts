import { StockLedgerService } from './stock-ledger.service';

describe('stock leaving a warehouse that is being counted', () => {
  const target = { companyId: 'c', branchId: 'b', warehouseId: 'w', itemId: 'i' };
  const service = new StockLedgerService();

  it('is refused while a count is open (COUNTING, REVIEW or APPROVED), naming the count', async () => {
    const findFirst = jest.fn().mockResolvedValue({ code: 'ST-7' });
    const tx = { stockTakeSession: { findFirst } } as never;
    await expect(service.post(tx, { ...target, quantity: '-1', value: '-5' })).rejects.toMatchObject({
      response: { code: 'STOCK_FROZEN_BY_COUNT', params: { code: 'ST-7' } },
    });
    expect(findFirst.mock.calls[0][0].where).toMatchObject({ companyId: 'c', status: { in: ['COUNTING', 'REVIEW', 'APPROVED'] } });
  });

  it('also refuses stock coming in to an item that is being counted', async () => {
    const findFirst = jest.fn().mockResolvedValue({ code: 'ST-7' });
    const tx = { stockTakeSession: { findFirst } } as never;
    await expect(service.post(tx, { ...target, quantity: '1', value: '5' })).rejects.toMatchObject({
      response: { code: 'STOCK_FROZEN_BY_COUNT', params: { code: 'ST-7' } },
    });
  });

  it('lets stock in when no count is running on the item', async () => {
    const findFirst = jest.fn().mockResolvedValue(null);
    const tx = { stockTakeSession: { findFirst }, stockBalance: { createMany: jest.fn().mockRejectedValue(new Error('stop')) } } as never;
    await expect(service.post(tx, { ...target, quantity: '1', value: '5' })).rejects.toThrow('stop');
    expect(findFirst).toHaveBeenCalled();
  });
});
