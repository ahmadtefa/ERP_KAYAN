import { BadRequestException } from '@nestjs/common';
import { CashVoucherKind, InvoiceStatus, Prisma } from '@prisma/client';

import { CashVouchersService } from './cash-vouchers.service';

/**
 * Allocations are the part of a voucher that can quietly corrupt the books:
 * they mark invoices as paid. These tests pin down what a voucher may name,
 * so a receipt can never settle another customer's invoice, a payment can
 * never settle a sales invoice, and one invoice cannot be claimed twice in
 * the same voucher beyond what it is owed.
 */
describe('CashVouchersService allocation validation', () => {
  const companyId = 'company-1';
  const branchId = 'branch-1';
  const userId = 'user-1';
  const customerId = 'customer-1';
  const supplierId = 'supplier-1';

  const cashAccount = {
    id: 'cash-1',
    accountId: 'gl-cash',
    currency: 'SAR',
    isActive: true,
    code: 'CASH',
  };

  const salesInvoice = {
    id: 'si-1',
    invoiceNumber: 'SI-0001',
    customerId,
    status: InvoiceStatus.POSTED,
    currency: 'SAR',
    totalAmount: new Prisma.Decimal(100),
    paidAmount: new Prisma.Decimal(0),
  };

  const purchaseInvoice = {
    id: 'pi-1',
    invoiceNumber: 'PI-0001',
    supplierId,
    status: InvoiceStatus.POSTED,
    currency: 'SAR',
    totalAmount: new Prisma.Decimal(100),
    paidAmount: new Prisma.Decimal(0),
  };

  function buildService(overrides: {
    salesInvoices?: any[];
    purchaseInvoices?: any[];
  } = {}) {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      cashVoucher: {
        create: jest.fn().mockResolvedValue({ id: 'voucher-1', voucherNumber: 'RC-0001' }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn().mockResolvedValue({}),
      },
      // The row lock taken on an invoice before its paid amount is read.
      $executeRaw: jest.fn().mockResolvedValue(1),
      salesInvoice: {
        findFirst: jest.fn().mockResolvedValue(salesInvoice),
        update: jest.fn().mockResolvedValue({}),
      },
      purchaseInvoice: {
        findFirst: jest.fn().mockResolvedValue(purchaseInvoice),
        update: jest.fn().mockResolvedValue({}),
      },
    };
    const prisma = {
      // The company currency, read only when the cash account is not in the usual EGP.
      $queryRaw: jest.fn().mockResolvedValue([{ currency: 'SAR' }]),
      cashAccount: { findFirst: jest.fn().mockResolvedValue(cashAccount) },
      customer: { findFirst: jest.fn().mockResolvedValue({ id: customerId, isActive: true }) },
      supplier: { findFirst: jest.fn().mockResolvedValue({ id: supplierId, isActive: true }) },
      salesInvoice: {
        findMany: jest.fn().mockResolvedValue(overrides.salesInvoices ?? [salesInvoice]),
      },
      purchaseInvoice: {
        findMany: jest.fn().mockResolvedValue(overrides.purchaseInvoices ?? [purchaseInvoice]),
      },
      cashVoucher: {
        findFirst: jest.fn(),
      },
      journalEntry: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      $transaction: jest.fn(async (cb: (tx: any) => Promise<unknown>) => cb(tx)),
    };
    const numbers = { next: jest.fn().mockResolvedValue('RC-0001') };
    const posting = {
      post: jest.fn().mockResolvedValue({ id: 'journal-1', entryNumber: 'JE-0001' }),
      reverse: jest.fn(),
      lowestCashBalanceFrom: jest.fn().mockResolvedValue(new Prisma.Decimal('1000000')),
    };
    const accounts = {
      resolve: jest.fn().mockResolvedValue({
        accountsReceivable: 'gl-ar',
        accountsPayable: 'gl-ap',
      }),
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new CashVouchersService(
      prisma as any,
      numbers as any,
      posting as any,
      accounts as any,
      audit as any,
    );
    return { service, prisma, tx, numbers, posting, accounts, audit };
  }

  const receiptDto = (allocations: any[]) => ({
    kind: 'RECEIPT',
    cashAccountId: 'cash-1',
    voucherDate: '2026-10-24',
    amount: '100',
    customerId,
    allocations,
  });

  it('rejects an allocation that names two invoices at once', async () => {
    const { service } = buildService();
    await expect(
      service.create(companyId, branchId, userId, receiptDto([
        { salesInvoiceId: 'si-1', purchaseInvoiceId: 'pi-1', amount: '40' },
      ])),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects an allocation that names no invoice', async () => {
    const { service } = buildService();
    await expect(
      service.create(companyId, branchId, userId, receiptDto([{ amount: '40' }])),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects an allocation against a missing invoice', async () => {
    const { service } = buildService({ salesInvoices: [] });
    await expect(
      service.create(companyId, branchId, userId, receiptDto([
        { salesInvoiceId: 'missing', amount: '40' },
      ])),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects an invoice that belongs to someone other than the voucher customer', async () => {
    const { service } = buildService({
      salesInvoices: [{ ...salesInvoice, customerId: 'customer-2' }],
    });
    await expect(
      service.create(companyId, branchId, userId, receiptDto([
        { salesInvoiceId: 'si-1', amount: '40' },
      ])),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects a purchase invoice on a receipt, and a sales invoice on a payment', async () => {
    const { service } = buildService();
    await expect(
      service.create(companyId, branchId, userId, receiptDto([
        { purchaseInvoiceId: 'pi-1', amount: '40' },
      ])),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      service.create(companyId, branchId, userId, {
        kind: 'PAYMENT',
        cashAccountId: 'cash-1',
        voucherDate: '2026-10-24',
        amount: '100',
        supplierId,
        allocations: [{ salesInvoiceId: 'si-1', amount: '40' }],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects an invoice in a different currency than the cash account', async () => {
    const { service } = buildService({
      salesInvoices: [{ ...salesInvoice, currency: 'USD' }],
    });
    await expect(
      service.create(companyId, branchId, userId, receiptDto([
        { salesInvoiceId: 'si-1', amount: '40' },
      ])),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects a reversed invoice', async () => {
    const { service } = buildService({
      salesInvoices: [{ ...salesInvoice, status: InvoiceStatus.REVERSED }],
    });
    await expect(
      service.create(companyId, branchId, userId, receiptDto([
        { salesInvoiceId: 'si-1', amount: '40' },
      ])),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects repeated allocations whose total exceeds what the invoice is owed', async () => {
    const { service } = buildService();
    await expect(
      service.create(companyId, branchId, userId, receiptDto([
        { salesInvoiceId: 'si-1', amount: '70' },
        { salesInvoiceId: 'si-1', amount: '70' },
      ])),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('creates a draft voucher with a valid allocation', async () => {
    const { service, prisma } = buildService();
    prisma.cashVoucher.findFirst.mockResolvedValue({
      id: 'voucher-1',
      voucherNumber: 'RC-0001',
      voucherDate: new Date('2026-10-24T00:00:00.000Z'),
      kind: CashVoucherKind.RECEIPT,
      amount: new Prisma.Decimal(100),
      currency: 'SAR',
      status: InvoiceStatus.DRAFT,
      description: null,
      reference: null,
      journalEntryId: null,
      postedAt: null,
      reconciledAt: null,
      createdAt: new Date('2026-10-24T00:00:00.000Z'),
      cashAccount: { code: 'CASH', nameEn: 'Cash', nameAr: 'الخزينة', kind: 'CASH' },
      customer: { code: 'C-1', nameEn: 'Customer', nameAr: 'عميل' },
      supplier: null,
      allocations: [
        {
          id: 'alloc-1',
          salesInvoiceId: 'si-1',
          purchaseInvoiceId: null,
          amount: new Prisma.Decimal(40),
          salesInvoice: { id: 'si-1', invoiceNumber: 'SI-0001', totalAmount: new Prisma.Decimal(100), paidAmount: new Prisma.Decimal(0) },
          purchaseInvoice: null,
        },
      ],
    });

    const created = await service.create(companyId, branchId, userId, receiptDto([
      { salesInvoiceId: 'si-1', amount: '40' },
    ]));
    expect(created.allocations).toHaveLength(1);
    expect(created.allocations[0].amount).toBe('40.0000');
  });

  it('hands back the invoices and the journal entries behind a posted voucher', async () => {
    const { service, prisma } = buildService();
    prisma.cashVoucher.findFirst.mockResolvedValue({
      id: 'voucher-1',
      voucherNumber: 'RC-0001',
      voucherDate: new Date('2026-10-24T00:00:00.000Z'),
      kind: CashVoucherKind.RECEIPT,
      amount: new Prisma.Decimal(40),
      currency: 'SAR',
      status: InvoiceStatus.POSTED,
      description: null,
      reference: null,
      journalEntryId: 'je-1',
      postedAt: new Date('2026-10-24T00:00:00.000Z'),
      reconciledAt: null,
      createdAt: new Date('2026-10-24T00:00:00.000Z'),
      cashAccount: { code: 'CASH', nameEn: 'Cash', nameAr: 'الخزينة', kind: 'CASH' },
      customer: { code: 'C-1', nameEn: 'Customer', nameAr: 'عميل' },
      supplier: null,
      allocations: [
        {
          id: 'alloc-1',
          salesInvoiceId: 'si-1',
          purchaseInvoiceId: null,
          amount: new Prisma.Decimal(40),
          salesInvoice: { id: 'si-1', invoiceNumber: 'SI-0001', totalAmount: new Prisma.Decimal(100), paidAmount: new Prisma.Decimal(40) },
          purchaseInvoice: null,
        },
      ],
    });
    // The server may hand them back in either order; the original comes first.
    prisma.journalEntry.findMany.mockResolvedValue([
      { id: 'je-2', entryNumber: 'JV-000002', entryDate: new Date('2026-10-24T00:00:00.000Z'), status: 'POSTED', totalDebit: new Prisma.Decimal(40), reversalOfId: 'je-1' },
      { id: 'je-1', entryNumber: 'JV-000001', entryDate: new Date('2026-10-24T00:00:00.000Z'), status: 'POSTED', totalDebit: new Prisma.Decimal(40), reversalOfId: null },
    ]);

    const detail = await service.findOne(companyId, 'voucher-1');
    expect(detail.allocations[0].invoiceNumber).toBe('SI-0001');
    expect(detail.allocations[0].invoiceTotal).toBe('100.0000');
    expect(detail.journalEntries.map((entry) => entry.entryNumber)).toEqual([
      'JV-000001',
      'JV-000002',
    ]);
    expect(detail.journalEntries[0].isReversal).toBe(false);
    expect(detail.journalEntries[1].isReversal).toBe(true);
  });

  it('asks for no journal entry at all while the voucher is still a draft', async () => {
    const { service, prisma } = buildService();
    prisma.cashVoucher.findFirst.mockResolvedValue({
      id: 'voucher-1',
      voucherNumber: 'RC-0002',
      voucherDate: new Date('2026-10-24T00:00:00.000Z'),
      kind: CashVoucherKind.RECEIPT,
      amount: new Prisma.Decimal(40),
      currency: 'SAR',
      status: InvoiceStatus.DRAFT,
      description: null,
      reference: null,
      journalEntryId: null,
      postedAt: null,
      reconciledAt: null,
      createdAt: new Date('2026-10-24T00:00:00.000Z'),
      cashAccount: { code: 'CASH', nameEn: 'Cash', nameAr: 'الخزينة', kind: 'CASH' },
      customer: { code: 'C-1', nameEn: 'Customer', nameAr: 'عميل' },
      supplier: null,
      allocations: [],
    });

    const detail = await service.findOne(companyId, 'voucher-1');
    expect(detail.journalEntries).toEqual([]);
    expect(prisma.journalEntry.findMany).not.toHaveBeenCalled();
  });

  function draftVoucher(overrides: Record<string, unknown> = {}) {
    return {
      id: 'voucher-1',
      companyId,
      branchId,
      voucherNumber: 'RC-0001',
      voucherDate: new Date('2026-10-24T00:00:00.000Z'),
      kind: CashVoucherKind.RECEIPT,
      amount: new Prisma.Decimal(40),
      currency: 'SAR',
      status: InvoiceStatus.DRAFT,
      customerId,
      supplierId: null,
      counterAccountId: null,
      description: null,
      journalEntryId: null,
      allocations: [
        {
          id: 'alloc-1',
          salesInvoiceId: 'si-1',
          purchaseInvoiceId: null,
          amount: new Prisma.Decimal(40),
        },
      ],
      cashAccount: { id: 'cash-1', accountId: 'gl-cash', isActive: true, code: 'CASH' },
      ...overrides,
    };
  }

  it('refuses to post a legacy draft whose allocated invoice has been reversed', async () => {
    const { service, prisma, tx } = buildService();
    prisma.cashVoucher.findFirst.mockResolvedValue(draftVoucher());
    tx.salesInvoice.findFirst.mockResolvedValue({
      ...salesInvoice,
      status: InvoiceStatus.REVERSED,
    });

    await expect(service.post(companyId, userId, 'voucher-1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(tx.salesInvoice.update).not.toHaveBeenCalled();
  });

  it('refuses to post a draft that settles an invoice nobody has posted yet', async () => {
    const { service, prisma, tx } = buildService();
    prisma.cashVoucher.findFirst.mockResolvedValue(draftVoucher());
    tx.salesInvoice.findFirst.mockResolvedValue({
      ...salesInvoice,
      status: InvoiceStatus.DRAFT,
    });

    await expect(
      service.post(companyId, userId, 'voucher-1'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses to post a legacy draft whose invoice belongs to another customer', async () => {
    const { service, prisma, tx } = buildService();
    prisma.cashVoucher.findFirst.mockResolvedValue(draftVoucher());
    tx.salesInvoice.findFirst.mockResolvedValue({
      ...salesInvoice,
      customerId: 'customer-2',
    });

    await expect(service.post(companyId, userId, 'voucher-1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(tx.salesInvoice.update).not.toHaveBeenCalled();
  });

  it('refuses to post a legacy draft that settles a sales invoice with a payment', async () => {
    const { service, prisma, tx } = buildService();
    prisma.cashVoucher.findFirst.mockResolvedValue(
      draftVoucher({ kind: CashVoucherKind.PAYMENT }),
    );
    tx.salesInvoice.findFirst.mockResolvedValue(salesInvoice);

    await expect(service.post(companyId, userId, 'voucher-1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(tx.salesInvoice.update).not.toHaveBeenCalled();
  });

  it('refuses to save a payment voucher the box cannot cover, and creates nothing', async () => {
    const { service, prisma, tx, posting, numbers } = buildService();
    posting.lowestCashBalanceFrom.mockResolvedValue(new Prisma.Decimal('40'));

    const failure = await service
      .create(companyId, branchId, userId, {
        kind: 'PAYMENT',
        cashAccountId: 'cash-1',
        voucherDate: '2026-10-24',
        amount: '100',
        supplierId,
      }, { discloseBalance: true })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(BadRequestException);
    expect((failure as BadRequestException).getResponse()).toMatchObject({
      code: 'CASH_SAVE_BALANCE_SHORT',
      errors: { cashAccountCode: 'CASH', requested: '100.0000', available: '40.0000' },
    });
    // The check is against the voucher's own date, not an undated total.
    expect(posting.lowestCashBalanceFrom).toHaveBeenCalledWith(
      expect.anything(),
      companyId,
      'gl-cash',
      new Date('2026-10-24'),
    );
    // No number is consumed and no voucher row is written.
    expect(numbers.next).not.toHaveBeenCalled();
    expect(tx.cashVoucher.create).not.toHaveBeenCalled();
  });

  it('redacts the balance figures at save from a user who may not read them', async () => {
    const { service, tx, posting } = buildService();
    posting.lowestCashBalanceFrom.mockResolvedValue(new Prisma.Decimal('40'));

    const failure = await service
      .create(companyId, branchId, userId, {
        kind: 'PAYMENT',
        cashAccountId: 'cash-1',
        voucherDate: '2026-10-24',
        amount: '100',
        supplierId,
      })
      .catch((error: unknown) => error);

    const response = (failure as BadRequestException).getResponse() as {
      code: string;
      message: string;
      errors: Record<string, string>;
    };
    expect(response.code).toBe('CASH_SAVE_BALANCE_SHORT');
    expect(response.errors).toEqual({ cashAccountCode: 'CASH' });
    expect(response.message).not.toMatch(/40/);
    expect(response.message).not.toMatch(/100/);
    expect(tx.cashVoucher.create).not.toHaveBeenCalled();
  });

  it('saves a payment voucher the box exactly covers: zero is not negative', async () => {
    const { service, tx, posting } = buildService();
    posting.lowestCashBalanceFrom.mockResolvedValue(new Prisma.Decimal('100'));
    // The read-back after save is not what this test pins down.
    jest.spyOn(service, 'findOne').mockResolvedValue({} as never);

    await service.create(companyId, branchId, userId, {
      kind: 'PAYMENT',
      cashAccountId: 'cash-1',
      voucherDate: '2026-10-24',
      amount: '100',
      supplierId,
    });

    expect(tx.cashVoucher.create).toHaveBeenCalled();
  });

  it('waits for an approver when the caller states no approval standing', async () => {
    const { service, tx } = buildService();
    jest.spyOn(service, 'findOne').mockResolvedValue({} as never);

    // A caller that says nothing about approval gets the rule, not a pass.
    await service.create(companyId, branchId, userId, {
      kind: 'RECEIPT',
      cashAccountId: 'cash-1',
      voucherDate: '2026-10-24',
      amount: '100',
      customerId,
    });

    const data = tx.cashVoucher.create.mock.calls[0][0].data;
    expect(data.approvalRequired).toBe(true);
  });

  it('lets an approver save a voucher that needs no second signature', async () => {
    const { service, tx } = buildService();
    jest.spyOn(service, 'findOne').mockResolvedValue({} as never);

    await service.create(
      companyId, branchId, userId,
      { kind: 'RECEIPT', cashAccountId: 'cash-1', voucherDate: '2026-10-24', amount: '100', customerId },
      { canApprove: true },
    );

    const data = tx.cashVoucher.create.mock.calls[0][0].data;
    expect(data.approvalRequired).toBe(false);
  });
});
