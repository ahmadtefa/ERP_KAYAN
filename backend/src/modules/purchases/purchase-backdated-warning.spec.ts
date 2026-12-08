import { Prisma } from '@prisma/client';

import { PurchaseInvoicesService } from './purchase-invoices.service';

/// The backdated-purchase warning.
///
/// Nothing in the posting path re-costs an earlier movement: the sales line
/// keeps the cost frozen on it and the posted entry is never rewritten. What
/// this warning adds is the sentence the person posting needs to read, and
/// these tests pin both halves: it appears when stock moved after the invoice
/// date, it stays quiet when nothing did, and it never invents a figure.
describe('purchase invoice dated before stock that already moved', () => {
  const invoiceId = '11111111-1111-4111-8111-111111111111';
  const companyId = '22222222-2222-4222-8222-222222222222';

  const serviceWith = (options: {
    invoiceDate?: Date | null;
    itemIds?: Array<string | null>;
    laterItems?: number;
    latest?: Date | null;
  }) => {
    const queryRaw = jest.fn().mockResolvedValue([
      { items: options.laterItems ?? 0, latest: options.latest ?? null },
    ]);
    const prisma = {
      purchaseInvoice: {
        findFirst: jest
          .fn()
          .mockResolvedValue(
            options.invoiceDate === null
              ? null
              : { invoiceDate: options.invoiceDate ?? new Date('2026-11-20'), invoiceNumber: 'PI-000010' },
          ),
      },
      purchaseInvoiceLine: {
        findMany: jest
          .fn()
          .mockResolvedValue((options.itemIds ?? []).map((itemId) => ({ itemId }))),
      },
      $queryRaw: queryRaw,
    };
    const service = new PurchaseInvoicesService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    return { service, prisma, queryRaw };
  };

  const warningOf = (service: PurchaseInvoicesService) =>
    (service as unknown as {
      backdatedWarning(company: string, id: string): Promise<{
        code: string;
        params: Record<string, string>;
        message: string;
        messageAr: string;
      } | null>;
    }).backdatedWarning(companyId, invoiceId);

  it('says nothing when no stock moved after the invoice date', async () => {
    const { service } = serviceWith({ itemIds: ['item-1'], laterItems: 0 });
    await expect(warningOf(service)).resolves.toBeNull();
  });

  it('says nothing when the invoice has no stocked item', async () => {
    const { service, queryRaw } = serviceWith({ itemIds: [null], laterItems: 2 });
    await expect(warningOf(service)).resolves.toBeNull();
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it('names how many items are affected and the latest movement', async () => {
    const { service } = serviceWith({
      itemIds: ['item-1', 'item-2', 'item-1'],
      laterItems: 2,
      latest: new Date('2026-12-05'),
    });
    const warning = await warningOf(service);
    expect(warning?.code).toBe('PURCHASE_BACKDATED');
    expect(warning?.params).toEqual({ items: '2', date: '2026-11-20', latest: '2026-12-05' });
    // The sentence the reader needs: the new cost starts here, nothing earlier moves.
    expect(warning?.messageAr).toContain('التكلفة الجديدة تسري من الترحيل');
    expect(warning?.messageAr).toContain('مفيش أي إعادة تقييم لحركة قديمة');
    expect(warning?.message).toContain('nothing already posted is re-costed');
    expect(warning?.message).toContain('explicit adjusting entry');
  });

  it('asks the database only about this company, these items, later dates, and other documents', async () => {
    const { service, queryRaw } = serviceWith({
      itemIds: ['item-1', 'item-2'],
      laterItems: 1,
      latest: new Date('2026-12-01'),
    });
    await warningOf(service);
    const query = queryRaw.mock.calls[0][0] as Prisma.Sql;
    expect(query.sql).toContain('m."companyId" = ?::uuid');
    expect(query.sql).toContain('m."itemId" = ANY(?::uuid[])');
    expect(query.sql).toContain('m."movementDate" > ?::date');
    // Its own receipt is not "stock that moved after the invoice date".
    expect(query.sql).toContain('NOT (m."referenceType" = \'PURCHASE_INVOICE\' AND m."referenceId" = ?::uuid)');
    expect(query.values).toContain(companyId);
    expect(query.values).toContain(invoiceId);
    expect(query.values).toContainEqual(['item-1', 'item-2']);
    expect(query.values).toContainEqual(new Date('2026-11-20'));
  });
});
