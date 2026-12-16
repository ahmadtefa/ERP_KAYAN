import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

import { PosService } from './pos.service';

/// One sale, sent twice at the same moment, against a real PostgreSQL engine.
///
/// The till retries on a timeout, and a retry can arrive while the first send
/// is still being booked. The guard is the database's own unique index
/// `sales_invoice_pos_client_key` (migration 20261205180000_pos_devices): the
/// request that loses the insert reads the winner's invoice and answers with
/// it, so one sale is one invoice however the two arrive.
///
/// PGlite, which the other point-of-sale suites use, runs one connection, so it
/// cannot produce this race at all - hence a real server here.
const COMPANY = '11111111-1111-4111-8111-111111111111';
const BRANCH = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';
const WAREHOUSE = '44444444-4444-4444-8444-444444444444';
const ITEM = '66666666-6666-4666-8666-666666666666';
const CUSTOMER = '77777777-7777-4777-8777-777777777777';
const CASH = '88888888-8888-4888-8888-888888888888';
const BANK = '99999999-9999-4999-8999-999999999998';
const CASH_BOX = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const BANK_BOX = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const DEVICE = '99999999-9999-4999-8999-999999999999';

jest.setTimeout(120_000);

const ready = !!process.env.DATABASE_URL;

/// The sales service, reduced to the one thing this suite is about: writing the
/// invoice row that carries the till's key. Everything else about a sales
/// invoice has suites of its own.
function salesStub(prisma: any) {
  let issued = 0;
  return {
    createInTransaction: async (
      companyId: string,
      branchId: string,
      _userId: string,
      dto: any,
      tx: any,
    ) => {
      issued += 1;
      // A real Prisma write, so a duplicate key raises the same P2002 the
      // program sees in production instead of a hand-made error object.
      return tx.salesInvoice.create({
        data: {
          companyId,
          branchId,
          invoiceNumber: `SI-POS-${issued}`,
          invoiceDate: new Date('2026-12-16'),
          customerId: dto.customerId,
          status: 'DRAFT',
          documentType: 'INVOICE',
          currency: 'EGP',
          subTotal: dto.lines[0].unitPrice,
          taxAmount: 0,
          totalAmount: dto.lines[0].unitPrice,
          paidAmount: 0,
          costOfGoods: 0,
          posDeviceId: dto.posDeviceId,
          clientKey: dto.clientKey,
          clientKeyHash: dto.clientKeyHash,
          updatedAt: new Date(),
        },
        select: { id: true, invoiceNumber: true, totalAmount: true },
      });
    },
    post: async () => undefined,
  };
}

(ready ? describe : describe.skip)('one till sale sent twice at the same moment', () => {
  let prisma: any;
  let service: PosService;
  const run = (sql: string) => prisma.$executeRawUnsafe(sql);

  const sale = (clientKey: string, quantity = 1) => ({
    clientKey,
    batchKey: `B-${clientKey}`,
    soldAt: '2026-12-16T09:00:00.000Z',
    invoiceDate: '2026-12-16',
    customerId: CUSTOMER,
    lines: [{ itemId: ITEM, quantity: String(quantity), unitPrice: '10' }],
    receiptNumber: `R-${clientKey}`,
  });

  beforeAll(async () => {
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
    await run('TRUNCATE companies CASCADE');
    await run(`INSERT INTO companies(id,code,"nameEn","nameAr","updatedAt") VALUES ('${COMPANY}','CO','Company','شركة',now())`);
    await run(`INSERT INTO branches(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES ('${BRANCH}','${COMPANY}','A','A','أ',now())`);
    await run(`INSERT INTO warehouses(id,"companyId","branchId",code,"nameEn","nameAr","isDefault","isActive","updatedAt") VALUES ('${WAREHOUSE}','${COMPANY}','${BRANCH}','W','Store','مخزن',true,true,now())`);
    await run(`INSERT INTO users(id,"companyId",username,"fullNameEn","fullNameAr","passwordHash","updatedAt") VALUES ('${USER}','${COMPANY}','till','Till','كاشير','x',now())`);
    await run(`INSERT INTO customers(id,"companyId",code,"nameEn","nameAr","isActive","updatedAt") VALUES ('${CUSTOMER}','${COMPANY}','C-1','Cash customer','عميل نقدي',true,now())`);
    await run(`INSERT INTO items(id,"companyId",code,"nameEn","nameAr",unit,"isStockTracked","salePrice","purchasePrice","updatedAt") VALUES ('${ITEM}','${COMPANY}','IT-1','Milk','حليب','piece',true,10,5,now())`);
    await run(`INSERT INTO accounts(id,"companyId",code,"nameEn","nameAr",type,"isPostable","isActive","updatedAt") VALUES ('${CASH}','${COMPANY}','1101','Cash','نقدية','ASSET',true,true,now()), ('${BANK}','${COMPANY}','1102','Bank','بنك','ASSET',true,true,now())`);
    // The till's boxes are cash accounts, each pointing at a chart account.
    await run(`INSERT INTO cash_accounts(id,"companyId","branchId",code,"nameEn","nameAr",kind,"accountId","updatedAt")
      VALUES ('${CASH_BOX}','${COMPANY}','${BRANCH}','CASH1','Cash box','خزنة','CASH','${CASH}',now()),
             ('${BANK_BOX}','${COMPANY}','${BRANCH}','BANK1','Bank','بنك','BANK','${BANK}',now())`);
    await run(`INSERT INTO pos_devices(id,"companyId","branchId","warehouseId","userId",code,"nameAr","nameEn","cashAccountId","bankAccountId","customerId","updatedAt")
      VALUES ('${DEVICE}','${COMPANY}','${BRANCH}','${WAREHOUSE}','${USER}','T1','كاشير','Till','${CASH_BOX}','${BANK_BOX}','${CUSTOMER}',now())`);
    await run(`INSERT INTO warehouse_stock_balances("companyId","branchId","warehouseId","itemId",quantity,value,"updatedAt")
      VALUES ('${COMPANY}','${BRANCH}','${WAREHOUSE}','${ITEM}',50,250,now())`);
    await run(`INSERT INTO stock_balances("companyId","branchId","itemId",quantity,value,"updatedAt")
      VALUES ('${COMPANY}','${BRANCH}','${ITEM}',50,250,now())`);
    const stub = salesStub(prisma);
    service = new PosService(
      prisma as never,
      stub as never,
      {} as never,
      {} as never,
      { raiseSafely: async () => undefined } as never,
      { record: async () => undefined, recordRequired: async () => undefined } as never,
      {} as never,
      {} as never,
      {} as never,
    );
  });

  afterAll(async () => { await prisma.$disconnect(); });

  it('books one invoice for two identical sends that arrive together', async () => {
    const key = `T1-${Date.now()}`;
    const [first, second] = await Promise.all([
      service.syncSales(COMPANY, USER, { batchKey: `B1-${key}`, sales: [sale(key)] } as never),
      service.syncSales(COMPANY, USER, { batchKey: `B2-${key}`, sales: [sale(key)] } as never),
    ]);

    const rows = await prisma.$queryRawUnsafe(
      `SELECT id, "invoiceNumber" FROM sales_invoices WHERE "companyId"='${COMPANY}' AND "posDeviceId"='${DEVICE}' AND "clientKey"='${key}'`,
    );
    expect(rows).toHaveLength(1);
    // Both sends answer with the same invoice, whichever of them booked it.
    expect(first.sales[0].invoiceId).toBe(second.sales[0].invoiceId);
    expect(first.sales[0].invoiceId).toBe(rows[0].id);
    expect(first.sales[0].status).toBe('SYNCED');
    expect(second.sales[0].status).toBe('SYNCED');
    // And the sale is recorded once on the till's own book too.
    const seen = await prisma.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM pos_sales WHERE "companyId"='${COMPANY}' AND "deviceId"='${DEVICE}' AND "clientKey"='${key}'`,
    );
    expect(Number(seen[0].n)).toBe(1);
  });

  it('refuses the same key with different content, and books nothing new', async () => {
    const key = `T1-D-${Date.now()}`;
    const before = await prisma.$queryRawUnsafe(`SELECT count(*)::int AS n FROM sales_invoices WHERE "companyId"='${COMPANY}'`);
    const answer = await service.syncSales(COMPANY, USER, { batchKey: `B3-${key}`, sales: [sale(key, 1)] } as never);
    expect(answer.sales[0].status).toBe('SYNCED');

    const changed = await service.syncSales(COMPANY, USER, { batchKey: `B4-${key}`, sales: [sale(key, 3)] } as never);
    expect(changed.sales[0].status).toBe('REFUSED');
    expect(changed.sales[0].reason).toBe('POS_CLIENT_KEY_REUSED');

    const after = await prisma.$queryRawUnsafe(`SELECT count(*)::int AS n FROM sales_invoices WHERE "companyId"='${COMPANY}'`);
    expect(Number(after[0].n)).toBe(Number(before[0].n) + 1);
  });
});
