import { StockLedgerService } from './stock-ledger.service';

describe('stock leaving a warehouse that is being counted', () => {
  const target = { companyId: 'c', branchId: 'b', warehouseId: 'w', itemId: 'i' };
  const service = new StockLedgerService();

  it('is refused while a count is COUNTING, naming the count', async () => {
    const findFirst = jest.fn().mockResolvedValue({ code: 'ST-7' });
    const tx = { stockTakeSession: { findFirst } } as never;
    await expect(service.post(tx, { ...target, quantity: '-1', value: '-5' })).rejects.toMatchObject({
      response: { code: 'STOCK_FROZEN_BY_COUNT', params: { code: 'ST-7' } },
    });
    expect(findFirst.mock.calls[0][0].where).toMatchObject({ companyId: 'c', status: 'COUNTING' });
  });

  it('does not look at counts for stock coming in', async () => {
    const findFirst = jest.fn();
    const tx = { stockTakeSession: { findFirst }, stockBalance: { createMany: jest.fn().mockRejectedValue(new Error('stop')) } } as never;
    await expect(service.post(tx, { ...target, quantity: '1', value: '5' })).rejects.toThrow('stop');
    expect(findFirst).not.toHaveBeenCalled();
  });
});
