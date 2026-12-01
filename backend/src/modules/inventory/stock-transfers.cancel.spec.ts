import { StockTransfersService } from './stock-transfers.service';

/// The exit paths of a stuck transfer. The document DTO lowercases its status,
/// so the reversal loop must read 'posted', 'draft' and 'reversed' - before
/// this, the uppercase comparisons matched nothing and every cancellation of a
/// moved transfer died on STOCKXFER_MOVEMENT_NOT_REVERSIBLE.
function build(row: Record<string, unknown>, actions: unknown[], documentsByStatus: Record<string, unknown>, orphans: Record<string, unknown> = {}) {
  const lineUpdateMany = jest.fn(async () => ({ count: 1 }));
  const prisma: Record<string, unknown> = {
    stockTransferAction: {
      findFirst: jest.fn(async () => null),
      findMany: jest.fn(async () => actions),
      create: jest.fn(async () => ({})),
      update: jest.fn(async () => ({})),
    },
    stockDocument: {
      // The orphan lookup by deterministic document key.
      findFirst: jest.fn(async ({ where }: { where: { idempotencyKey: string } }) => orphans[where.idempotencyKey] ?? null),
    },
    $transaction: jest.fn(async (work: (client: unknown) => unknown) =>
      work({
        $queryRaw: jest.fn(async () => []),
        stockTransfer: { findFirst: jest.fn(async () => ({ id: 't1', status: row.status, version: 3 })), update: jest.fn(async () => ({})) },
        stockTransferLine: { updateMany: lineUpdateMany },
        stockTransferAction: { findFirst: jest.fn(async () => null), create: jest.fn(async () => ({})) },
      }),
    ),
  };
  const documents = {
    findOne: jest.fn(async (_c: string, id: string) => documentsByStatus[id]),
    reverse: jest.fn(async () => ({ status: 'reversed' })),
    discardDraft: jest.fn(async () => ({ discarded: true })),
  };
  const service = new StockTransfersService(
    prisma as never,
    documents as never,
    { record: jest.fn(async () => undefined) } as never,
    {} as never,
    {} as never,
    { get: jest.fn(async () => ({ segregationOfDuties: true })) } as never,
  );
  jest.spyOn(service, 'findOne').mockResolvedValue({ id: 't1', version: 3, ...row } as never);
  jest.spyOn(service as never, 'transition').mockResolvedValue({ id: 't1', status: 'CANCELLED' } as never);
  jest.spyOn(service as never, 'notifyNextStages').mockResolvedValue(undefined as never);
  return { service, prisma, documents, lineUpdateMany };
}

describe('cancelling a transfer', () => {
  it('cancels an approved-but-undispatched transfer like a draft, touching no documents', async () => {
    const { service, prisma, documents } = build({ status: 'APPROVED' }, [], {});
    await service.cancel('c1', 'u1', 't1', 'cancel-key-1');
    expect(documents.findOne).not.toHaveBeenCalled();
    expect((prisma as { $transaction: jest.Mock }).$transaction).not.toHaveBeenCalled();
    expect(service.cancel).toBeTruthy();
  });

  it('reverses a posted dispatch document reported with the DTO lower-case status', async () => {
    const actions = [{ id: 'a1', action: 'DISPATCH', stockDocumentId: 'doc-1', createdAt: new Date('2026-11-20T10:00:00Z') }];
    const { service, documents } = build({ status: 'DISPATCHING' }, actions, { 'doc-1': { status: 'posted' } });
    await service.cancel('c1', 'u1', 't1', 'cancel-key-1');
    expect(documents.reverse).toHaveBeenCalledWith('c1', 'u1', 'doc-1', true, null, true);
    expect(documents.discardDraft).not.toHaveBeenCalled();
  });

  it('discards the unposted draft of an interrupted attempt instead of dying on it', async () => {
    const actions = [{ id: 'a2', action: 'RECEIVE', stockDocumentId: 'doc-2', createdAt: new Date('2026-11-20T11:00:00Z') }];
    const { service, documents } = build({ status: 'RECEIVING' }, actions, { 'doc-2': { status: 'draft' } });
    await service.cancel('c1', 'u1', 't1', 'cancel-key-1');
    expect(documents.discardDraft).toHaveBeenCalledWith('c1', 'u1', 'doc-2', true);
    expect(documents.reverse).not.toHaveBeenCalled();
  });

  it('skips a document already reversed and cancels', async () => {
    const actions = [{ id: 'a3', action: 'DISPATCH', stockDocumentId: 'doc-3', createdAt: new Date('2026-11-20T12:00:00Z') }];
    const { service, documents } = build({ status: 'SETTLING' }, actions, { 'doc-3': { status: 'reversed' } });
    await service.cancel('c1', 'u1', 't1', 'cancel-key-1');
    expect(documents.reverse).not.toHaveBeenCalled();
    expect(documents.discardDraft).not.toHaveBeenCalled();
  });

  it('reverses the posted movement an interrupted stage never linked, instead of skipping it', async () => {
    // The dispatch posted its document and then died before linking it: the
    // reservation carries no stockDocumentId. The document is found by its
    // deterministic key, linked to the reservation, and reversed - skipping
    // it was what stranded goods in transit with every counter reading zero.
    const actions = [{ id: 'a9', action: 'DISPATCH', requestKey: 'DISPATCH:dispatch-key-9', stockDocumentId: null, createdAt: new Date('2026-11-20T13:00:00Z') }];
    const { createHash } = jest.requireActual<typeof import('node:crypto')>('node:crypto');
    const docKey = `transfer:t1:dispatch:${createHash('sha256').update('dispatch-key-9').digest('hex').slice(0, 24)}`;
    const { service, prisma, documents } = build(
      { status: 'DISPATCHING' },
      actions,
      { 'doc-9': { status: 'posted' } },
      { [docKey]: { id: 'doc-9' } },
    );
    await service.cancel('c1', 'u1', 't1', 'cancel-key-1');
    expect(documents.reverse).toHaveBeenCalledWith('c1', 'u1', 'doc-9', true, null, true);
    expect((prisma as { stockTransferAction: { update: jest.Mock } }).stockTransferAction.update)
      .toHaveBeenCalledWith({ where: { id: 'a9' }, data: { stockDocumentId: 'doc-9' } });
  });

  it('zeroes the line counters with the cancellation so the report shows nothing in transit', async () => {
    const actions = [{ id: 'a1', action: 'DISPATCH', requestKey: 'DISPATCH:k', stockDocumentId: 'doc-1', createdAt: new Date('2026-11-20T10:00:00Z') }];
    const { service, lineUpdateMany } = build({ status: 'DISPATCHING' }, actions, { 'doc-1': { status: 'posted' } });
    await service.cancel('c1', 'u1', 't1', 'cancel-key-1');
    expect(lineUpdateMany).toHaveBeenCalledWith({
      where: { transferId: 't1' },
      data: {
        dispatchedQuantity: 0, receivedQuantity: 0, returnedQuantity: 0,
        writtenOffQuantity: 0, reportedShortage: 0, reportedDamage: 0,
      },
    });
  });

  it('still refuses to cancel a settlement that is waiting on its write-off approval', async () => {
    const { service } = build({ status: 'SETTLEMENT_PENDING' }, [], {});
    await expect(service.cancel('c1', 'u1', 't1', 'cancel-key-1')).rejects.toMatchObject({ response: { code: 'STOCKXFER_CANCEL_PENDING_WRITEOFF' } });
  });
});
