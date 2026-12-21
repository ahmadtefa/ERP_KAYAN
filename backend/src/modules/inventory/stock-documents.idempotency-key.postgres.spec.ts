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

const vmReady =
  !!process.env.DATABASE_URL &&
  (process.execArgv.includes('--experimental-vm-modules') ||
    (process.env.NODE_OPTIONS ?? '').includes('--experimental-vm-modules'));

/// How long a request key may be, at the place where it is stored.
///
/// The order-creation identity contract allows 16 to 128 characters, and the
/// table that records the identity of a creation already stores 128. The
/// document column was 120, so a key of 121-128 characters passed every check
/// and then failed at the row: the shop's issue voucher carried a 123-character
/// key and the program answered "value too long" instead of booking the goods.
/// These cases pin both halves: the longest key the contract allows is stored
/// as it was sent, and the one character past it is refused in Arabic before
/// anything is written.
(vmReady ? describe : describe.skip)('a stock document request key of 128 characters (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  let service: StockDocumentsService;

  /// A key of exactly `length` characters that satisfies the contract's
  /// character set (letters, digits, dot, colon, underscore, hyphen).
  const keyOf = (length: number): string => {
    const stem = 'issue-';
    return `${stem}${'a'.repeat(length - stem.length)}`;
  };

  const createWith = (idempotencyKey: string) =>
    service.create(COMPANY, BRANCH, USER, {
      idempotencyKey,
      kind: 'ADJUSTMENT',
      documentDate: '2026-12-21',
      toWarehouseId: WAREHOUSE,
      reason: 'مفتاح طويل',
      lines: [{ itemId: ITEM, quantity: '1' }],
    } as never);

  const storedKeys = async () => {
    const rows = await prisma.$queryRawUnsafe<Array<{ key: string | null; id: string }>>(
      `SELECT "idempotencyKey" AS key, id FROM stock_documents WHERE "companyId" = '${COMPANY}' ORDER BY "createdAt" ASC`,
    );
    return rows;
  };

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
      `INSERT INTO stock_balances("companyId","branchId","itemId",quantity,value,"updatedAt") VALUES ('${COMPANY}','${BRANCH}','${ITEM}',50,212.5000,now())`,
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

  afterEach(async () => {
    await prisma.$disconnect();
  });

  it('stores a 128-character key exactly as it was sent', async () => {
    const key = keyOf(128);
    expect(key).toHaveLength(128);

    const created = await createWith(key);
    expect(created).toBeTruthy();

    const rows = await storedKeys();
    expect(rows).toHaveLength(1);
    expect(rows[0].key).toBe(key);
    expect(rows[0].key).toHaveLength(128);
    // The identity record beside the document holds the same key.
    const requests = await prisma.$queryRawUnsafe<Array<{ requestKey: string }>>(
      `SELECT "requestKey" FROM stock_document_creation_requests WHERE "companyId" = '${COMPANY}'`,
    );
    expect(requests.map((row) => row.requestKey)).toEqual([key]);
  });

  it('answers a retry with the same key with the same document, not a second one', async () => {
    const key = keyOf(128);
    const first = await createWith(key);
    const retry = await createWith(key);
    expect((retry as { id: string }).id).toBe((first as { id: string }).id);
    expect(await storedKeys()).toHaveLength(1);
  });

  it('refuses 129 characters in Arabic, and writes nothing', async () => {
    const key = keyOf(129);
    expect(key).toHaveLength(129);

    let refusal: { code?: string; message?: string } | null = null;
    try {
      await createWith(key);
    } catch (error) {
      refusal = (error as { getResponse?: () => { code?: string; message?: string } }).getResponse?.() ?? null;
    }

    expect(refusal?.code).toBe('IDEMPOTENCY_KEY_INVALID');
    // The words the person reads: Arabic, and it says the limit.
    expect(refusal?.message).toMatch(/[\u0600-\u06FF]/);
    expect(refusal?.message).toContain('١٢٨');
    expect(refusal?.message).toContain('مفيش مستند اتسجل');
    // Nothing reached the tables: no document and no creation request.
    expect(await storedKeys()).toHaveLength(0);
    const requests = await prisma.$queryRawUnsafe<Array<{ requestKey: string }>>(
      `SELECT "requestKey" FROM stock_document_creation_requests WHERE "companyId" = '${COMPANY}'`,
    );
    expect(requests).toHaveLength(0);
  });
});
