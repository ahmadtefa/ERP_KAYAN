import { StockDocumentsService } from './stock-documents.service';

describe('stock documents and closed periods', () => {
  it('refuses to post a stock document dated inside a closed period, before any stock moves', async () => {
    const day = new Date('2025-06-10T00:00:00.000Z');
    const document = { id: 'd1', companyId: 'c1', kind: 'TRANSFER', status: 'DRAFT', voucherKind: null, documentDate: day, lines: [{ quantity: { greaterThan: () => true } }] };
    const tx = {
      stockDocument: { updateMany: jest.fn(async () => ({ count: 1 })), findFirst: jest.fn(async () => document) },
      fiscalPeriod: { findFirst: jest.fn(async () => ({ code: '2025', status: 'CLOSED' })) },
      stockMovement: { create: jest.fn() },
    };
    const prisma = {
      stockDocument: { findFirst: jest.fn(async () => document) },
      $transaction: async (fn: (t: unknown) => unknown) => fn(tx),
    };
    const service = new StockDocumentsService(prisma as never, {} as never, {} as never, {} as never, { record: jest.fn() } as never, { get: async () => ({}) } as never, {} as never, {} as never, {} as never);

    await expect(service.post('c1', 'u1', 'd1')).rejects.toMatchObject({ response: { code: 'PERIOD_CLOSED', params: { code: '2025', day: '2025-06-10' } } });
    expect(tx.stockMovement.create).not.toHaveBeenCalled();
  });
});
