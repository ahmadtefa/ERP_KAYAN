import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

import { AccountMapService } from '../accounting/account-map.service';
import { CostCentersService } from '../accounting/cost-centers.service';
import { DocumentNumberService } from '../accounting/document-number.service';
import { FiscalPeriodsService } from '../accounting/fiscal-periods.service';
import { PostingService } from '../accounting/posting.service';
import { AuditService } from '../../common/audit/audit.service';
import { CompanySettingsService } from '../../common/settings/company-settings.module';
import { WarehouseService } from '../../common/warehouse/warehouse.service';
import { StockLedgerService } from '../../common/warehouse/stock-ledger.service';

import { StockDocumentsService } from './stock-documents.service';
import { StockTakesService } from './stock-takes.service';

const COMPANY = '11111111-1111-4111-8111-111111111111';
const BRANCH = '22222222-2222-4222-8222-222222222222';
const USER_A = '33333333-3333-4333-8333-333333333333';
const USER_B = '33333333-3333-4333-8333-333333333334';
const WAREHOUSE = '44444444-4444-4444-8444-444444444444';
const ITEM = '55555555-5555-4555-8555-555555555555';
const UNIT = '66666666-6666-4666-8666-666666666666';

jest.setTimeout(120_000);
// Needs a PostgreSQL with every migration applied (DATABASE_URL), like the
// other database-backed specs; it is skipped when none is configured. PGlite
// cannot run this one: two connections must contend for the same shelf row.
const vmReady =
  !!process.env.DATABASE_URL &&
  (process.execArgv.includes('--experimental-vm-modules') ||
    (process.env.NODE_OPTIONS ?? '').includes('--experimental-vm-modules'));

/// Saving figures into a count while it is cancelled, or while another save
/// finishes it, through the real StockTakesService against a real PostgreSQL.
/// record() re-reads the status under the session lock; cancel() claims the
/// status with one conditional update. Whatever order they land in, each call
/// either succeeds or is refused with a coded refusal, and the session ends in
/// a status that matches the winner: never a cancelled count that reports a
/// finished one, never a half-written figure.
(vmReady ? describe : describe.skip)('count save racing finish and cancel (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  let docs: StockDocumentsService;
  let takes: StockTakesService;

  const shelf = async () => {
    const rows = await prisma.$queryRawUnsafe<Array<{ q: string }>>(
      `SELECT COALESCE(SUM(CASE WHEN direction='IN' THEN "quantity" ELSE -"quantity" END),0)::text AS q FROM stock_movements WHERE "companyId"='${COMPANY}' AND "warehouseId"='${WAREHOUSE}' AND "itemId"='${ITEM}'`,
    );
    return Number(rows[0]?.q ?? 0);
  };

  beforeEach(async () => {
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
    await prisma.$executeRawUnsafe('TRUNCATE companies CASCADE');
    for (const stmt of [
      `INSERT INTO companies(id,code,"nameEn","nameAr","updatedAt") VALUES ('${COMPANY}','CO','Company','شركة',now())`,
      `INSERT INTO users(id,"companyId",username,"fullNameEn","fullNameAr","passwordHash","updatedAt") VALUES ('${USER_A}','${COMPANY}','u0','U0','م','x',now()),('${USER_B}','${COMPANY}','u1','U1','م','x',now())`,
      `INSERT INTO branches(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES ('${BRANCH}','${COMPANY}','A','A','أ',now())`,
      `INSERT INTO warehouses(id,"companyId","branchId",code,"nameEn","nameAr","isDefault","isActive","updatedAt") VALUES ('${WAREHOUSE}','${COMPANY}','${BRANCH}','W1','Main','رئيسي',true,true,now())`,
      `INSERT INTO accounts(id,"companyId",code,"nameEn","nameAr",type,"isPostable","isActive","updatedAt") VALUES ('99999999-9999-4999-8999-999999999911','${COMPANY}','1104','Inventory','المخزون','ASSET',true,true,now()),('99999999-9999-4999-8999-999999999912','${COMPANY}','5107','Inventory difference','فروق المخزون','EXPENSE',true,true,now())`,
      `INSERT INTO items(id,"companyId",code,"nameEn","nameAr",unit,"isStockTracked","requiresBatch","useFefo","salePrice","purchasePrice","updatedAt") VALUES('${ITEM}','${COMPANY}','I-1','Item','صنف','piece',true,false,true,0,5,now())`,
      `INSERT INTO item_units(id,"itemId",unit,factor,"isActive","createdAt","updatedAt") VALUES ('${UNIT}','${ITEM}','piece',1,true,now(),now())`,
    ]) await prisma.$executeRawUnsafe(stmt);

    const audit = new AuditService(prisma as never);
    const costCenters = new CostCentersService(prisma as never, audit as never);
    const numbers = new DocumentNumberService();
    const periods = new FiscalPeriodsService(prisma as never, audit as never);
    const warehouses = new WarehouseService(prisma as never, audit as never);
    const ledger = new StockLedgerService();
    const settings = new CompanySettingsService(prisma as never, audit as never);
    docs = new StockDocumentsService(
      prisma as never,
      numbers as never,
      new PostingService(numbers as never, periods as never, costCenters as never) as never,
      new AccountMapService() as never,
      audit as never,
      settings as never,
      warehouses as never,
      costCenters as never,
      ledger as never,
    );
    takes = new StockTakesService(
      prisma as never,
      warehouses as never,
      ledger as never,
      numbers as never,
      docs as never,
      audit as never,
      settings as never,
    );
  });

  afterEach(async () => { await prisma.$disconnect(); });

  const openedCount = async (suffix: string) => {
    const opening = await docs.create(COMPANY, BRANCH, USER_A, {
      idempotencyKey: `count-save-opening-${suffix}`,
      kind: 'ADJUSTMENT',
      documentDate: '2026-12-01',
      toWarehouseId: WAREHOUSE,
      reason: 'Synthetic opening',
      lines: [{ itemId: ITEM, quantity: '10' }],
    } as never);
    await docs.post(COMPANY, USER_A, opening.id);
    const session = await takes.start(COMPANY, USER_A, { warehouseId: WAREHOUSE, scope: 'FULL' } as never);
    const lines = await prisma.stockTakeLine.findMany({ where: { sessionId: session.id }, select: { id: true } });
    expect(lines.length).toBeGreaterThan(0);
    return { session, lines };
  };

  const allowed = ['STOCKTAKE_NOT_COUNTING', 'STOCKTAKE_NOT_OPEN', 'CONCURRENT_UPDATE_RETRY'];
  const codeOf = (r: PromiseSettledResult<unknown>) =>
    ((r as PromiseRejectedResult).reason as { response?: { code?: string } })?.response?.code;

  it('a save racing a cancel: both outcomes are coded, and the final status matches the winner', async () => {
    const { session, lines } = await openedCount('a');
    const results = await Promise.allSettled([
      takes.record(COMPANY, USER_A, session.id, { lines: lines.map((l) => ({ lineId: l.id, countedQuantity: 7 })) } as never),
      takes.cancel(COMPANY, USER_B, session.id, 'Synthetic race'),
    ]);
    const cancelled = results[1].status === 'fulfilled';
    if (results[0].status === 'rejected') expect(allowed).toContain(codeOf(results[0]));
    if (results[1].status === 'rejected') expect(allowed).toContain(codeOf(results[1]));
    const final = await prisma.stockTakeSession.findFirst({ where: { id: session.id }, select: { status: true } });
    // Cancel is never refused here by the save, so it must have won the status.
    expect(cancelled).toBe(true);
    expect(final?.status).toBe('CANCELLED');
    // A figure is either saved whole or not at all.
    const stored = await prisma.stockTakeLine.findMany({ where: { sessionId: session.id }, select: { countedQuantity: true } });
    for (const line of stored) expect([null, 7]).toContain(line.countedQuantity === null ? null : Number(line.countedQuantity));
  });

  it('a finishing save racing a cancel: exactly one status wins and a refused save is coded', async () => {
    const { session, lines } = await openedCount('b');
    const results = await Promise.allSettled([
      takes.record(COMPANY, USER_A, session.id, { lines: lines.map((l) => ({ lineId: l.id, countedQuantity: 7 })), finish: true } as never),
      takes.cancel(COMPANY, USER_B, session.id, 'Synthetic race'),
    ]);
    if (results[0].status === 'rejected') expect(allowed).toContain(codeOf(results[0]));
    if (results[1].status === 'rejected') expect(allowed).toContain(codeOf(results[1]));
    const final = await prisma.stockTakeSession.findFirst({ where: { id: session.id }, select: { status: true } });
    expect(['CANCELLED', 'REVIEW']).toContain(final?.status);
    // The status never contradicts the winner: a cancelled count was cancelled
    // by a call that succeeded, and a reviewed one was finished by one that did.
    if (final?.status === 'CANCELLED') expect(results[1].status).toBe('fulfilled');
    if (final?.status === 'REVIEW') expect(results[0].status).toBe('fulfilled');
  });
});
