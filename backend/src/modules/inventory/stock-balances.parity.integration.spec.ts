import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

import { AccountMapService } from '../accounting/account-map.service';
import { CostCentersService } from '../accounting/cost-centers.service';
import { DocumentNumberService } from '../accounting/document-number.service';
import { FiscalPeriodsService } from '../accounting/fiscal-periods.service';
import { PostingService } from '../accounting/posting.service';
import { AuditService } from '../../common/audit/audit.service';
import { ApprovalsService } from '../../common/approvals/approvals.service';
import { CompanySettingsService } from '../../common/settings/company-settings.module';
import { WarehouseService } from '../../common/warehouse/warehouse.service';
import { StockLedgerService } from '../../common/warehouse/stock-ledger.service';

import { StockService } from './stock.service';
import { StockDocumentsService } from './stock-documents.service';
import { StockTakesService } from './stock-takes.service';
import { StockTransfersService } from './stock-transfers.service';

const COMPANY = '11111111-1111-4111-8111-111111111111';
const BRANCH_A = '22222222-2222-4222-8222-222222222222';
const BRANCH_B = '22222222-2222-4222-8222-222222222223';
const USER_A = '33333333-3333-4333-8333-333333333333';
const USER_B = '33333333-3333-4333-8333-333333333334';
const USER_C = '33333333-3333-4333-8333-333333333335';
const FROM = '44444444-4444-4444-8444-444444444444';
const TO = '55555555-5555-4555-8555-555555555555';
const ITEM = '66666666-6666-4666-8666-666666666666';
const UNIT = '77777777-7777-4777-8777-777777777777';
const ITEM2 = '66666666-6666-4666-8666-666666666667';
const UNIT2 = '77777777-7777-4777-8777-777777777778';

jest.setTimeout(120_000);
// Needs a PostgreSQL with every migration applied (DATABASE_URL), like the
// other database-backed specs; it is skipped when none is configured. PGlite
// cannot run this one: two connections must contend for the same transfer row.
const vmReady =
  !!process.env.DATABASE_URL &&
  (process.execArgv.includes('--experimental-vm-modules') ||
    (process.env.NODE_OPTIONS ?? '').includes('--experimental-vm-modules'));

/// Parity proof for the warehouse balance table: after a mixed history
/// (adjustments in and out, a transfer received, a transfer cancelled, a
/// reversal, a posted count) the sum of the append-only movements and the
/// warehouse_stock_balances figure must be identical for every warehouse and
/// item. The restricted-storekeeper balance screen reads the balance table
/// only because this holds.
(vmReady ? describe : describe.skip)('movement sums equal the warehouse balance table (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  let docs: StockDocumentsService;
  let transfers: StockTransfersService;
  let takes: StockTakesService;
  let stock: StockService;

  beforeEach(async () => {
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
    await prisma.$executeRawUnsafe('TRUNCATE companies CASCADE');
    for (const stmt of [
      `INSERT INTO companies(id,code,"nameEn","nameAr","updatedAt") VALUES ('${COMPANY}','CO','Company','شركة',now())`,
      `INSERT INTO users(id,"companyId",username,"fullNameEn","fullNameAr","passwordHash","updatedAt") VALUES ('${USER_A}','${COMPANY}','u0','U0','م','x',now()),('${USER_B}','${COMPANY}','u1','U1','م','x',now()),('${USER_C}','${COMPANY}','u2','U2','م','x',now())`,
      `INSERT INTO branches(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES ('${BRANCH_A}','${COMPANY}','A','A','أ',now()),('${BRANCH_B}','${COMPANY}','B','B','ب',now())`,
      `INSERT INTO warehouses(id,"companyId","branchId",code,"nameEn","nameAr","isDefault","isActive","updatedAt") VALUES ('${FROM}','${COMPANY}','${BRANCH_A}','FROM','From','من',true,true,now()),('${TO}','${COMPANY}','${BRANCH_B}','TO','To','إلى',true,true,now())`,
      `INSERT INTO accounts(id,"companyId",code,"nameEn","nameAr",type,"isPostable","isActive","updatedAt") VALUES ('99999999-9999-4999-8999-999999999911','${COMPANY}','1104','Inventory','المخزون','ASSET',true,true,now()),('99999999-9999-4999-8999-999999999912','${COMPANY}','5107','Inventory difference','فروق المخزون','EXPENSE',true,true,now())`,
      `INSERT INTO items(id,"companyId",code,"nameEn","nameAr",unit,"isStockTracked","requiresBatch","useFefo","salePrice","purchasePrice","updatedAt") VALUES('${ITEM}','${COMPANY}','I-1','Item','صنف','piece',true,false,true,0,5,now())`,
      `INSERT INTO item_units(id,"itemId",unit,factor,"isActive","createdAt","updatedAt") VALUES ('${UNIT}','${ITEM}','piece',1,true,now(),now())`,
    ]) await prisma.$executeRawUnsafe(stmt);

    const audit = new AuditService(prisma as never);
    const costCenters = new CostCentersService(prisma as never, audit as never);
    const numbers = new DocumentNumberService();
    const periods = new FiscalPeriodsService(prisma as never, audit as never);
    docs = new StockDocumentsService(
      prisma as never,
      numbers as never,
      new PostingService(numbers as never, periods as never, costCenters as never) as never,
      new AccountMapService() as never,
      audit as never,
      new CompanySettingsService(prisma as never, audit as never) as never,
      new WarehouseService(prisma as never, audit as never) as never,
      costCenters as never,
      new StockLedgerService() as never,
    );
    transfers = new StockTransfersService(
      prisma as never,
      docs as never,
      { record: async () => undefined } as never,
      { raise: async () => ({ id: 'notification' }), resolveEntity: async () => ({ closed: 0 }) } as never,
      new ApprovalsService(prisma as never, { record: async () => undefined } as never),
    );
    const audit2 = new AuditService(prisma as never);
    takes = new StockTakesService(
      prisma as never,
      new WarehouseService(prisma as never, audit2 as never) as never,
      new StockLedgerService() as never,
      new DocumentNumberService() as never,
      docs as never,
      audit2 as never,
      new CompanySettingsService(prisma as never, audit2 as never) as never,
    );
    stock = new StockService(prisma as never);
  });

  afterEach(async () => { await prisma.$disconnect(); });


  const adjust = async (key: string, warehouseId: string, itemId: string, quantity: string) => {
    // A document stays inside its warehouse's branch.
    const doc = await docs.create(COMPANY, warehouseId === TO ? BRANCH_B : BRANCH_A, USER_A, {
      idempotencyKey: key,
      kind: 'ADJUSTMENT',
      documentDate: '2026-12-01',
      toWarehouseId: warehouseId,
      reason: 'Synthetic history',
      lines: [{ itemId, quantity }],
    } as never);
    await docs.post(COMPANY, USER_A, doc.id);
    return doc;
  };

  const transfer = async (key: string, quantity: string) => {
    const row = await transfers.create(COMPANY, USER_A, {
      sourceWarehouseId: FROM,
      destinationWarehouseId: TO,
      transferDate: '2026-12-01',
      reason: 'Synthetic history',
      idempotencyKey: key,
      lines: [{ itemId: ITEM, quantity }],
    } as never);
    await transfers.review(COMPANY, USER_B, row.id, `${key}-review`);
    await transfers.approve(COMPANY, USER_C, row.id, `${key}-approve`);
    await transfers.dispatch(COMPANY, USER_A, row.id, `${key}-dispatch`, [{ lineId: row.lines[0].id, quantity }]);
    return row;
  };

  const diverging = () =>
    prisma.$queryRawUnsafe<Array<{ warehouseId: string; itemId: string; moved: string; balance: string }>>(
      `SELECT COALESCE(m."warehouseId", b."warehouseId")::text AS "warehouseId",
              COALESCE(m."itemId", b."itemId")::text AS "itemId",
              COALESCE(m.q, 0)::text AS moved, COALESCE(b.quantity, 0)::text AS balance
         FROM (SELECT "warehouseId","itemId", SUM(CASE WHEN direction='IN' THEN "quantity" ELSE -"quantity" END) AS q
                 FROM stock_movements WHERE "companyId"='${COMPANY}' AND "warehouseId" IS NOT NULL GROUP BY 1,2) m
         FULL OUTER JOIN (SELECT "warehouseId","itemId", quantity FROM warehouse_stock_balances WHERE "companyId"='${COMPANY}') b
           ON b."warehouseId" = m."warehouseId" AND b."itemId" = m."itemId"
        WHERE COALESCE(m.q, 0) <> COALESCE(b.quantity, 0)`,
    );

  it('after receipts, issues, transfers, a cancellation, a reversal and a posted count, both sources agree per warehouse and item', async () => {
    await prisma.$executeRawUnsafe(
      `INSERT INTO items(id,"companyId",code,"nameEn","nameAr",unit,"isStockTracked","requiresBatch","useFefo","salePrice","purchasePrice","updatedAt") VALUES('${ITEM2}','${COMPANY}','I-2','Item 2','صنف ٢','piece',true,false,true,0,5,now())`,
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO item_units(id,"itemId",unit,factor,"isActive","createdAt","updatedAt") VALUES ('${UNIT2}','${ITEM2}','piece',1,true,now(),now())`,
    );

    await adjust('parity-open-item1-01', FROM, ITEM, '20');
    await adjust('parity-open-item2-01', FROM, ITEM2, '8');
    const issue = await adjust('parity-issue-item1-1', FROM, ITEM, '-3');
    await docs.reverse(COMPANY, USER_A, issue.id);
    await adjust('parity-issue-item2-1', FROM, ITEM2, '-2');
    await adjust('parity-receipt-to-001', TO, ITEM, '5');

    const received = await transfer('parity-transfer-a-01', '10');
    await transfers.receive(COMPANY, USER_B, received.id, 'parity-transfer-a-recv', [
      { lineId: received.lines[0].id, quantity: '10' },
    ]);
    const cancelled = await transfer('parity-transfer-b-01', '4');
    await transfers.cancel(COMPANY, USER_A, cancelled.id, 'parity-transfer-b-cancel');

    // Count of the source warehouse: item 1 counted at 6, item 2 at 5.
    const session = await takes.start(COMPANY, USER_A, { warehouseId: FROM, scope: 'FULL' } as never);
    const lines = await prisma.stockTakeLine.findMany({ where: { sessionId: session.id }, select: { id: true, itemId: true } });
    await takes.record(COMPANY, USER_A, session.id, {
      lines: lines.map((line) => ({ lineId: line.id, countedQuantity: line.itemId === ITEM ? 6 : 5 })),
      finish: true,
    } as never);
    await takes.approve(COMPANY, USER_B, session.id);
    await takes.post(COMPANY, USER_B, session.id);

    const moved = await prisma.$queryRawUnsafe<Array<{ warehouseId: string; itemId: string; q: string }>>(
      `SELECT "warehouseId"::text AS "warehouseId","itemId"::text AS "itemId", SUM(CASE WHEN direction='IN' THEN "quantity" ELSE -"quantity" END)::text AS q
         FROM stock_movements WHERE "companyId"='${COMPANY}' AND "warehouseId" IS NOT NULL GROUP BY 1,2`,
    );
    // The history really reached the figures the story predicts.
    const sum = (w: string, i: string) => Number(moved.find((r) => r.warehouseId === w && r.itemId === i)?.q ?? 0);
    expect(sum(FROM, ITEM)).toBe(6);
    expect(sum(FROM, ITEM2)).toBe(5);
    expect(sum(TO, ITEM)).toBe(15);
    expect(moved.length).toBeGreaterThanOrEqual(3);

    // The proof: no pair differs, in either direction.
    expect(await diverging()).toEqual([]);

    // And the screen's own answer for a restricted storekeeper matches the
    // movement sums pair by pair.
    const screen = (await stock.balances(COMPANY, {}, false, [FROM, TO])) as Array<{ warehouseId: string; itemId: string; quantity: string }>;
    for (const row of moved) {
      const shown = screen.find((s) => s.warehouseId === row.warehouseId && s.itemId === row.itemId);
      expect(Number(shown?.quantity ?? 0)).toBe(Number(row.q));
    }
  });
});
