import { dayInZone } from '../../common/time/company-today';
import { QuotationsService } from './quotations.service';

describe('a draft with a lapsed validity date takes no decision', () => {
  function fixture(validUntil: Date | null) {
    const quotation = {
      id: 'q1', quotationNumber: 'QT-000001', status: 'DRAFT', validUntil,
      contentSnapshot: { showTaxId: true }, snapshotAt: null, issuedAt: null,
      acceptedAt: null, rejectedAt: null, showTaxId: true,
    };
    const tx = {
      quotation: {
        updateMany: jest.fn(async () => ({ count: 1 })),
        findFirst: jest.fn(async () => quotation),
        update: jest.fn(async () => ({})),
      },
      quotationEvent: { create: jest.fn(async () => ({})) },
    };
    const prisma = {
      quotation: { findMany: jest.fn(async () => []) },
      $transaction: jest.fn(async (work: (arg: typeof tx) => Promise<unknown>) => work(tx)),
    };
    const audit = { record: jest.fn(), recordRequired: jest.fn(async () => {}) };
    const service = new QuotationsService(prisma as never, {} as never, {} as never, {} as never, audit as never);
    jest.spyOn(service, 'findOne').mockResolvedValue({ id: 'q1' } as never);
    return { service, tx };
  }

  // The company's own calendar day (Cairo), the same clock the service uses.
  const daysFromNow = (days: number) => {
    const day = new Date(`${dayInZone(null)}T00:00:00.000Z`);
    day.setUTCDate(day.getUTCDate() + days);
    return day;
  };

  it('accept refuses a draft whose date has passed and writes nothing', async () => {
    const { service, tx } = fixture(daysFromNow(-3));
    await expect(service.accept('co', 'user', 'q1')).rejects.toMatchObject({ response: { code: 'QUOTE_EXPIRED_NO_DECISION' } });
    expect(tx.quotation.update).not.toHaveBeenCalled();
    expect(tx.quotationEvent.create).not.toHaveBeenCalled();
  });

  it('reject still works on a lapsed draft', async () => {
    const { service, tx } = fixture(daysFromNow(-3));
    await service.reject('co', 'user', 'q1');
    expect(tx.quotation.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'REJECTED' }) }));
  });

  it('still accepts a draft that is valid through today', async () => {
    const { service, tx } = fixture(daysFromNow(0));
    await service.accept('co', 'user', 'q1');
    expect(tx.quotation.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'ACCEPTED' }) }));
  });

  it('still accepts a draft with no validity date', async () => {
    const { service, tx } = fixture(null);
    await service.accept('co', 'user', 'q1');
    expect(tx.quotationEvent.create).toHaveBeenCalledTimes(1);
  });
});
