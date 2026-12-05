import { Prisma } from '@prisma/client';

import { dayInZone } from '../../common/time/company-today';
import { QuotationsService } from './quotations.service';

// A quotation is dated on the company's calendar day, not the UTC one. Cairo is
// UTC+2, so between 00:00 and 02:00 the UTC day is still yesterday: a revision
// copied then, or an invoice raised then by converting an accepted offer, was
// dated the previous day. The clock is fixed inside that window, so the test
// says the same thing at any hour it is run.
const ONE_AM_CAIRO = new Date('2026-12-01T00:30:00+02:00');
const COMPANY_DAY = new Date('2026-12-01T00:00:00.000Z');

describe('quotation dates follow the company day', () => {
  const d = (value: string) => new Prisma.Decimal(value);

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(ONE_AM_CAIRO);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('runs inside the UTC-day window it is meant to catch', () => {
    expect(dayInZone(null)).toBe('2026-12-01');
    expect(new Date().toISOString().slice(0, 10)).toBe('2026-11-30');
  });

  it('dates a revision on the company day, not the UTC day', async () => {
    const original = {
      id: 'q1',
      companyId: 'co',
      branchId: 'branch',
      quotationNumber: 'QT-000001',
      quotationDate: new Date('2026-11-20T00:00:00.000Z'),
      validUntil: new Date('2026-12-20T00:00:00.000Z'),
      customerId: 'customer',
      currency: 'EGP',
      version: 1,
      status: 'SENT',
      notes: null,
      terms: null,
      subject: null,
      columns: null,
      design: {},
      discountType: null,
      discountPercent: d('0'),
      discountAmount: d('0'),
      subTotal: d('100'),
      discountTotal: d('0'),
      taxRate: d('14'),
      taxAmount: d('14'),
      totalAmount: d('114'),
      managerName: null,
      responsibleName: null,
      responsiblePhone: null,
      showTaxId: true,
      tables: [],
    };
    const created: Array<{ data: { quotationDate: Date } }> = [];
    const tx = {
      quotation: {
        create: jest.fn(async (args: { data: { quotationDate: Date } }) => {
          created.push(args);
          return { id: 'q2' };
        }),
        findFirst: jest.fn(async () => original),
      },
      quotationEvent: { create: jest.fn(async () => ({})) },
    };
    const prisma = {
      quotation: { findFirst: jest.fn(async () => original) },
      $transaction: jest.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)),
    };
    const numbers = { next: jest.fn(async () => 'QT-000002') };
    const audit = { record: jest.fn(async () => {}), recordRequired: jest.fn(async () => {}) };
    const service = new QuotationsService(
      prisma as never,
      numbers as never,
      {} as never,
      {} as never,
      audit as never,
    );
    jest.spyOn(service, 'findOne').mockResolvedValue({ id: 'q2' } as never);

    await service.revise('co', 'branch', 'user', 'q1');

    expect(numbers.next).toHaveBeenCalledTimes(1);
    expect(created).toHaveLength(1);
    expect(created[0].data.quotationDate).toEqual(COMPANY_DAY);
  });

  it('dates the invoice raised by a conversion on the company day', async () => {
    const accepted = {
      id: 'q1',
      companyId: 'co',
      branchId: 'branch',
      quotationNumber: 'QT-000001',
      customerId: 'customer',
      currency: 'EGP',
      status: 'ACCEPTED',
      convertedInvoiceId: null,
      discountType: null,
      discountPercent: d('0'),
      discountAmount: d('0'),
      subTotal: d('100'),
      discountTotal: d('0'),
      taxRate: d('14'),
      taxAmount: d('14'),
      totalAmount: d('114'),
      tables: [
        {
          title: 'Goods',
          discountAmount: d('0'),
          lines: [
            {
              itemId: null,
              description: 'Service',
              quantity: d('1'),
              unitPrice: d('100'),
              lineTotal: d('100'),
            },
          ],
        },
      ],
    };
    const tx = {
      $queryRaw: jest.fn(async () => [{ currency: 'EGP' }]),
      quotation: {
        updateMany: jest.fn(async () => ({ count: 1 })),
        update: jest.fn(async () => ({})),
      },
      quotationEvent: { create: jest.fn(async () => ({})) },
    };
    const prisma = {
      quotation: {
        findFirst: jest.fn(async () => accepted),
        findMany: jest.fn(async () => []),
      },
      $transaction: jest.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)),
    };
    const invoiceBodies: Array<{ invoiceDate: string }> = [];
    const invoices = {
      createInTransaction: jest.fn(
        async (...args: [string, string, string, { invoiceDate: string }]) => {
          invoiceBodies.push(args[3]);
          return {
            id: 'i1',
            invoiceNumber: 'SI-000001',
            subTotal: d('100'),
            taxAmount: d('14'),
            totalAmount: d('114'),
          };
        },
      ),
      findOne: jest.fn(async () => ({ id: 'i1' })),
    };
    const audit = { record: jest.fn(async () => {}), recordRequired: jest.fn(async () => {}) };
    const service = new QuotationsService(
      prisma as never,
      {} as never,
      {} as never,
      invoices as never,
      audit as never,
    );
    jest.spyOn(service, 'findOne').mockResolvedValue({ id: 'q1' } as never);

    await service.convert('co', 'branch', 'user', 'q1');

    expect(invoiceBodies).toHaveLength(1);
    expect(invoiceBodies[0].invoiceDate).toBe(COMPANY_DAY.toISOString());
    expect(tx.quotation.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ convertedInvoiceId: 'i1' }) }),
    );
  });
});

describe('the snapshot a decision stores carries the decision', () => {
  const d = (value: string) => new Prisma.Decimal(value);

  function fixture(contentSnapshot: unknown) {
    const quotation = {
      id: 'q1',
      companyId: 'co',
      quotationNumber: 'QT-000001',
      quotationDate: new Date('2026-11-20T00:00:00.000Z'),
      validUntil: null,
      customerId: 'customer',
      currency: 'EGP',
      version: 1,
      status: 'DRAFT',
      notes: null,
      terms: null,
      subject: null,
      columns: null,
      design: {},
      discountType: null,
      discountPercent: d('0'),
      discountAmount: d('0'),
      subTotal: d('100'),
      discountTotal: d('0'),
      taxRate: d('14'),
      taxAmount: d('14'),
      totalAmount: d('114'),
      managerName: null,
      responsibleName: null,
      responsiblePhone: null,
      showTaxId: true,
      contentSnapshot,
      snapshotAt: null,
      issuedAt: null,
      acceptedAt: null,
      rejectedAt: null,
      customer: {
        code: 'C-1',
        nameEn: 'Customer',
        nameAr: 'عميل',
        phone: null,
        email: null,
        taxNumber: null,
        address: null,
      },
      tables: [],
    };
    const updates: Array<{ data: { contentSnapshot: { status: string } } }> = [];
    const tx = {
      quotation: {
        updateMany: jest.fn(async () => ({ count: 1 })),
        findFirst: jest.fn(async () => quotation),
        update: jest.fn(async (args: { data: { contentSnapshot: { status: string } } }) => {
          updates.push(args);
          return {};
        }),
      },
      quotationEvent: { create: jest.fn(async () => ({})) },
      company: {
        findUnique: jest.fn(async () => ({
          nameEn: 'Kayan',
          nameAr: 'المروه',
          taxId: null,
          commercialRegistration: null,
          phone: null,
          email: null,
          address: null,
          addressEn: null,
          addressAr: null,
          logoData: null,
          logoMime: null,
          currency: 'EGP',
        })),
      },
    };
    const prisma = {
      quotation: { findMany: jest.fn(async () => []) },
      $transaction: jest.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)),
    };
    const audit = { record: jest.fn(async () => {}), recordRequired: jest.fn(async () => {}) };
    const service = new QuotationsService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      audit as never,
    );
    jest.spyOn(service, 'findOne').mockResolvedValue({ id: 'q1' } as never);
    return { service, updates };
  }

  it('a draft accepted directly is not frozen as a draft', async () => {
    const { service, updates } = fixture(null);

    await service.accept('co', 'user', 'q1');

    expect(updates).toHaveLength(1);
    expect(updates[0].data.contentSnapshot.status).toBe('ACCEPTED');
  });

  it('an issued offer keeps the snapshot it was sent with', async () => {
    const { service, updates } = fixture({ status: 'SENT', quotationNumber: 'QT-000001' });

    await service.accept('co', 'user', 'q1');

    expect(updates).toHaveLength(1);
    expect(updates[0].data.contentSnapshot.status).toBe('SENT');
  });
});
