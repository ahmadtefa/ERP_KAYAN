import { BadRequestException } from '@nestjs/common';
import { CashAccountKind, InvoiceStatus, Prisma } from '@prisma/client';

import { CashTransfersService } from './cash-transfers.service';

const C = 'c1';

function build(opts: { locked: Array<{ id: string; kind: CashAccountKind }>; net?: number }) {
  const transfer = {
    id: 't1',
    branchId: 'b1',
    status: InvoiceStatus.DRAFT,
    transferDate: new Date('2026-12-01'),
    transferNumber: 'TR-1',
    description: null,
    currency: 'EGP',
    amount: new Prisma.Decimal(100),
    fromCashAccountId: 'from',
    toCashAccountId: 'to',
    fromCashAccount: { accountId: 'gl-from', isActive: true, code: 'CASH1' },
    toCashAccount: { accountId: 'gl-to', isActive: true, code: 'CASH2' },
  };
  let call = 0;
  const tx = {
    cashTransfer: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn().mockResolvedValue({}),
    },
    $queryRaw: jest.fn(async () => {
      call += 1;
      return call === 1 ? opts.locked : [{ net: new Prisma.Decimal(opts.net ?? 0) }];
    }),
  };
  const prisma = {
    cashTransfer: {
      findFirst: jest.fn().mockResolvedValue(transfer),
    },
    $transaction: jest.fn(async (cb: (t: unknown) => unknown) => cb(tx)),
  };
  const posting = {
    post: jest.fn().mockResolvedValue({ id: 'j1', entryNumber: 'JV-1' }),
  };
  const service = new CashTransfersService(
    prisma as never,
    {} as never,
    posting as never,
    { record: jest.fn() } as never,
  );
  jest.spyOn(service, 'findOne').mockResolvedValue({} as never);
  return { service, posting, tx };
}

const both = (kind: CashAccountKind) => [
  { id: 'from', kind },
  { id: 'to', kind: CashAccountKind.CASH },
];

describe('CashTransfersService.post', () => {
  it('posts when both accounts are active and the box holds enough', async () => {
    const { service, posting } = build({ locked: both(CashAccountKind.CASH), net: 150 });
    await service.post(C, 'u1', 't1');
    expect(posting.post).toHaveBeenCalledTimes(1);
  });

  it('refuses when the source box would go negative', async () => {
    const { service, posting } = build({ locked: both(CashAccountKind.CASH), net: 99 });
    await expect(service.post(C, 'u1', 't1')).rejects.toThrow(/cannot be moved out/);
    expect(posting.post).not.toHaveBeenCalled();
  });

  it('refuses when the source account was deactivated after the draft was made', async () => {
    const { service, posting } = build({ locked: [{ id: 'to', kind: CashAccountKind.CASH }], net: 500 });
    await expect(service.post(C, 'u1', 't1')).rejects.toBeInstanceOf(BadRequestException);
    expect(posting.post).not.toHaveBeenCalled();
  });

  it('refuses when the destination account was deactivated', async () => {
    const { service, posting } = build({ locked: [{ id: 'from', kind: CashAccountKind.CASH }], net: 500 });
    await expect(service.post(C, 'u1', 't1')).rejects.toThrow(/destination/);
    expect(posting.post).not.toHaveBeenCalled();
  });

  it('does not apply the box rule to a bank account', async () => {
    const { service, posting } = build({ locked: both(CashAccountKind.BANK), net: 0 });
    await service.post(C, 'u1', 't1');
    expect(posting.post).toHaveBeenCalledTimes(1);
  });
});
