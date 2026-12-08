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

const COMPANY = '11111111-1111-4111-8111-111111111111';
const BRANCH = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';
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

/// Two different documents drawing the last units of the same shelf at the
/// same moment, through the real StockDocumentsService against a real
/// PostgreSQL. The ledger-level sibling (stock-ledger.integration.spec.ts)
/// proves the shelf claim; this one proves the document path above it: the
/// loser's whole document stays a draft, no balance ever goes negative, and
/// the winner's movements are exactly what posted. Zero-value adjustments
/// keep the journal out of the picture: what is asserted is the stock.
(vmReady ? describe : describe.skip)('concurrent issue documents on one shelf (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  let service: StockDocumentsService;

  const balance = async () => {
    const rows = await prisma.$queryRawUnsafe<Array<{ q: string }>>(
      `SELECT COALESCE(SUM(CASE WHEN direction='IN' THEN "quantity" ELSE -"quantity" END),0)::text AS q FROM stock_movements WHERE "companyId"='${COMPANY}' AND "warehouseId"='${WAREHOUSE}' AND "itemId"='${ITEM}'`,
    );
    return Number(rows[0]?.q ?? 0);
  };

  const draftIssue = (idempotencyKey: string, quantity: string) =>
    service.create(COMPANY, BRANCH, USER, {
      idempotencyKey,
      kind: 'ADJUSTMENT',
      documentDate: '2026-12-01',
      toWarehouseId: WAREHOUSE,
      reason: 'Synthetic race',
      lines: [{ itemId: ITEM, quantity }],
    } as never);

  beforeEach(async () => {
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
    await prisma.$executeRawUnsafe('TRUNCATE companies CASCADE');
    for (const stmt of [
      `INSERT INTO companies(id,code,"nameEn","nameAr","updatedAt") VALUES ('${COMPANY}','CO','Company','شركة',now())`,
      `INSERT INTO users(id,"companyId",username,"fullNameEn","fullNameAr","passwordHash","updatedAt") VALUES ('${USER}','${COMPANY}','u0','U0','م','x',now())`,
      `INSERT INTO branches(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES ('${BRANCH}','${COMPANY}','A','A','أ',now())`,
      `INSERT INTO warehouses(id,"companyId","branchId",code,"nameEn","nameAr","isDefault","isActive","updatedAt") VALUES ('${WAREHOUSE}','${COMPANY}','${BRANCH}','W1','Main','رئيسي',true,true,now())`,
      `INSERT INTO accounts(id,"companyId",code,"nameEn","nameAr",type,"isPostable","isActive","updatedAt") VALUES ('99999999-9999-4999-8999-999999999911','${COMPANY}','1104','Inventory','المخزون','ASSET',true,true,now()),('99999999-9999-4999-8999-999999999912','${COMPANY}','5107','Inventory difference','فروق المخزون','EXPENSE',true,true,now())`,
      `INSERT INTO items(id,"companyId",code,"nameEn","nameAr",unit,"isStockTracked","requiresBatch","useFefo","salePrice","purchasePrice","updatedAt") VALUES('${ITEM}','${COMPANY}','I-1','Item','صنف','piece',true,false,true,4.25,4.25,now())`,
      `INSERT INTO item_units(id,"itemId",unit,factor,"isActive","createdAt","updatedAt") VALUES ('${UNIT}','${ITEM}','piece',1,true,now(),now())`,
    ]) await prisma.$executeRawUnsafe(stmt);

    const audit = new AuditService(prisma as never);
    const costCenters = new CostCentersService(prisma as never, audit as never);
    const numbers = new DocumentNumberService();
    const periods = new FiscalPeriodsService(prisma as never, audit as never);
    const ledger = new StockLedgerService();
    service = new StockDocumentsService(
      prisma as never,
      numbers as never,
      new PostingService(numbers as never, periods as never, costCenters as never) as never,
      new AccountMapService() as never,
      audit as never,
      new CompanySettingsService(prisma as never, audit as never) as never,
      new WarehouseService(prisma as never, audit as never) as never,
      costCenters as never,
      ledger as never,
    );
  });

  afterEach(async () => { await prisma.$disconnect(); });

  it('two issues of 5 from a shelf of 7: exactly one posts, the loser stays a draft, never negative', async () => {
    const receipt = await draftIssue('race-receipt-000001', '7');
    await service.post(COMPANY, USER, receipt.id);
    expect(await balance()).toBe(7);

    const first = await draftIssue('race-issue-0000001', '-5');
    const second = await draftIssue('race-issue-0000002', '-5');
    const results = await Promise.allSettled([
      service.post(COMPANY, USER, first.id),
      service.post(COMPANY, USER, second.id),
    ]);

    const won = results.filter((r) => r.status === 'fulfilled');
    const lost = results.filter((r) => r.status === 'rejected');
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    // The loser is refused by the shelf guard; a deadlock victim is asked to
    // retry instead. Anything else would be a new failure mode.
    const reason = (lost[0] as PromiseRejectedResult).reason as { response?: { code?: string } };
    expect(['STOCK_SHORT_IN_WAREHOUSE', 'CONCURRENT_UPDATE_RETRY']).toContain(reason?.response?.code);

    // The losing document is still a draft with no movements of its own.
    const documents = await prisma.stockDocument.findMany({ where: { companyId: COMPANY }, select: { id: true, status: true } });
    expect(documents.filter((d) => d.status === 'POSTED')).toHaveLength(2);
    expect(documents.filter((d) => d.status === 'DRAFT')).toHaveLength(1);
    expect(await balance()).toBe(2);
  });
});
