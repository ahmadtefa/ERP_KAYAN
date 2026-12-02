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
const INVENTORY = '99999999-9999-4999-8999-000000001104';
const DIFFERENCE = '99999999-9999-4999-8999-000000005107';

jest.setTimeout(120_000);
const vmReady =
  !!process.env.DATABASE_URL &&
  (process.execArgv.includes('--experimental-vm-modules') ||
    (process.env.NODE_OPTIONS ?? '').includes('--experimental-vm-modules'));

/// 570: a receipt reversed after later issues must not drag the shelf's average
/// cost below every price that was ever paid.
///
/// Receive 10 at 10, receive 10 at 20 - the shelf averages 15. Issue 5, which
/// leaves 15 units worth 225. Reverse the 200 receipt: taking the original cost
/// back out would leave 5 units worth 25, an average of 5 for goods that never
/// cost less than 10, and every later issue would price from nothing. The book
/// gives up what the shelf carries for those units (150) and the remaining 50
/// is a valuation recovery on the inventory-difference account, recorded on the
/// document itself.
(vmReady ? describe : describe.skip)('a reversed receipt is valued at the shelf average (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  let service: StockDocumentsService;

  const shelf = async () => {
    const rows = await prisma.$queryRawUnsafe<Array<{ quantity: string; value: string }>>(
      `SELECT quantity::text AS quantity, value::text AS value FROM warehouse_stock_balances
        WHERE "companyId"='${COMPANY}' AND "warehouseId"='${WAREHOUSE}' AND "itemId"='${ITEM}'`,
    );
    return { quantity: Number(rows[0]?.quantity ?? 0), value: Number(rows[0]?.value ?? 0) };
  };

  const draft = (key: string, quantity: string, unitCost?: string) =>
    service.create(COMPANY, BRANCH, USER, {
      idempotencyKey: key,
      kind: 'ADJUSTMENT',
      documentDate: '2026-12-01',
      toWarehouseId: WAREHOUSE,
      reason: 'Synthetic average test',
      lines: [{ itemId: ITEM, quantity, ...(unitCost ? { unitCost } : {}) }],
    } as never);

  beforeEach(async () => {
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
    await prisma.$executeRawUnsafe('TRUNCATE companies CASCADE');
    for (const stmt of [
      `INSERT INTO companies(id,code,"nameEn","nameAr","updatedAt") VALUES ('${COMPANY}','CO','Company','شركة',now())`,
      `INSERT INTO users(id,"companyId",username,"fullNameEn","fullNameAr","passwordHash","updatedAt") VALUES ('${USER}','${COMPANY}','u0','U0','م','x',now())`,
      `INSERT INTO branches(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES ('${BRANCH}','${COMPANY}','A','A','أ',now())`,
      `INSERT INTO warehouses(id,"companyId","branchId",code,"nameEn","nameAr","isDefault","isActive","updatedAt") VALUES ('${WAREHOUSE}','${COMPANY}','${BRANCH}','W1','Main','رئيسي',true,true,now())`,
      `INSERT INTO items(id,"companyId",code,"nameEn","nameAr",unit,"isStockTracked","requiresBatch","useFefo","salePrice","purchasePrice","updatedAt") VALUES('${ITEM}','${COMPANY}','I-1','Item','صنف','piece',true,false,true,4.25,4.25,now())`,
      `INSERT INTO item_units(id,"itemId",unit,factor,"isActive","createdAt","updatedAt") VALUES ('${UNIT}','${ITEM}','piece',1,true,now(),now())`,
      `INSERT INTO fiscal_periods(id,"companyId",code,"nameEn","nameAr","startDate","endDate",status,"updatedAt") VALUES ('dddddddd-dddd-4ddd-8ddd-dddddddddddd','${COMPANY}','FY26','Year','سنة','2026-01-01','2026-12-31','OPEN',now())`,
      `INSERT INTO accounts(id,"companyId",code,"nameEn","nameAr",type,"isPostable","isActive","updatedAt") VALUES ('${INVENTORY}','${COMPANY}','1104','Inventory','المخزون','ASSET',true,true,now())`,
      `INSERT INTO accounts(id,"companyId",code,"nameEn","nameAr",type,"isPostable","isActive","updatedAt") VALUES ('${DIFFERENCE}','${COMPANY}','5107','Inventory differences','فروق تقييم المخزون','EXPENSE',true,true,now())`,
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

  it('keeps the average at 15 and posts the 50 difference to inventory differences', async () => {
    const first = await draft('avg-receipt-0000001', '10', '10');
    await service.post(COMPANY, USER, first.id);
    const second = await draft('avg-receipt-0000002', '10', '20');
    await service.post(COMPANY, USER, second.id);
    expect(await shelf()).toEqual({ quantity: 20, value: 300 });

    const issue = await draft('avg-issue-00000001', '-5');
    await service.post(COMPANY, USER, issue.id);
    expect(await shelf()).toEqual({ quantity: 15, value: 225 });

    await service.reverse(COMPANY, USER, second.id);

    // 10 units leave at the shelf's average of 15, not at the 20 they came in
    // at: 5 units worth 75 remain, and the average stays 15.
    expect(await shelf()).toEqual({ quantity: 5, value: 75 });

    // The 50 the original entry took out and the shelf could not give back is
    // on the inventory-difference account, not missing.
    const recovery = await prisma.$queryRawUnsafe<Array<{ debit: string; credit: string }>>(
      `SELECT
         COALESCE(SUM(l.debit), 0)::text AS debit,
         COALESCE(SUM(l.credit), 0)::text AS credit
        FROM journal_lines l
        JOIN journal_entries e ON e.id = l."journalEntryId"
       WHERE e."companyId" = '${COMPANY}'
         AND e.description LIKE 'Reversal valuation recovery%'`,
    );
    expect(Number(recovery[0]?.debit ?? 0)).toBe(50);
    expect(Number(recovery[0]?.credit ?? 0)).toBe(50);

    // And the document says so, so nobody has to reconstruct it later.
    const document = await prisma.stockDocument.findFirst({ where: { id: second.id }, select: { notes: true } });
    expect(document?.notes ?? '').toContain('متوسط الرف الحالي');
    expect(document?.notes ?? '').toContain('50.0000');
  });

  it('a movement that empties the shelf while carrying out more value than it holds is refused, not silently zeroed', async () => {
    const receipt = await draft('zero-receipt-000001', '10', '10');
    await service.post(COMPANY, USER, receipt.id);
    expect(await shelf()).toEqual({ quantity: 10, value: 100 });

    // Ten units leave at 20 each: more value than the shelf holds. The quantity
    // reaches zero, so the old guard never ran and the shelf's value was set to
    // zero - a loss of 100 that reached no account.
    const ledger = new StockLedgerService();
    let refusal: { response?: { code?: string } } | null = null;
    try {
      await prisma.$transaction((tx) =>
        ledger.post(tx as never, {
          companyId: COMPANY, branchId: BRANCH, warehouseId: WAREHOUSE, itemId: ITEM,
          quantity: '-10', value: '-200',
        } as never),
      );
    } catch (error) {
      refusal = error as { response?: { code?: string } };
    }
    expect(refusal?.response?.code).toBe('STOCK_VALUE_NEGATIVE');
    // Nothing moved: the shelf still carries what it carried.
    expect(await shelf()).toEqual({ quantity: 10, value: 100 });
  });

  it('still lets an emptied shelf round to nothing', async () => {
    const receipt = await draft('zero-receipt-000002', '3', '0.3333');
    await service.post(COMPANY, USER, receipt.id);
    // Three units worth 0.9999 leave against a value of 1.0000: the shelf empties
    // a hundredth of a unit short, which is rounding, not a loss.
    const ledger = new StockLedgerService();
    await prisma.$transaction((tx) =>
      ledger.post(tx as never, {
        companyId: COMPANY, branchId: BRANCH, warehouseId: WAREHOUSE, itemId: ITEM,
        quantity: '-3', value: '-1',
      } as never),
    );
    const after = await shelf();
    expect(after.quantity).toBe(0);
    expect(after.value).toBe(0);
  });
});
