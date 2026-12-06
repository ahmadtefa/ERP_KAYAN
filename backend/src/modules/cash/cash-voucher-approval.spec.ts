import { CashVouchersService } from './cash-vouchers.service';

const SENTENCE =
  'مش ممكن لمستخدم اعتماد مستند هو اللي أدخله. الاعتماد بموافقة المسؤول أو صاحب المحل على نفس الجهاز ببياناته.';

describe('approving a receipt or payment made by someone else', () => {
  const row = (over: Record<string, unknown> = {}) => ({
    id: 'v',
    status: 'DRAFT',
    approvalRequired: true,
    createdBy: 'clerk',
    cashAccount: { id: 'ca', accountId: 'acc', isActive: true, code: 'CASH-1' },
    allocations: [],
    ...over,
  });

  const build = (voucher: unknown) => {
    const prisma = {
      cashVoucher: { findFirst: jest.fn(async () => voucher) },
      $transaction: jest.fn(async () => {
        throw new Error('reached the transaction');
      }),
    };
    const service = new CashVouchersService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    return { service, prisma };
  };

  const codeOf = async (run: Promise<unknown>): Promise<string> => {
    try {
      await run;
    } catch (error) {
      return String((error as { response?: { code?: string } }).response?.code ?? '');
    }
    return '';
  };

  it('refuses the creator approving the voucher they typed', async () => {
    const { service, prisma } = build(row());
    const error = await service.post('c', 'clerk', 'v', { canApprove: true }).catch((e) => e);
    expect(error.response.code).toBe('VOUCHER_SELF_APPROVAL');
    expect(error.response.message).toBe(SENTENCE);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('refuses a poster who cannot approve receipts and payments', async () => {
    const { service } = build(row());
    const error = await service.post('c', 'accountant', 'v', { canApprove: false }).catch((e) => e);
    expect(error.response.code).toBe('VOUCHER_APPROVAL_REQUIRED');
    expect(error.response.message).toBe(SENTENCE);
  });

  it('lets an approver other than the creator post it', async () => {
    const { service } = build(row());
    // Past the gate: the stubbed transaction throws, which is the proof the
    // approval checks did not stop it.
    expect(await codeOf(service.post('c', 'manager', 'v', { canApprove: true }))).not.toBe(
      'VOUCHER_SELF_APPROVAL',
    );
    expect(await codeOf(service.post('c', 'manager', 'v', { canApprove: true }))).not.toBe(
      'VOUCHER_APPROVAL_REQUIRED',
    );
  });

  it('posts a voucher nobody had to approve exactly as before', async () => {
    const { service } = build(row({ approvalRequired: false }));
    expect(await codeOf(service.post('c', 'clerk', 'v', { canApprove: false }))).toBe('');
  });
});
