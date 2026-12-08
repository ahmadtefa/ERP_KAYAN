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

/// Posting a count while a receipt lands on the counted shelf, through the real
/// StockTakesService and StockDocumentsService against a real PostgreSQL. A
/// counted shelf is frozen: the receipt is refused with the coded freeze
/// refusal, the count's own adjustment passes, and the shelf and the ledger
/// carry exactly the counted figure - the receipt's units were never silently
/// swallowed by the count.
(vmReady ? describe : describe.skip)('count posting racing a receipt on the counted shelf (real PostgreSQL)', () => {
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

  it('a receipt of 5 racing the posting of a count of 7 on a shelf of 10: the count posts, the receipt is frozen, the shelf is 7', async () => {
    // Opening stock: 10 units, zero cost.
    const opening = await docs.create(COMPANY, BRANCH, USER_A, {
      idempotencyKey: 'count-race-opening-01',
      kind: 'ADJUSTMENT',
      documentDate: '2026-12-01',
      toWarehouseId: WAREHOUSE,
      reason: 'Synthetic opening',
      lines: [{ itemId: ITEM, quantity: '10' }],
    } as never);
    await docs.post(COMPANY, USER_A, opening.id);
    expect(await shelf()).toBe(10);

    // A full count of the warehouse, counted at 7, reviewed and approved.
    const session = await takes.start(COMPANY, USER_A, { warehouseId: WAREHOUSE, scope: 'FULL' } as never);
    const lines = await prisma.stockTakeLine.findMany({ where: { sessionId: session.id }, select: { id: true } });
    expect(lines.length).toBeGreaterThan(0);
    await takes.record(COMPANY, USER_A, session.id, {
      lines: lines.map((line) => ({ lineId: line.id, countedQuantity: 7 })),
      finish: true,
    } as never);
    await takes.approve(COMPANY, USER_B, session.id);

    // A draft receipt of 5 into the counted shelf, ready to post.
    const receipt = await docs.create(COMPANY, BRANCH, USER_A, {
      idempotencyKey: 'count-race-receipt-01',
      kind: 'ADJUSTMENT',
      documentDate: '2026-12-01',
      toWarehouseId: WAREHOUSE,
      reason: 'Synthetic receipt',
      lines: [{ itemId: ITEM, quantity: '5' }],
    } as never);

    // The race: the count posts its adjustment while the receipt posts.
    const results = await Promise.allSettled([
      takes.post(COMPANY, USER_B, session.id),
      docs.post(COMPANY, USER_A, receipt.id),
    ]);
    const countResult = results[0];
    const receiptResult = results[1];
    expect(countResult.status).toBe('fulfilled');
    expect(receiptResult.status).toBe('rejected');
    // The receipt is refused by the count freeze, or asked to retry after a
    // deadlock. Anything else would be a new failure mode.
    const reason = (receiptResult as PromiseRejectedResult).reason as { response?: { code?: string } };
    expect(['STOCK_FROZEN_BY_COUNT', 'CONCURRENT_UPDATE_RETRY']).toContain(reason?.response?.code);

    // The shelf and the ledger carry the counted figure; the refused receipt
    // left no movement and its document is still a draft.
    expect(await shelf()).toBe(7);
    const documents = await prisma.stockDocument.findMany({
      where: { companyId: COMPANY },
      select: { id: true, status: true },
    });
    expect(documents.find((doc) => doc.id === receipt.id)?.status).toBe('DRAFT');
    const posted = documents.filter((doc) => doc.status === 'POSTED');
    expect(posted.map((doc) => doc.id)).not.toContain(receipt.id);
    const final = await takes.findOne(COMPANY, session.id);
    expect(final.status).toBe('POSTED');
  });
});
