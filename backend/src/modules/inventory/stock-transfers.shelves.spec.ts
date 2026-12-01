import { createHash } from 'crypto';

import { Prisma } from '@prisma/client';

import { StockTransfersService } from './stock-transfers.service';

const D = (value: string | number) => new Prisma.Decimal(value);
const COMPANY = '11111111-1111-4111-8111-111111111111';
const BRANCH = '22222222-2222-4222-8222-222222222222';
const FROM = '33333333-3333-4333-8333-333333333333';
const TO = '44444444-4444-4444-8444-444444444444';
const TRANSIT = '66666666-6666-4666-8666-666666666666';
const ITEM = '55555555-5555-4555-8555-555555555555';
const SHELF_A = '77777777-7777-4777-8777-777777777777';
const SHELF_B = '88888888-8888-4888-8888-888888888888';

/// Carrying the shelf with the goods.
///
/// The defect this holds shut: an item kept on shelves was dispatched without
/// naming a shelf. The transfer flipped to DISPATCHING, the draft was created,
/// and only then did the poster refuse - leaving the transfer stuck with an
/// orphan draft the operator could not see. The shelf rule now runs before
/// anything changes, and the chosen shelf travels with the document line.
describe('shelves on a warehouse transfer', () => {
  const shelves = [
    { id: SHELF_A, code: 'A-01-01', quantity: D('6') },
    { id: SHELF_B, code: 'A-01-02', quantity: D('4') },
  ];

  function transferLine(overrides: Record<string, unknown> = {}) {
    return {
      id: 'l1',
      lineNumber: 1,
      itemId: ITEM,
      requestedQuantity: D('5'),
      dispatchedQuantity: D('0'),
      receivedQuantity: D('0'),
      returnedQuantity: D('0'),
      writtenOffQuantity: D('0'),
      sourceBatchId: null,
      sourceStorageLocationId: null,
      toStorageLocationId: null,
      unitCost: D('0'),
      notes: null,
      ...overrides,
    };
  }

  function transfer(overrides: Record<string, unknown> = {}) {
    return {
      id: 't1',
      documentNumber: 'TR-2026-0001',
      status: 'APPROVED',
      version: 3,
      sourceBranchId: BRANCH,
      sourceWarehouseId: FROM,
      destinationWarehouseId: TO,
      transferDate: new Date('2026-11-20T00:00:00.000Z'),
      reason: 'replenish',
      lines: [transferLine()],
      ...overrides,
    };
  }

  function makeService(row: Record<string, unknown>, shelfRows = shelves) {
    let txCall = 0;
    const createDocument = jest.fn(async () => ({ id: 'doc-1', lines: [{ unitCost: '0.0000' }] }));
    const tx = () => ({
      $queryRaw: jest.fn(async () => []),
      stockTransfer: {
        findFirst: jest.fn(async () => ({ ...row, status: txCall === 1 ? 'APPROVED' : 'DISPATCHING' })),
        update: jest.fn(async () => ({})),
      },
      stockTransferAction: {
        // The reservation transaction looks the key up and must not find one.
        findFirst: jest.fn(async () => (txCall === 1 ? null : { id: 'a1', requestKey: 'DISPATCH:dispatch-key-1', stockDocumentId: null })),
        create: jest.fn(async () => ({})),
        update: jest.fn(async () => ({})),
      },
      stockTransferLine: {
        update: jest.fn(async () => ({})),
        updateMany: jest.fn(async () => ({ count: 1 })),
        findMany: jest.fn(async () => [{ dispatchedQuantity: D('5'), requestedQuantity: D('5') }]),
      },
      itemBatch: { findFirst: jest.fn(async () => null) },
    });
    const prisma: any = {
      $queryRaw: jest.fn(async () => shelfRows),
      $transaction: jest.fn(async (work: (client: unknown) => unknown) => { txCall += 1; return work(tx()); }),
      stockTransferAction: {
        findFirst: jest.fn(async () => (txCall === 0 ? null : { id: 'a1', requestKey: 'DISPATCH:dispatch-key-1', stockDocumentId: null })),
        findMany: jest.fn(async () => []),
        create: jest.fn(async () => ({})),
        update: jest.fn(async () => ({})),
      },
      stockDocument: { findFirst: jest.fn(async () => null) },
    };
    const documents = { create: createDocument, findOne: jest.fn(), reverse: jest.fn(), discardDraft: jest.fn() };
    const service = new StockTransfersService(
      prisma,
      documents as never,
      { record: jest.fn(async () => undefined) } as never,
      {} as never,
      {} as never,
      { get: jest.fn(async () => ({ segregationOfDuties: false })) } as never,
    );
    jest.spyOn(service, 'findOne').mockResolvedValue(row as never);
    jest.spyOn(service as never, 'notifyNextStages').mockResolvedValue(undefined as never);
    jest.spyOn(service as never, 'transitWarehouse').mockResolvedValue({ id: TRANSIT } as never);
    jest.spyOn(service as never, 'postIfDraft').mockResolvedValue(undefined as never);
    jest.spyOn(service as never, 'auditInTx').mockResolvedValue(undefined as never);
    return { service, prisma, documents, createDocument };
  }

  it('refuses a shelf-less dispatch before the transfer changes or a draft exists', async () => {
    const { service, prisma, createDocument } = makeService(transfer());

    await expect(service.dispatch(COMPANY, 'u1', 't1', 'dispatch-key-1')).rejects.toMatchObject({ response: { code: 'STOCKXFER_SHELF_REQUIRED' } });

    expect(createDocument).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('refuses a dispatch whose chosen shelf cannot cover the quantity', async () => {
    const { service, createDocument } = makeService(
      transfer({ lines: [transferLine({ sourceStorageLocationId: SHELF_A, requestedQuantity: D('9') })] }),
    );

    await expect(service.dispatch(COMPANY, 'u1', 't1', 'dispatch-key-1')).rejects.toMatchObject({ response: { code: 'STOCKXFER_SHELF_SHORT' } });
    expect(createDocument).not.toHaveBeenCalled();
  });

  it('carries the source shelf onto the dispatch document line', async () => {
    const { service, createDocument } = makeService(
      transfer({ lines: [transferLine({ sourceStorageLocationId: SHELF_A })] }),
    );

    await service.dispatch(COMPANY, 'u1', 't1', 'dispatch-key-1');

    const dto = createDocument.mock.calls[0] as unknown as [string, string, string, { lines: Array<Record<string, unknown>> }];
    expect(dto[3].lines[0]).toMatchObject({ itemId: ITEM, storageLocationId: SHELF_A });
  });

  it('accepts a put-away shelf that holds no stock yet', async () => {
    // A destination shelf is where the goods will land; it need not hold
    // anything. Requiring stock there would make every first receipt fail.
    const { service } = makeService(transfer({ lines: [transferLine({ toStorageLocationId: SHELF_B })] }));
    await expect((service as any).assertTransferShelf({
      side: 'destination', documentNumber: 'TR-2026-0001', companyId: COMPANY,
      warehouseId: TO, lines: [{ line: transferLine({ toStorageLocationId: SHELF_B }), quantity: D('5') }],
    })).resolves.toBeUndefined();
  });

  it('refuses a shelf-less receipt when the destination already stores the item on shelves', async () => {
    const { service } = makeService(transfer({ lines: [transferLine({ toStorageLocationId: null })] }));
    await expect((service as any).assertTransferShelf({
      side: 'destination', documentNumber: 'TR-2026-0001', companyId: COMPANY,
      warehouseId: TO, lines: [{ line: transferLine({ toStorageLocationId: null }), quantity: D('5') }],
    })).rejects.toMatchObject({ response: { code: 'STOCKXFER_SHELF_REQUIRED' } });
  });
});

/// The put-away shelf on the receipt document (review 476, point 1).
///
/// The defect this holds shut: receive() passed the destination shelf in the
/// document line's source-shelf field. A transfer document checks that field
/// against the TRANSIT warehouse, so every receipt that named a put-away
/// shelf was refused STOCK_DOC_LOCATION_INVALID and the transfer stayed
/// RECEIVING with its action reserved and no document - and the shelf rule
/// itself requires a shelf exactly when the item is shelf-stocked at the
/// destination, so the common case had no way through.
describe('the put-away shelf on the receipt document', () => {
  const receiptLines = [{ lineId: 'l1', quantity: '5' }];
  const receiptHash = createHash('sha256').update(JSON.stringify({ lines: receiptLines })).digest('hex');
  function receiveService(row: Record<string, unknown>, shelfRows: Array<Record<string, unknown>> = []) {
    const createDocument = jest.fn(async () => ({ id: 'doc-1', lines: [{ unitCost: '0.0000' }] }));
    const tx = () => ({
      $queryRaw: jest.fn(async () => []),
      stockTransfer: {
        findFirst: jest.fn(async () => ({ ...row, status: 'RECEIVING' })),
        update: jest.fn(async () => ({})),
      },
      stockTransferAction: {
        findFirst: jest.fn(async () => ({ id: 'a1', requestKey: 'RECEIVE:receive-key-1', requestHash: receiptHash, stockDocumentId: null })),
        create: jest.fn(async () => ({})),
        update: jest.fn(async () => ({})),
      },
      stockTransferLine: {
        update: jest.fn(async () => ({})),
        findMany: jest.fn(async () => [{ dispatchedQuantity: D('5'), requestedQuantity: D('5'), receivedQuantity: D('5'), returnedQuantity: D('0'), writtenOffQuantity: D('0') }]),
      },
    });
    const prisma: any = {
      $queryRaw: jest.fn(async () => shelfRows),
      $transaction: jest.fn(async (work: (client: unknown) => unknown) => work(tx())),
      stockTransferAction: {
        findFirst: jest.fn(async () => ({ id: 'a1', requestKey: 'RECEIVE:receive-key-1', requestHash: receiptHash, stockDocumentId: null })),
        findMany: jest.fn(async () => []),
      },
      stockDocument: { findFirst: jest.fn(async () => null) },
    };
    const documents = { create: createDocument, findOne: jest.fn(), reverse: jest.fn(), discardDraft: jest.fn() };
    const service = new StockTransfersService(
      prisma,
      documents as never,
      { record: jest.fn(async () => undefined) } as never,
      {} as never,
      {} as never,
      { get: jest.fn(async () => ({ segregationOfDuties: false })) } as never,
    );
    jest.spyOn(service, 'findOne').mockResolvedValue(row as never);
    jest.spyOn(service as never, 'notifyNextStages').mockResolvedValue(undefined as never);
    jest.spyOn(service as never, 'transitWarehouse').mockResolvedValue({ id: TRANSIT } as never);
    jest.spyOn(service as never, 'postIfDraft').mockResolvedValue(undefined as never);
    jest.spyOn(service as never, 'auditInTx').mockResolvedValue(undefined as never);
    return { service, createDocument };
  }

  it('carries the destination shelf as the receiving location, not in the source-shelf field', async () => {
    const { service, createDocument } = receiveService(
      {
        id: 't1',
        documentNumber: 'TR-2026-0001',
        status: 'DISPATCHED',
        version: 4,
        sourceBranchId: BRANCH,
        destinationBranchId: BRANCH,
        sourceWarehouseId: FROM,
        destinationWarehouseId: TO,
        transferDate: new Date('2026-11-20T00:00:00.000Z'),
        reason: 'replenish',
        lines: [{
          id: 'l1',
          lineNumber: 1,
          itemId: ITEM,
          requestedQuantity: D('5'),
          dispatchedQuantity: D('5'),
          receivedQuantity: D('0'),
          returnedQuantity: D('0'),
          writtenOffQuantity: D('0'),
          sourceBatchId: null,
          transitBatchId: null,
          sourceStorageLocationId: SHELF_A,
          toStorageLocationId: SHELF_B,
          unitCost: D('0'),
          notes: null,
        }],
      },
      // The destination already keeps this item on shelves: the case where
      // assertTransferShelf insists a put-away shelf is named.
      [{ id: SHELF_B, code: 'B-01-01', quantity: D('3') }],
    );

    await service.receive(COMPANY, 'u1', 't1', 'receive-key-1', receiptLines);

    const dto = createDocument.mock.calls[0] as unknown as [string, string, string, { fromWarehouseId: string; toWarehouseId: string; lines: Array<Record<string, unknown>> }];
    expect(dto[3].fromWarehouseId).toBe(TRANSIT);
    expect(dto[3].toWarehouseId).toBe(TO);
    expect(dto[3].lines[0]).toMatchObject({ itemId: ITEM, toStorageLocationId: SHELF_B });
    expect(dto[3].lines[0].storageLocationId).toBeUndefined();
  });
});
