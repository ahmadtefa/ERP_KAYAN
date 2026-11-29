import { CashVouchersService } from './cash-vouchers.service';
import { CashTransfersService } from './cash-transfers.service';

describe('posting and reversing cash documents stays inside the caller branch scope', () => {
  it('voucher post and reverse look the document up inside the branch scope', async () => {
    const findFirst = jest.fn(async () => null);
    const prisma = { cashVoucher: { findFirst } };
    const service = new CashVouchersService(prisma as never, {} as never, {} as never, {} as never, {} as never);
    await expect(service.post('c', 'u', 'v', { branchScope: ['b1'] })).rejects.toMatchObject({ response: { code: 'CASH_VOUCHER_NOT_FOUND' } });
    await expect(service.reverse('c', 'u', 'v', undefined, { branchScope: ['b1'] })).rejects.toMatchObject({ response: { code: 'CASH_VOUCHER_NOT_FOUND' } });
    for (const call of findFirst.mock.calls as unknown as Array<[{ where: unknown }]>) {
      expect(call[0].where).toMatchObject({ id: 'v', companyId: 'c', branchId: { in: ['b1'] } });
    }
  });

  it('transfer post and reverse look the document up inside the branch scope', async () => {
    const findFirst = jest.fn(async () => null);
    const prisma = { cashTransfer: { findFirst } };
    const service = new CashTransfersService(prisma as never, {} as never, {} as never, {} as never);
    await expect(service.post('c', 'u', 't', { branchScope: ['b1'] })).rejects.toMatchObject({ response: { code: 'TRANSFER_NOT_FOUND' } });
    await expect(service.reverse('c', 'u', 't', { branchScope: ['b1'] })).rejects.toMatchObject({ response: { code: 'TRANSFER_NOT_FOUND' } });
    for (const call of findFirst.mock.calls as unknown as Array<[{ where: unknown }]>) {
      expect(call[0].where).toMatchObject({ branchId: { in: ['b1'] } });
    }
    expect(findFirst).toHaveBeenCalledTimes(2);
  });
});
