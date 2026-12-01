import { StockDocumentsService } from './stock-documents.service';

const COMPANY = '11111111-1111-4111-8111-111111111111';

describe('discarding a draft someone else edited', () => {
  function makeService(current: { status: string; editVersion: number }, claimCount: number) {
    const prisma: any = {
      stockDocument: {
        findFirst: jest.fn(async () => ({ id: 'doc-1', documentNumber: 'SD-1', createdBy: 'u2', ...current })),
        updateMany: jest.fn(async () => ({ count: claimCount })),
      },
      stockTransferAction: { findFirst: jest.fn(async () => null) },
    };
    const audit = { record: jest.fn() };
    const service = new StockDocumentsService(
      prisma, {} as never, {} as never, {} as never, audit as never, {} as never, {} as never, {} as never, {} as never,
    );
    return { service, prisma, audit };
  }

  it('claims the delete on the version the deleter saw', async () => {
    const { service, prisma } = makeService({ status: 'DRAFT', editVersion: 3 }, 1);
    await service.discardDraft(COMPANY, 'u1', 'doc-1', false, 3);
    expect(prisma.stockDocument.updateMany.mock.calls[0][0].where).toMatchObject({ status: 'DRAFT', editVersion: 3 });
  });

  it('refuses with a reload message when the draft changed after it was opened', async () => {
    const { service, audit } = makeService({ status: 'DRAFT', editVersion: 4 }, 0);
    await expect(service.discardDraft(COMPANY, 'u1', 'doc-1', false, 3)).rejects.toMatchObject({
      response: { code: 'STOCKDOC_CHANGED_RELOAD' },
    });
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('keeps the old behaviour when no version is sent', async () => {
    const { service, prisma } = makeService({ status: 'DRAFT', editVersion: 4 }, 1);
    await service.discardDraft(COMPANY, 'u1', 'doc-1');
    expect(prisma.stockDocument.updateMany.mock.calls[0][0].where).not.toHaveProperty('editVersion');
  });
});
