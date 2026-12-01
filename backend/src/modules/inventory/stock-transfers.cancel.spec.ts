import { Prisma } from '@prisma/client';
import { StockTransfersService } from './stock-transfers.service';

/// The exit paths of a stuck transfer. The document DTO lowercases its status,
/// so the reversal loop must read 'posted', 'draft' and 'reversed' - before
/// this, the uppercase comparisons matched nothing and every cancellation of a
/// moved transfer died on STOCKXFER_MOVEMENT_NOT_REVERSIBLE.
function build(row: Record<string, unknown>, actions: unknown[], documentsByStatus: Record<string, unknown>, orphans: Record<string, unknown> = {}) {
  const lineUpdateMany = jest.fn(async () => ({ count: 1 }));
  const claim = jest.fn(async () => ({ count: 1 }));
  const prisma: Record<string, unknown> = {
    // The claim that puts the transfer in CANCELLING before the first reversal.
    stockTransfer: { updateMany: claim },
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
        // Inside the final transaction the row is the one this cancellation
        // claimed: CANCELLING.
        stockTransfer: { findFirst: jest.fn(async () => ({ id: 't1', status: 'CANCELLING', version: 4 })), update: jest.fn(async () => ({})) },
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
  return { service, prisma, documents, lineUpdateMany, claim };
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

  it('claims the transfer as CANCELLING before the first reversal, so a receipt is refused meanwhile', async () => {
    const actions = [{ id: 'a4', action: 'DISPATCH', stockDocumentId: 'doc-4', createdAt: new Date('2026-11-20T10:00:00Z') }];
    const { service, claim, documents } = build({ status: 'DISPATCHED' }, actions, { 'doc-4': { status: 'posted' } });
    await service.cancel('c1', 'u1', 't1', 'cancel-key-1');
    expect(claim).toHaveBeenCalledWith({
      where: { id: 't1', companyId: 'c1', status: 'DISPATCHED', version: 3 },
      data: { status: 'CANCELLING', version: { increment: 1 } },
    });
    // The claim is written before anything is reversed.
    expect(claim.mock.invocationCallOrder[0]).toBeLessThan(documents.reverse.mock.invocationCallOrder[0]);
  });

  it('refuses to start when the claim finds the transfer already changed', async () => {
    const actions = [{ id: 'a5', action: 'DISPATCH', stockDocumentId: 'doc-5', createdAt: new Date('2026-11-20T10:00:00Z') }];
    const { service, claim, documents } = build({ status: 'DISPATCHED' }, actions, { 'doc-5': { status: 'posted' } });
    claim.mockResolvedValueOnce({ count: 0 });
    await expect(service.cancel('c1', 'u1', 't1', 'cancel-key-1')).rejects.toMatchObject({
      response: { code: 'TRANSFER_CHANGED_RELOAD' },
    });
    expect(documents.reverse).not.toHaveBeenCalled();
  });

  it('resumes a cancellation that stopped midway without claiming it twice', async () => {
    const actions = [{ id: 'a6', action: 'DISPATCH', stockDocumentId: 'doc-6', createdAt: new Date('2026-11-20T10:00:00Z') }];
    const { service, claim, documents } = build({ status: 'CANCELLING' }, actions, { 'doc-6': { status: 'posted' } });
    await service.cancel('c1', 'u1', 't1', 'cancel-key-1');
    expect(claim).not.toHaveBeenCalled();
    expect(documents.reverse).toHaveBeenCalledWith('c1', 'u1', 'doc-6', true, null, true);
  });

  it('refuses a receipt attempted while the transfer is claimed CANCELLING', async () => {
    // The cancel claims the row before reversing. The receipt re-reads the row
    // inside its own locked transaction and may only start from the dispatched
    // states, so a receipt arriving during the cancellation is refused instead
    // of posting a movement the reversal loop would never undo.
    const line = {
      id: 'l1', itemId: 'i1', lineNumber: 1,
      requestedQuantity: new Prisma.Decimal(5), dispatchedQuantity: new Prisma.Decimal(5),
      receivedQuantity: new Prisma.Decimal(0), returnedQuantity: new Prisma.Decimal(0), writtenOffQuantity: new Prisma.Decimal(0),
      sourceBatchId: null, transitBatchId: null, sourceStorageLocationId: null, toStorageLocationId: null,
      unitName: null, unitCost: new Prisma.Decimal(10), notes: null,
    };
    const { service } = build({ status: 'CANCELLING', lines: [line] }, [], {});
    jest.spyOn(service as never, 'assertTransferShelf').mockResolvedValue(undefined as never);
    await expect(service.receive('c1', 'u1', 't1', 'receive-key-1', undefined as never)).rejects.toMatchObject({
      response: { code: 'STOCKXFER_RECEIVE_STAGE' },
    });
  });

  it('reports a midway-stopped cancellation as REVIEW with what was already reversed', async () => {
    // The reversal rows committed before the interruption name the documents
    // that were undone; a lost-response read lists them instead of counting.
    const reversedAt = new Date('2026-11-20T14:00:00Z');
    const actions = [{ id: 'a8', action: 'REVERSAL', requestKey: 'REVERSE:doc-8', stockDocumentId: 'doc-8', createdAt: reversedAt }];
    const { service } = build({ status: 'CANCELLING' }, actions, {});
    const proof = await service.actionOutcomes('c1', 't1', 'cancel-key-8', 'cancel');
    expect(proof.state).toBe('REVIEW');
    expect(proof.partialReversals).toEqual([{ stockDocumentId: 'doc-8', recordedAt: reversedAt }]);
    expect(proof.transfer.status).toBe('CANCELLING');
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
