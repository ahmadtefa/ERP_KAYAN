import { QuotationsService } from './quotations.service';

describe('quotation issuance snapshot isolation', () => {
  function fixture() {
    const quotation = {
      id:'q1', quotationNumber:'Q1', status:'DRAFT', contentSnapshot:null,
      snapshotAt:null, issuedAt:null, acceptedAt:null, rejectedAt:null, showTaxId:true,
    };
    let inside = false;
    let locked = false;
    const tx = {
      quotation: {
        updateMany: jest.fn(async () => { locked = true; return {count:1}; }),
        findFirst: jest.fn(async () => quotation),
        update: jest.fn(async () => ({})),
      },
      quotationEvent: { create: jest.fn(async () => ({})) },
    };
    const prisma = {
      quotation: { findFirst: jest.fn(async () => quotation), findMany: jest.fn(async () => []) },
      $transaction: jest.fn(async (work: (arg: typeof tx) => Promise<unknown>) => {
        inside = true;
        try { return await work(tx); } finally { inside = false; }
      }),
    };
    const audit = { record: jest.fn(), recordRequired: jest.fn(async () => {}) };
    const service = new QuotationsService(prisma as never, {} as never, {} as never, {} as never, audit as never);
    jest.spyOn(service as any,'snapshotContent').mockImplementation(async () => {
      expect(inside).toBe(true);
      expect(locked).toBe(true);
      return {showTaxId:true};
    });
    jest.spyOn(service,'findOne').mockResolvedValue({id:'q1'} as never);
    return {service,tx,audit};
  }

  it.each(['send','accept','reject'] as const)('%s snapshots only after locking the draft in the transaction', async operation => {
    const {service,tx,audit} = fixture();
    await service[operation]('co','user','q1');
    expect(tx.quotation.findFirst).toHaveBeenCalled();
    expect(audit.recordRequired).toHaveBeenCalledWith(expect.objectContaining({entity:'quotations'}),tx);
  });

  it.each([
    ['ACCEPTED','This quotation is already accepted'],
    ['REJECTED','This quotation is already rejected'],
    ['CONVERTED','A converted quotation can no longer change status'],
  ] as const)('reports the existing %s status when a decision cannot be claimed', async (status,message) => {
    const {service,tx} = fixture();
    tx.quotation.updateMany.mockResolvedValue({count:0});
    tx.quotation.findFirst.mockResolvedValue({status} as never);

    await expect(service.accept('co','user','q1')).rejects.toThrow(message);
  });
});

describe('a lapsed quotation cannot be accepted', () => {
  it('sweeps overdue SENT quotations to EXPIRED before the decision is claimed', async () => {
    const order: string[] = [];
    const tx = {
      quotation: { updateMany: jest.fn(async () => ({ count: 0 })), findFirst: jest.fn(async () => ({ status: 'EXPIRED' })) },
      quotationEvent: { create: jest.fn() },
    };
    const prisma = {
      quotation: { findMany: jest.fn(async () => { order.push('sweep'); return []; }) },
      $transaction: jest.fn(async (work: (arg: typeof tx) => Promise<unknown>) => { order.push('decide'); return work(tx); }),
    };
    const service = new QuotationsService(prisma as never, {} as never, {} as never, {} as never, { record: jest.fn() } as never);
    await expect(service.accept('c1', 'u1', 'q1')).rejects.toMatchObject({ response: { code: 'QUOTE_EXPIRED_NO_DECISION' } });
    expect(order[0]).toBe('sweep');
  });
});
