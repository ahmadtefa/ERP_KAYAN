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
const USER = '33333333-3333-4333-8333-333333333333';
const WAREHOUSE = '44444444-4444-4444-8444-444444444444';
const ITEM = '55555555-5555-4555-8555-555555555555';
const UNIT = '66666666-6666-4666-8666-666666666666';

jest.setTimeout(120_000);
// Needs a PostgreSQL with every migration applied (DATABASE_URL), like the other
// database-backed specs; it is skipped when none is configured.
const vmReady =
  !!process.env.DATABASE_URL &&
  (process.execArgv.includes('--experimental-vm-modules') ||
    (process.env.NODE_OPTIONS ?? '').includes('--experimental-vm-modules'));

/// A surplus counted onto a shelf that holds nothing used to enter the books at
/// zero cost: the count line was priced from the shelf's average, and an empty
/// shelf has none. Five units found on an empty shelf were then worth nothing,
/// the item's average fell with them, and the next issue booked no cost of goods.
///
/// The line is now priced from what was actually paid for the item last, and
/// from its catalogue purchase price when nothing has been paid yet. The count
/// below is the second case: nothing was ever bought, the item carries a
/// catalogue price of 12, and five counted units must be worth 60 - not 0.
(vmReady ? describe : describe.skip)('a stock-count surplus on an empty shelf (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  let docs: StockDocumentsService;
  let takes: StockTakesService;

  const balance = async () => {
    const rows = await prisma.$queryRawUnsafe<Array<{ q: string; v: string }>>(
      `SELECT COALESCE("quantity",0)::text AS q, COALESCE("value",0)::text AS v
         FROM warehouse_stock_balances
        WHERE "companyId"='${COMPANY}' AND "warehouseId"='${WAREHOUSE}' AND "itemId"='${ITEM}'`,
    );
    return { quantity: Number(rows[0]?.q ?? 0), value: Number(rows[0]?.v ?? 0) };
  };

  beforeEach(async () => {
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
    await prisma.$executeRawUnsafe('TRUNCATE companies CASCADE');
    for (const stmt of [
      `INSERT INTO companies(id,code,"nameEn","nameAr","updatedAt") VALUES ('${COMPANY}','CO','Company','شركة',now())`,
      `INSERT INTO users(id,"companyId",username,"fullNameEn","fullNameAr","passwordHash","updatedAt") VALUES ('${USER}','${COMPANY}','u0','U0','م','x',now())`,
      `INSERT INTO branches(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES ('${BRANCH}','${COMPANY}','A','A','أ',now())`,
      `INSERT INTO warehouses(id,"companyId","branchId",code,"nameEn","nameAr","isDefault","isActive","updatedAt") VALUES ('${WAREHOUSE}','${COMPANY}','${BRANCH}','W1','Main','رئيسي',true,true,now())`,
      `INSERT INTO items(id,"companyId",code,"nameEn","nameAr",unit,"isStockTracked","requiresBatch","useFefo","salePrice","purchasePrice","updatedAt") VALUES('${ITEM}','${COMPANY}','I-1','Item','صنف','piece',true,false,true,20,12,now())`,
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

  it('five units found on an empty shelf enter at the catalogue cost, not at zero', async () => {
    expect(await balance()).toEqual({ quantity: 0, value: 0 });

    const session = await takes.start(COMPANY, USER, { warehouseId: WAREHOUSE, scope: 'FULL' } as never);
    const line = await prisma.stockTakeLine.findFirst({ where: { sessionId: session.id, itemId: ITEM }, select: { id: true, unitCost: true } });
    expect(line).not.toBeNull();
    // The line is priced before anything is counted: 12, not 0.
    expect(Number(line!.unitCost)).toBe(12);

    // Counted five, finished, approved: the adjustment carries the same 12.
    await takes.record(COMPANY, USER, session.id, {
      lines: [{ lineId: line!.id, countedQuantity: 5 }],
      finish: true,
    } as never);
    await takes.approve(COMPANY, USER, session.id);
    const approved = await prisma.stockTakeLine.findFirst({ where: { sessionId: session.id, itemId: ITEM }, select: { unitCost: true, countedQuantity: true } });
    expect(Number(approved!.countedQuantity)).toBe(5);
    expect(Number(approved!.unitCost)).toBe(12);
  });

  it('a cost that was actually paid beats the catalogue price', async () => {
    // A movement the item really had: 4 units received at 20 and issued away
    // again, so the shelf is empty but the item's last paid cost is 20.
    await prisma.$executeRawUnsafe(
      `INSERT INTO stock_movements(id,"companyId","branchId","warehouseId","itemId","movementDate",direction,quantity,"unitCost","totalCost","referenceType","createdAt")
       VALUES (gen_random_uuid(),'${COMPANY}','${BRANCH}','${WAREHOUSE}','${ITEM}','2026-11-01','IN',4,20,80,'SYNTHETIC',now()),
              (gen_random_uuid(),'${COMPANY}','${BRANCH}','${WAREHOUSE}','${ITEM}','2026-11-02','OUT',4,20,80,'SYNTHETIC',now())`,
    );
    const session = await takes.start(COMPANY, USER, { warehouseId: WAREHOUSE, scope: 'FULL' } as never);
    const line = await prisma.stockTakeLine.findFirst({ where: { sessionId: session.id, itemId: ITEM }, select: { unitCost: true } });
    expect(line).not.toBeNull();
    expect(Number(line!.unitCost)).toBe(20);
  });
});
