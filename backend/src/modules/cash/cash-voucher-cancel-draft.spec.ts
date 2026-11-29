import { CashVouchersService } from './cash-vouchers.service';

describe('cancelling a draft cash voucher', () => {
  const build = (status: string) => {
    const tx = {
      cashVoucher: {
        findFirst: jest.fn(async () => ({ id: 'v', status, voucherNumber: 'CV-1' })),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
    };
    const prisma = { $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx) };
    const audit = { recordRequired: jest.fn(async () => undefined) };
    const service = new CashVouchersService(prisma as never, {} as never, {} as never, {} as never, audit as never);
    return { service, tx, audit };
  };

  it('soft-deletes a draft and records it', async () => {
    const { service, tx, audit } = build('DRAFT');
    await expect(service.cancelDraft('c', 'u', 'v')).resolves.toEqual({ id: 'v', cancelled: true });
    expect(tx.cashVoucher.updateMany).toHaveBeenCalled();
    expect(audit.recordRequired).toHaveBeenCalledWith(expect.objectContaining({ action: 'CANCEL_DRAFT' }), tx);
  });

  it('refuses a posted voucher with a coded error', async () => {
    const { service, tx } = build('POSTED');
    await expect(service.cancelDraft('c', 'u', 'v')).rejects.toMatchObject({ response: { code: 'VOUCHER_NOT_DRAFT_CANCEL' } });
    expect(tx.cashVoucher.updateMany).not.toHaveBeenCalled();
  });
});
