import { StockDocumentsService } from './stock-documents.service';

/// The create route takes its body as plain JSON with no DTO pipe: a number
/// where text belongs, or an attachment name past the database column width,
/// must come back as a clear refusal, never a 500 or a raw database error.
describe('stock document text fields at create', () => {
  const service = new StockDocumentsService(
    {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never,
  );
  const base = {
    kind: 'TRANSFER',
    branchId: 'b1',
    fromWarehouseId: 'w1',
    toWarehouseId: 'w2',
    documentDate: '2026-12-01',
    lines: [{ itemId: 'i1', quantity: 1 }],
  };

  it('refuses a non-string reason with a coded message', async () => {
    await expect(
      service.create('c1', 'b1', 'u1', { ...base, reason: 123 } as never),
    ).rejects.toMatchObject({ response: { code: 'STOCKDOC_TEXT_FIELD_INVALID' } });
  });

  it('refuses non-string notes with a coded message', async () => {
    await expect(
      service.create('c1', 'b1', 'u1', { ...base, notes: ['a'] } as never),
    ).rejects.toMatchObject({ response: { code: 'STOCKDOC_TEXT_FIELD_INVALID' } });
  });

  it('refuses an attachment name past the column width', async () => {
    await expect(
      service.create('c1', 'b1', 'u1', { ...base, attachmentName: 'n'.repeat(121) } as never),
    ).rejects.toMatchObject({ response: { code: 'STOCKDOC_ATTACHMENT_NAME_TOO_LONG' } });
  });

  it('refuses an attachment path past the column width', async () => {
    await expect(
      service.create('c1', 'b1', 'u1', { ...base, attachmentPath: 'p'.repeat(241) } as never),
    ).rejects.toMatchObject({ response: { code: 'STOCKDOC_ATTACHMENT_PATH_TOO_LONG' } });
  });
});
