import { CashVouchersService } from './cash-vouchers.service';

describe('reversing a cash voucher that a bank reconciliation matched', () => {
  it('is refused with a coded error before anything changes', async () => {
    const prisma = {
      cashVoucher: {
        findFirst: jest.fn(async () => ({
          id: 'v',
          status: 'POSTED',
          journalEntryId: 'j',
          reconciliationId: 'r',
          allocations: [],
        })),
      },
      $transaction: jest.fn(),
    };
    const service = new CashVouchersService(prisma as never, {} as never, {} as never, {} as never, {} as never);
    await expect(service.reverse('c', 'u', 'v')).rejects.toMatchObject({
      response: { code: 'VOUCHER_RECONCILED_NO_REVERSE' },
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
