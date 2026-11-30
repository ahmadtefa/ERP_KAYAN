import { createHash } from 'crypto';
import { Prisma } from '@prisma/client';

import { StockTransfersService } from './stock-transfers.service';

/// A settle retry carries a fresh idempotency key but the same quantities. The
/// reservation is recovered by its hash - and the return and write-off
/// documents must be keyed by that recovered reservation, or the retry posts a
/// second document for the same goods and the shared transit stock drops twice.
const D = (v: string) => new Prisma.Decimal(v);
const docKey = (id: string, kind: string, requestKey: string) =>
  `transfer:${id}:${kind}:${createHash('sha256').update(requestKey).digest('hex').slice(0, 24)}`;
const linesHash = () => createHash('sha256').update(JSON.stringify(settleLines)).digest('hex');

const line = {
  id: 'l1',
  itemId: 'i1',
  requestedQuantity: D('5'),
  dispatchedQuantity: D('5'),
  receivedQuantity: D('3'),
  returnedQuantity: D('0'),
  writtenOffQuantity: D('0'),
  transitBatchId: null,
  unitCost: D('4.25'),
  notes: null,
};
const settleLines = [{ lineId: 'l1', returnedQuantity: '2', reason: '' }];

function build(opts: { status: string; reservation: { id: string; requestKey: string; requestHash: string } | null }) {
  const prisma: any = {
    stockTransferAction: {
      findFirst: jest.fn(async () => null),
      findMany: jest.fn(async () => (opts.reservation ? [opts.reservation] : [])),
      create: jest.fn(async () => ({})),
      update: jest.fn(async () => ({})),
    },
    stockTransfer: {
      findFirst: jest.fn(async () => ({ id: 't1', status: opts.status === 'SETTLING' ? 'DISPATCHED' : opts.status, version: 3 })),
      update: jest.fn(async () => ({})),
    },
    stockTransferLine: {
      update: jest.fn(async () => ({})),
      findMany: jest.fn(async () => [{ ...line, receivedQuantity: D('3'), returnedQuantity: D('2') }]),
    },
  };
  // The same tx mock serves both transactions: the reservation transaction
  // first (status still DISPATCHED), then the completion one (SETTLING).
  let transferReads = 0;
  const tx = {
    $queryRaw: jest.fn(async () => []),
    stockTransferAction: {
      findFirst: jest.fn(async () => opts.reservation ?? { id: 'a-new', requestHash: linesHash() }),
      create: jest.fn(async () => ({})),
      update: jest.fn(async () => ({})),
    },
    stockTransfer: {
      findFirst: jest.fn(async () => ({ id: 't1', status: transferReads++ === 0 ? opts.status : 'SETTLING' })),
      update: jest.fn(async () => ({})),
    },
    stockTransferLine: prisma.stockTransferLine,
  };
  prisma.$transaction = jest.fn(async (work: (client: unknown) => unknown) => work(tx));
  const documents = {
    create: jest.fn(async (..._args: unknown[]) => ({ id: 'doc-r', status: 'DRAFT' })),
  };
  const service = new StockTransfersService(
    prisma as never,
    documents as never,
    { record: jest.fn(async () => undefined) } as never,
    { /* notifications */ } as never,
    {} as never,
    { get: jest.fn(async () => ({ segregationOfDuties: true })) } as never,
  );
  const transferRow = {
    id: 't1',
    status: opts.reservation ? 'SETTLING' : opts.status,
    sourceBranchId: 'b1',
    sourceWarehouseId: 'w1',
    destinationWarehouseId: 'w2',
    transferDate: new Date('2026-11-20T00:00:00Z'),
    documentNumber: 'TR-1',
    reason: null,
    version: 3,
    lines: [line],
  };
  jest.spyOn(service, 'findOne').mockResolvedValue(transferRow as never);
  jest.spyOn(service as never, 'transitWarehouse').mockResolvedValue({ id: 'transit' } as never);
  jest.spyOn(service as never, 'postIfDraft').mockResolvedValue(undefined as never);
  jest.spyOn(service as never, 'notifyNextStages').mockResolvedValue(undefined as never);
  return { service, prisma, documents, tx };
}

describe('settle idempotency across a retry with a fresh key', () => {
  it('keys the return document by the recovered reservation, not the retry key', async () => {
    const reservation = { id: 'a1', requestKey: 'SETTLE:old-key-1', requestHash: '' };
    const { service, documents } = build({ status: 'SETTLING', reservation });
    // The reservation's hash must match what this attempt computes.
    reservation.requestHash = (service as never as { hash: (v: unknown) => string }).hash(settleLines);
    await service.settle('c1', 'u1', 't1', 'new-key-1', settleLines as never);
    expect(documents.create).toHaveBeenCalledTimes(1);
    expect(documents.create.mock.calls[0][5] as unknown).toEqual({ idempotencyKey: docKey('t1', 'return', 'SETTLE:old-key-1') });
  });

  it('keys the documents by the fresh reservation on a first attempt', async () => {
    const { service, documents } = build({ status: 'DISPATCHED', reservation: null });
    await service.settle('c1', 'u1', 't1', 'fresh-key-1', settleLines as never);
    expect(documents.create).toHaveBeenCalledTimes(1);
    expect(documents.create.mock.calls[0][5] as unknown).toEqual({ idempotencyKey: docKey('t1', 'return', 'SETTLE:fresh-key-1') });
  });
});
