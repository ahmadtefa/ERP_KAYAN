import { InvoiceStatus, Prisma } from '@prisma/client';

import { PurchaseInvoicesService } from './purchase-invoices.service';

const C = '11111111-1111-4111-8111-111111111111';
const U = '22222222-2222-4222-8222-222222222222';
const I = '44444444-4444-4444-8444-444444444444';

function build(paid: number, claimCount = 1) {
  const tx = {
    purchaseInvoice: {
      updateMany: jest.fn().mockResolvedValue({ count: claimCount }),
      count: jest.fn(),
    },
  };
  const invoice = {
    id: I,
    companyId: C,
    branchId: 'b',
    status: InvoiceStatus.POSTED,
    journalEntryId: 'j',
    paidAmount: new Prisma.Decimal(paid),
    lines: [],
  };
  const prisma = {
    purchaseInvoice: { findFirst: jest.fn().mockResolvedValue(invoice) },
    journalEntry: {
      findFirst: jest.fn().mockResolvedValue({ id: 'j', status: 'POSTED', lines: [] }),
    },
    $transaction: jest.fn(async (work: (c: unknown) => unknown) => work(tx)),
  };
  const none = {} as never;
  const service = new PurchaseInvoicesService(
    prisma as never, none, none, none, none, none, none,
    { record: jest.fn() } as never,
  );
  return { service, tx };
}

describe('PurchaseInvoicesService.reverse and payments', () => {
  it('refuses while payments are allocated to the invoice', async () => {
    const { service, tx } = build(25);
    await expect(service.reverse(C, U, I)).rejects.toThrow(/reverse the payments/i);
    expect(tx.purchaseInvoice.updateMany).not.toHaveBeenCalled();
  });

  it('the claim itself only matches an unpaid invoice', async () => {
    const { service, tx } = build(0, 0);
    await expect(service.reverse(C, U, I)).rejects.toThrow(/payments allocated/i);
    expect(tx.purchaseInvoice.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ paidAmount: { lte: 0 } }),
      }),
    );
  });
});
