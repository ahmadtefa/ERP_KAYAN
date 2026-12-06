import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PosService } from './pos.service';

/// A return rung at a till, proven against a mocked database.
///
/// What these tests are for: the goods and the money. A return that arrives
/// twice must become one credit note; a return that arrives before its sale
/// must wait rather than be refused; a return the office cannot record must
/// say why instead of vanishing.
const COMPANY = 'company-1';
const BRANCH = 'branch-1';
const USER = 'user-1';
const DEVICE = 'dev-1';
const INVOICE = 'inv-1';

const D = (value: string | number) => new Prisma.Decimal(value);

function deviceRow() {
  return {
    id: DEVICE,
    companyId: COMPANY,
    branchId: BRANCH,
    code: 'POS-01',
    nameAr: 'كاشير 1',
    nameEn: 'Till 1',
    warehouseId: 'wh-1',
    cashAccountId: 'cash-1',
    bankAccountId: 'bank-1',
    customerId: 'cust-1',
    userId: USER,
    allowOverIssue: true,
    revokedAt: null,
  };
}

function posReturn(overrides: Record<string, unknown> = {}) {
  return {
    clientKey: 'POS-01-R000001',
    saleClientKey: 'POS-01-000001',
    returnedAt: '2026-12-06T10:00:00.000Z',
    lines: [{ itemId: 'item-1', quantity: '2' }],
    cashAmount: '200',
    ...overrides,
  } as never;
}

function build(options: {
  sale?: Record<string, unknown> | null;
  seen?: Record<string, unknown> | null;
  createError?: unknown;
  postError?: unknown;
  voucherError?: unknown;
  earlierVoucher?: { id: string } | null;
  invoiceLines?: Array<Record<string, unknown>>;
  noteTotal?: Prisma.Decimal;
} = {}) {
  const prisma = {
    posDevice: { findFirst: jest.fn(async () => deviceRow()), update: jest.fn(async () => ({})) },
    posSale: {
      findUnique: jest.fn(async () =>
        'sale' in options ? options.sale : { status: 'SYNCED', invoiceId: INVOICE },
      ),
    },
    posReturn: {
      findUnique: jest.fn(async () => options.seen ?? null),
      upsert: jest.fn(async () => ({})),
    },
    posSyncBatch: { create: jest.fn(async () => ({})), updateMany: jest.fn(async () => ({ count: 1 })) },
    cashVoucher: { findFirst: jest.fn(async () => (options as { earlierVoucher?: unknown }).earlierVoucher ?? null) },
    salesInvoice: {
      findFirst: jest.fn(async () => ({
        id: INVOICE,
        branchId: BRANCH,
        invoiceDate: new Date('2026-12-05T00:00:00.000Z'),
        // What the credit note is worth, which the cash refund is checked against.
        totalAmount: options.noteTotal === undefined ? D(1000) : options.noteTotal,
        lines: options.invoiceLines ?? [
          { id: 'line-1', itemId: 'item-1', quantity: D(5), returnedQuantity: D(0), unitName: null },
        ],
      })),
    },
    $executeRaw: jest.fn(async () => 1),
    $transaction: jest.fn(async (fn: (tx: unknown) => unknown) => fn({})),
  };
  const returns = {
    createSalesReturn: jest.fn(async (...args: unknown[]) => {
      void args;
      if (options.createError) throw options.createError;
      return { id: 'ret-1', invoiceNumber: 'SR-000001' };
    }),
    postSalesReturn: jest.fn(async () => {
      if (options.postError) throw options.postError;
      return { id: 'ret-1' };
    }),
  };
  const cashVouchers = {
    create: jest.fn(async (...args: unknown[]) => {
      void args;
      if (options.voucherError) throw options.voucherError;
      return { id: 'pv-1' };
    }),
    post: jest.fn(async () => ({})),
    cancelDraft: jest.fn(async () => undefined),
    reverse: jest.fn(async () => ({})),
  };
  const service = new PosService(
    prisma as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    { record: jest.fn() } as never,
    cashVouchers as never,
    {} as never,
    returns as never,
  );
  return { service, prisma, returns, cashVouchers };
}

/// The office's own refusal: a 4xx that names what is wrong with the document.
const coded = (code: string, message = 'refused') => new BadRequestException({ code, message });

describe('a sales return from a till', () => {
  it('becomes a posted credit note and answers SYNCED', async () => {
    const { service, returns, prisma } = build();
    const answer = await service.syncReturns(COMPANY, USER, {
      batchKey: 'b1',
      returns: [posReturn()],
    } as never);
    expect(returns.createSalesReturn).toHaveBeenCalledTimes(1);
    const dto = returns.createSalesReturn.mock.calls[0][3] as unknown as { lines: Array<Record<string, string>>; originalInvoiceId: string };
    expect(dto.originalInvoiceId).toBe(INVOICE);
    expect(dto.lines).toEqual([{ originalLineId: 'line-1', quantity: '2' }]);
    expect(returns.postSalesReturn).toHaveBeenCalledWith(COMPANY, USER, 'ret-1', true, null);
    expect(answer.synced).toBe(1);
    expect(answer.returns[0]).toMatchObject({ status: 'SYNCED', returnInvoiceId: 'ret-1', returnNumber: 'SR-000001' });
    expect(prisma.posReturn.upsert).toHaveBeenCalledTimes(1);
  });

  it('waits for a sale that has not arrived instead of being refused', async () => {
    const { service, returns } = build({ sale: null });
    const answer = await service.syncReturns(COMPANY, USER, { batchKey: 'b2', returns: [posReturn()] } as never);
    expect(returns.createSalesReturn).not.toHaveBeenCalled();
    expect(answer.waiting).toBe(1);
    expect(answer.returns[0]).toMatchObject({ status: 'PENDING', reason: 'POS_SALE_NOT_ARRIVED' });
  });

  it('keeps the draft when the return cannot be posted', async () => {
    const { service, returns } = build({ postError: coded('RETURN_PERIOD_CLOSED', 'الفترة مقفولة') });
    const answer = await service.syncReturns(COMPANY, USER, { batchKey: 'b3', returns: [posReturn()] } as never);
    expect(returns.postSalesReturn).toHaveBeenCalledTimes(1);
    expect(answer.held).toBe(1);
    expect(answer.returns[0]).toMatchObject({ status: 'HELD', returnInvoiceId: 'ret-1', reason: 'RETURN_PERIOD_CLOSED' });
  });

  it('refuses a second arrival of the same key with different content', async () => {
    const { service, returns } = build({
      seen: { status: 'SYNCED', returnInvoiceId: 'ret-1', returnNumber: 'SR-000001', reason: null, message: null, payloadHash: 'not-this-one' },
    });
    const answer = await service.syncReturns(COMPANY, USER, { batchKey: 'b4', returns: [posReturn()] } as never);
    expect(returns.createSalesReturn).not.toHaveBeenCalled();
    expect(answer.returns[0]).toMatchObject({ status: 'REFUSED', reason: 'POS_CLIENT_KEY_REUSED' });
  });

  it('answers a resend with the same credit note and books nothing twice', async () => {
    const first = build();
    const sent = posReturn();
    const hash = (first.service as unknown as { hash: (value: string) => string }).hash(
      (first.service as unknown as { canonical: (value: unknown) => string }).canonical(sent),
    );
    const again = build({
      seen: { status: 'SYNCED', returnInvoiceId: 'ret-1', returnNumber: 'SR-000001', reason: null, message: null, payloadHash: hash },
    });
    const answer = await again.service.syncReturns(COMPANY, USER, { batchKey: 'b5', returns: [sent] } as never);
    expect(again.returns.createSalesReturn).not.toHaveBeenCalled();
    expect(answer.returns[0]).toMatchObject({ status: 'SYNCED', returnInvoiceId: 'ret-1' });
  });

  it('refuses a line that is not on the invoice, and one already returned', async () => {
    const { service, returns } = build({ invoiceLines: [
      { id: 'line-1', itemId: 'item-1', quantity: D(5), returnedQuantity: D(5), unitName: null },
    ] });
    const answer = await service.syncReturns(COMPANY, USER, {
      batchKey: 'b6',
      returns: [posReturn({ lines: [{ itemId: 'item-1', quantity: '2' }] })],
    } as never);
    expect(returns.createSalesReturn).not.toHaveBeenCalled();
    expect(answer.returns[0]).toMatchObject({ status: 'REFUSED', reason: 'POS_RETURN_OVER_RETURNABLE' });

    const other = build({ invoiceLines: [
      { id: 'line-1', itemId: 'item-1', quantity: D(5), returnedQuantity: D(0), unitName: null },
    ] });
    const missing = await other.service.syncReturns(COMPANY, USER, {
      batchKey: 'b7',
      returns: [posReturn({ lines: [{ itemId: 'item-9', quantity: '1' }] })],
    } as never);
    expect(missing.returns[0]).toMatchObject({ status: 'REFUSED', reason: 'POS_RETURN_ITEM_NOT_ON_INVOICE' });
  });

  it('pays the cash back out of the till drawer with a payment voucher', async () => {
    const { service, cashVouchers } = build();
    await service.syncReturns(COMPANY, USER, { batchKey: 'b8', returns: [posReturn({ cashAmount: '150' })] } as never);
    expect(cashVouchers.create).toHaveBeenCalledTimes(1);
    const dto = cashVouchers.create.mock.calls[0][3] as unknown as { kind: string; cashAccountId: string; amount: string; reference: string };
    expect(dto.kind).toBe('PAYMENT');
    expect(dto.cashAccountId).toBe('cash-1');
    expect(dto.amount).toBe('150.0000');
    expect(dto.reference).toBe('POS-01-R000001:REFUND');
    expect(cashVouchers.post).toHaveBeenCalledWith(COMPANY, USER, 'pv-1');
  });

  it('posts no cash voucher when the return is booked to the customer account', async () => {
    const { service, cashVouchers } = build();
    const answer = await service.syncReturns(COMPANY, USER, {
      batchKey: 'b9',
      returns: [posReturn({ cashAmount: undefined, cardAmount: undefined })],
    } as never);
    expect(cashVouchers.create).not.toHaveBeenCalled();
    expect(answer.returns[0]).toMatchObject({ status: 'SYNCED' });
  });

  it('keeps the return held, with its credit note, when the cash cannot be paid out', async () => {
    const { service, returns } = build({ voucherError: coded('CASH_ACCOUNT_INACTIVE', 'الحساب مقفول') });
    const answer = await service.syncReturns(COMPANY, USER, { batchKey: 'b10', returns: [posReturn()] } as never);
    expect(returns.postSalesReturn).toHaveBeenCalledTimes(1);
    expect(answer.returns[0]).toMatchObject({ status: 'HELD', reason: 'POS_REFUND_VOUCHER_FAILED', returnInvoiceId: 'ret-1' });
  });

  it('finds the voucher an earlier attempt posted instead of paying twice', async () => {
    const { service, cashVouchers } = build({ earlierVoucher: { id: 'pv-old' } });
    await service.syncReturns(COMPANY, USER, { batchKey: 'b11', returns: [posReturn()] } as never);
    expect(cashVouchers.create).not.toHaveBeenCalled();
  });

  it('books a waiting return once its sale has arrived', async () => {
    const first = build({ sale: null });
    const sent = posReturn();
    const hash = (first.service as unknown as { hash: (value: string) => string }).hash(
      (first.service as unknown as { canonical: (value: unknown) => string }).canonical(sent),
    );
    // The row waits for its sale; the sale has since landed on the server.
    const again = build({
      seen: { status: 'PENDING', returnInvoiceId: null, returnNumber: null, reason: 'POS_SALE_NOT_ARRIVED', message: null, payloadHash: hash },
    });
    const answer = await again.service.syncReturns(COMPANY, USER, { batchKey: 'b12', returns: [sent] } as never);
    expect(again.returns.createSalesReturn).toHaveBeenCalledTimes(1);
    expect(answer.returns[0]).toMatchObject({ status: 'SYNCED', returnInvoiceId: 'ret-1' });
  });

  it('never rewrites a booked return when the same key arrives with other content', async () => {
    const { service, prisma } = build({
      seen: { status: 'SYNCED', returnInvoiceId: 'ret-1', returnNumber: 'SR-000001', reason: null, message: null, payloadHash: 'not-this-one' },
    });
    const answer = await service.syncReturns(COMPANY, USER, { batchKey: 'b13', returns: [posReturn()] } as never);
    expect(answer.returns[0]).toMatchObject({ status: 'REFUSED', reason: 'POS_CLIENT_KEY_REUSED', returnInvoiceId: 'ret-1' });
    // The posted credit note keeps its own row: no hash or status is written over it.
    expect(prisma.posReturn.upsert).not.toHaveBeenCalled();
  });

  it('waits out a failure that is not about the return, and refuses one that is', async () => {
    const transient = build({ createError: new Error('connection reset') });
    const waiting = await transient.service.syncReturns(COMPANY, USER, { batchKey: 'b14', returns: [posReturn()] } as never);
    expect(waiting.returns[0]).toMatchObject({ status: 'PENDING', reason: 'POS_RETURN_RETRY' });

    const business = build({ createError: coded('RETURN_EXCEEDS_SOLD', 'أكتر من اللي اتباع') });
    const refused = await business.service.syncReturns(COMPANY, USER, { batchKey: 'b15', returns: [posReturn()] } as never);
    expect(refused.returns[0]).toMatchObject({ status: 'REFUSED', reason: 'RETURN_EXCEEDS_SOLD' });
  });

  it('refuses to pay out more cash than the credit note is worth', async () => {
    const { service, cashVouchers } = build({ noteTotal: D(50) });
    const answer = await service.syncReturns(COMPANY, USER, {
      batchKey: 'b16',
      returns: [posReturn({ cashAmount: '999.99' })],
    } as never);
    expect(cashVouchers.create).not.toHaveBeenCalled();
    expect(answer.returns[0]).toMatchObject({ status: 'HELD', reason: 'POS_REFUND_EXCEEDS_RETURN', returnInvoiceId: 'ret-1' });
  });

  it('posts a draft credit note again when the till sends the return again', async () => {
    const first = build();
    const sent = posReturn();
    const hash = (first.service as unknown as { hash: (value: string) => string }).hash(
      (first.service as unknown as { canonical: (value: unknown) => string }).canonical(sent),
    );
    const again = build({
      seen: { status: 'HELD', returnInvoiceId: 'ret-1', returnNumber: 'SR-000001', reason: 'POS_RETURN_POST_FAILED', message: null, payloadHash: hash },
    });
    const answer = await again.service.syncReturns(COMPANY, USER, { batchKey: 'b17', returns: [sent] } as never);
    expect(again.returns.postSalesReturn).toHaveBeenCalledWith(COMPANY, USER, 'ret-1', true, null);
    expect(answer.returns[0]).toMatchObject({ status: 'SYNCED', returnInvoiceId: 'ret-1' });
  });

  it('keeps the other rows of a batch when one row cannot be written', async () => {
    const { service, prisma, returns } = build();
    prisma.posReturn.upsert.mockRejectedValueOnce(new Error('write failed'));
    const answer = await service.syncReturns(COMPANY, USER, {
      batchKey: 'b18',
      returns: [posReturn({ clientKey: 'POS-01-R000002' }), posReturn({ clientKey: 'POS-01-R000003' })],
    } as never);
    expect(answer.received).toBe(2);
    expect(answer.returns[0]).toMatchObject({ clientKey: 'POS-01-R000002', status: 'PENDING' });
    expect(answer.returns[1]).toMatchObject({ clientKey: 'POS-01-R000003', status: 'SYNCED' });
    expect(returns.createSalesReturn).toHaveBeenCalledTimes(2);
  });

  it('records the return batch so a machine that keeps failing is visible', async () => {
    const { service, prisma } = build();
    await service.syncReturns(COMPANY, USER, { batchKey: 'b19', returns: [posReturn()] } as never);
    expect(prisma.posSyncBatch.create).toHaveBeenCalledTimes(1);
    expect(prisma.posSyncBatch.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ received: 1, synced: 1 }) }),
    );
  });

  it('books a return on the till own day, not the day UTC makes of it', async () => {
    const { service, returns } = build();
    await service.syncReturns(COMPANY, USER, {
      batchKey: 'b20',
      // 00:30 in Cairo on the 6th is 22:30 UTC on the 5th.
      returns: [posReturn({ returnedAt: '2026-12-06T00:30:00+02:00' })],
    } as never);
    const dto = returns.createSalesReturn.mock.calls[0][3] as unknown as { returnDate: string };
    expect(dto.returnDate).toBe('2026-12-06');
  });
});
