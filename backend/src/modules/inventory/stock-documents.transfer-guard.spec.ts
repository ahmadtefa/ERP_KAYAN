import { StockDocumentsService } from './stock-documents.service';

const COMPANY = '11111111-1111-4111-8111-111111111111';

/// A transfer's document belongs to the transfer.
///
/// Reversing or discarding it from the documents screen left the transfer's
/// status and counters telling a story the stock no longer matched, and a
/// deleted settlement write-off parked the transfer in SETTLEMENT_PENDING for
/// good. The transfer's own cancel is the one path allowed through.
describe('a document a transfer created', () => {
  function makeService(document: Record<string, unknown>, transferAction: Record<string, unknown> | null) {
    const prisma: any = {
      stockDocument: { findFirst: jest.fn(async () => document), update: jest.fn(async () => ({})) },
      stockTransferAction: { findFirst: jest.fn(async () => transferAction) },
    };
    const service = new StockDocumentsService(
      prisma, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never,
    );
    return { service, prisma };
  }

  const managed = { transfer: { documentNumber: 'TR-2026-0001' } };

  it('refuses a direct reversal and says where to undo it', async () => {
    const { service, prisma } = makeService({ id: 'doc-1', status: 'POSTED', kind: 'TRANSFER', lines: [] }, managed);

    await expect(service.reverse(COMPANY, 'u1', 'doc-1')).rejects.toMatchObject({
      response: { code: 'STOCK_DOC_TRANSFER_MANAGED' },
    });
    expect(prisma.stockDocument.update).not.toHaveBeenCalled();
  });

  it('refuses discarding a transfer draft from the documents screen', async () => {
    const { service } = makeService({ id: 'doc-2', status: 'DRAFT', documentNumber: 'SD-0002' }, managed);

    await expect(service.discardDraft(COMPANY, 'u1', 'doc-2')).rejects.toMatchObject({
      response: { code: 'STOCK_DOC_TRANSFER_MANAGED' },
    });
  });

  it('lets the transfer cancel through, which reverses on purpose', async () => {
    // The cancel path passes fromTransferCancel: the document here is not
    // posted, so the reversal stops on its own rule - proving the guard was
    // stepped over rather than the whole call refused.
    const { service } = makeService({ id: 'doc-1', status: 'DRAFT', kind: 'TRANSFER', lines: [] }, managed);

    await expect(service.reverse(COMPANY, 'u1', 'doc-1', true, null, true)).rejects.toMatchObject({
      response: { code: 'STOCK_DOCUMENTS_REVERSE_E144' },
    });
  });

  it('leaves an ordinary document alone', async () => {
    const { service } = makeService({ id: 'doc-3', status: 'DRAFT', kind: 'ADJUSTMENT', lines: [] }, null);

    await expect(service.reverse(COMPANY, 'u1', 'doc-3')).rejects.toMatchObject({
      response: { code: 'STOCK_DOCUMENTS_REVERSE_E144' },
    });
  });
});
