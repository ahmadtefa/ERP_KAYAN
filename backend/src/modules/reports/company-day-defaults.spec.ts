import { Prisma } from '@prisma/client';

import { InventoryAnalysisService } from '../inventory/inventory-analysis.service';
import { AgingService } from './aging.service';
import { FinancialStatementsService } from './financial-statements.service';
import { OperationsReportsService } from './operations-reports.service';
import { VatReturnService } from './vat-return.service';

/// A report opened with no dates must cover the company's own calendar day, not
/// the server's UTC day. The zone below is behind UTC, so the company day is a
/// day the UTC clock has already left behind: if any report fell back to
/// `new Date()` the expected day would come out one later.
const COMPANY_ZONE = 'America/Los_Angeles';
// 2026-12-08 02:00 UTC = 2026-12-07 18:00 in the company zone.
const NOW = new Date('2026-12-08T02:00:00.000Z');
const COMPANY_DAY = '2026-12-07';

/// Answers the company row and nothing else, so the report under test reads an
/// empty ledger and only the period it chose is observable.
function prismaStub(overrides: Record<string, unknown> = {}) {
  const $queryRaw = jest.fn(async (query: Prisma.Sql) =>
    String((query as unknown as { sql: string }).sql).includes('FROM companies')
      ? [{ timezone: COMPANY_ZONE }]
      : [],
  );
  return {
    salesInvoice: { findMany: jest.fn(async () => []) },
    purchaseInvoice: { findMany: jest.fn(async () => []) },
    cashVoucher: { findMany: jest.fn(async () => []) },
    $queryRaw,
    $transaction: jest.fn(async (fn: (tx: unknown) => unknown) => fn({ $queryRaw })),
    ...overrides,
  };
}

describe('reports default to the company calendar day', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('vat return: the open period ends on the company day', async () => {
    const service = new VatReturnService(prismaStub() as never);
    const report = await service.report('c-1', {});
    expect(report.to).toBe(COMPANY_DAY);
    expect(report.from).toBe('2026-01-01');
  });

  it('operations report: the period ends on the company day', async () => {
    const service = new OperationsReportsService(prismaStub() as never);
    const report = await service.sales('c-1', {});
    expect(report.to).toBe(COMPANY_DAY);
    expect(report.from).toBe('2026-01-01');
  });

  it('outstanding invoices: the as-of date is the company day', async () => {
    const service = new OperationsReportsService(prismaStub() as never);
    const report = await service.outstandingInvoices('c-1', {});
    expect(report.asOf).toBe(COMPANY_DAY);
  });

  it('general ledger: the period ends on the company day', async () => {
    const service = new FinancialStatementsService(prismaStub() as never);
    const report = await service.generalLedger('c-1', {});
    expect(report.to).toBe(COMPANY_DAY);
    expect(report.from).toBe('2026-01-01');
  });

  it('ageing: the as-of date is the company day', async () => {
    const service = new AgingService(prismaStub() as never);
    const report = await service.receivables('c-1', {});
    expect(report.asOf).toBe(COMPANY_DAY);
  });

  it('item card: a card with no end date stops at the end of the company day', async () => {
    const findMany = jest.fn(async (_args: { where: { movementDate: { lte: Date } } }) => []);
    const service = new InventoryAnalysisService({ ...prismaStub(), stockMovement: { findMany } } as never);
    await service.run('item-card', 'c-1', { itemId: '00000000-0000-0000-0000-000000000001' });
    expect(findMany.mock.calls[0][0].where.movementDate.lte.toISOString()).toBe(
      `${COMPANY_DAY}T23:59:59.999Z`,
    );
  });

  it('an explicit date still wins over the company day', async () => {
    const service = new VatReturnService(prismaStub() as never);
    const report = await service.report('c-1', { from: '2026-03-01', to: '2026-03-31' });
    expect(report.from).toBe('2026-03-01');
    expect(report.to).toBe('2026-03-31');
  });
});
