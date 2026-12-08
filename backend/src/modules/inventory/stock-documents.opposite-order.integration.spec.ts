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
const W1 = '44444444-4444-4444-8444-444444444444';
const W2 = '44444444-4444-4444-8444-444444444445';
const ITEM_A = '55555555-5555-4555-8555-555555555555';
const ITEM_B = '55555555-5555-4555-8555-555555555556';
const UNIT_A = '66666666-6666-4666-8666-666666666666';
const UNIT_B = '66666666-6666-4666-8666-666666666667';

jest.setTimeout(120_000);
// Needs a PostgreSQL with every migration applied (DATABASE_URL), like the
// other database-backed specs; it is skipped when none is configured. PGlite
// cannot run this one: two connections must contend for the same shelf row.
const vmReady =
  !!process.env.DATABASE_URL &&
  (process.execArgv.includes('--experimental-vm-modules') ||
    (process.env.NODE_OPTIONS ?? '').includes('--experimental-vm-modules'));

/// Two issues drawing the same two items from two different warehouses of one
/// branch, with the items in opposite order, posted at the same moment over
/// and over. Both warehouses feed the same branch position rows, so this is
/// the interleaving that can deadlock. The promises: no raw database error
/// ever reaches the caller (a deadlock victim is told to retry with the coded
/// CONCURRENT_UPDATE_RETRY), the retry succeeds, and the stock is conserved
/// to the unit in every warehouse at the end.
(vmReady ? describe : describe.skip)('opposite-order issues from two warehouses (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  let service: StockDocumentsService;
  const ROUNDS = 8;

  const shelf = async (warehouseId: string, itemId: string) => {
    const rows = await prisma.$queryRawUnsafe<Array<{ q: string }>>(
      `SELECT COALESCE(SUM(CASE WHEN direction='IN' THEN "quantity" ELSE -"quantity" END),0)::text AS q FROM stock_movements WHERE "companyId"='${COMPANY}' AND "warehouseId"='${warehouseId}' AND "itemId"='${itemId}'`,
    );
    return Number(rows[0]?.q ?? 0);
  };

  const draft = (key: string, warehouseId: string, lines: Array<{ itemId: string; quantity: string }>) =>
    service.create(COMPANY, BRANCH, USER, {
      idempotencyKey: key,
      kind: 'ADJUSTMENT',
      documentDate: '2026-12-01',
      toWarehouseId: warehouseId,
      reason: 'Synthetic opposite order',
      lines,
    } as never);

  beforeEach(async () => {
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
    await prisma.$executeRawUnsafe('TRUNCATE companies CASCADE');
    for (const stmt of [
      `INSERT INTO companies(id,code,"nameEn","nameAr","updatedAt") VALUES ('${COMPANY}','CO','Company','شركة',now())`,
      `INSERT INTO users(id,"companyId",username,"fullNameEn","fullNameAr","passwordHash","updatedAt") VALUES ('${USER}','${COMPANY}','u0','U0','م','x',now())`,
      `INSERT INTO branches(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES ('${BRANCH}','${COMPANY}','A','A','أ',now())`,
      `INSERT INTO warehouses(id,"companyId","branchId",code,"nameEn","nameAr","isDefault","isActive","updatedAt") VALUES ('${W1}','${COMPANY}','${BRANCH}','W1','Main','رئيسي',true,true,now()),('${W2}','${COMPANY}','${BRANCH}','W2','Second','ثاني',false,true,now())`,
      `INSERT INTO accounts(id,"companyId",code,"nameEn","nameAr",type,"isPostable","isActive","updatedAt") VALUES ('99999999-9999-4999-8999-999999999911','${COMPANY}','1104','Inventory','المخزون','ASSET',true,true,now()),('99999999-9999-4999-8999-999999999912','${COMPANY}','5107','Inventory difference','فروق المخزون','EXPENSE',true,true,now())`,
      `INSERT INTO items(id,"companyId",code,"nameEn","nameAr",unit,"isStockTracked","requiresBatch","useFefo","salePrice","purchasePrice","updatedAt") VALUES('${ITEM_A}','${COMPANY}','I-A','Item A','صنف أ','piece',true,false,true,0,5,now()),('${ITEM_B}','${COMPANY}','I-B','Item B','صنف ب','piece',true,false,true,0,5,now())`,
      `INSERT INTO item_units(id,"itemId",unit,factor,"isActive","createdAt","updatedAt") VALUES ('${UNIT_A}','${ITEM_A}','piece',1,true,now(),now()),('${UNIT_B}','${ITEM_B}','piece',1,true,now(),now())`,
    ]) await prisma.$executeRawUnsafe(stmt);

    const audit = new AuditService(prisma as never);
    const costCenters = new CostCentersService(prisma as never, audit as never);
    const numbers = new DocumentNumberService();
    const periods = new FiscalPeriodsService(prisma as never, audit as never);
    service = new StockDocumentsService(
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
  });

  afterEach(async () => { await prisma.$disconnect(); });

  it('items in opposite order across two warehouses: no raw error, retries succeed, stock conserved', async () => {
    const seed = ROUNDS * 3 + 5;
    for (const [warehouseId, tag] of [[W1, 'w1'], [W2, 'w2']] as const) {
      const opening = await draft(`opp-open-${tag}-00000001`, warehouseId, [
        { itemId: ITEM_A, quantity: String(seed) },
        { itemId: ITEM_B, quantity: String(seed) },
      ]);
      await service.post(COMPANY, USER, opening.id);
    }

    let retried = 0;
    for (let round = 0; round < ROUNDS; round += 1) {
      const issueOne = await draft(`opp-issue-w1-${round}-00001`, W1, [
        { itemId: ITEM_A, quantity: '-3' },
        { itemId: ITEM_B, quantity: '-3' },
      ]);
      const issueTwo = await draft(`opp-issue-w2-${round}-00001`, W2, [
        { itemId: ITEM_B, quantity: '-3' },
        { itemId: ITEM_A, quantity: '-3' },
      ]);
      const results = await Promise.allSettled([
        service.post(COMPANY, USER, issueOne.id),
        service.post(COMPANY, USER, issueTwo.id),
      ]);
      for (const [index, result] of results.entries()) {
        if (result.status === 'fulfilled') continue;
        // A deadlock victim must arrive as the coded retry, never as a raw
        // database error; the client then retries and wins.
        // This spec calls the service directly, below the HTTP filter that turns
        // a database deadlock into the coded retry, so the victim arrives as the
        // database's own deadlock error. Anything else is a new failure mode, and
        // its text is shown so the log names it.
        const reason = result.reason as { response?: { code?: string }; code?: string; message?: string };
        const text = `${reason?.code ?? ''} ${reason?.message ?? ''}`;
        const isDeadlock = reason?.response?.code === 'CONCURRENT_UPDATE_RETRY' || /P2034|40P01|40001|deadlock detected|serialize/i.test(text);
        expect({ isDeadlock, text: isDeadlock ? '' : text.slice(0, 400) }).toEqual({ isDeadlock: true, text: '' });
        retried += 1;
        await service.post(COMPANY, USER, (index === 0 ? issueOne : issueTwo).id);
      }
    }

    // Every issue posted exactly once, in both warehouses, for both items.
    for (const w of [W1, W2]) {
      for (const item of [ITEM_A, ITEM_B]) {
        expect(await shelf(w, item)).toBe(seed - ROUNDS * 3);
      }
    }
    const posted = await prisma.stockDocument.count({ where: { companyId: COMPANY, status: 'POSTED' } });
    expect(posted).toBe(2 + ROUNDS * 2);
    // Informational only: how many rounds met a deadlock and were retried.
    console.log(`opposite-order rounds retried after deadlock: ${retried} of ${ROUNDS}`);
  });
});
