import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Module, ValidationPipe, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PGlite } from '@electric-sql/pglite';

import { AuditService } from '../../common/audit/audit.service';
import { ProblemDetailsFilter } from '../../common/filters/problem-details.filter';
import { validationExceptionFactory } from '../../common/validation/field-errors';
import { pglitePrisma } from '../../testing/pglite-adapter';
import { PosController } from './pos.controller';
import { PosService } from './pos.service';

/// `POST /pos/sales` against a real PostgreSQL engine (PGlite) built from the
/// project's own migrations, with the company holding two stores.
///
/// The one rule this suite exists for: a till sells from its own store and no
/// other. The office's store (مخزن حيان) is stocked; the till's store is empty.
///   * the sale is held with STOCK_SHORT, and the message says the item and
///     what the till's own store holds;
///   * nothing is booked: no invoice, no movement, and the office's store is
///     exactly as it was;
///   * a till that names the office's store in the request is refused outright
///     rather than redirected to it;
///   * with the goods on the till's own shelf the same sale goes through, and
///     the invoice it raises is written on the till's store.
///
/// The sales service is the office's own document writer and is stood in for
/// here: the subject is which store the till sells from, and that service has
/// suites of its own.

const COMPANY = '11111111-1111-4111-8111-111111111111';
const BRANCH = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';
/// The till's own shelf, and the office's store that holds the same goods.
const WH_SHOP = '44444444-4444-4444-8444-444444444444';
const WH_HAYAN = '55555555-5555-4555-8555-555555555555';
const ITEM = '66666666-6666-4666-8666-666666666666';
const CUSTOMER = '77777777-7777-4777-8777-777777777777';
const CASH = '88888888-8888-4888-8888-888888888888';
const DEVICE = '99999999-9999-4999-8999-999999999999';
const INVOICE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const migrationsDir = join(process.cwd(), 'prisma', 'migrations');
const CASH_ACCOUNT = `99999999-9999-4999-8999-${'1101'.padStart(12, '0')}`;
const today = () => new Date().toISOString().slice(0, 10);

async function freshDatabase(): Promise<PGlite> {
  const db = new PGlite();
  const dirs = readdirSync(migrationsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  for (const dir of dirs) {
    let sql: string;
    try {
      sql = readFileSync(join(migrationsDir, dir, 'migration.sql'), 'utf8');
    } catch {
      continue;
    }
    await db.exec(sql);
  }

  await db.exec(`
    INSERT INTO companies (id, code, "nameEn", "nameAr", "updatedAt")
    VALUES ('${COMPANY}', 'CO', 'Co', 'شركة', now());

    INSERT INTO branches (id, "companyId", code, "nameEn", "nameAr", "updatedAt")
    VALUES ('${BRANCH}', '${COMPANY}', 'BR', 'Branch', 'فرع', now());

    INSERT INTO warehouses (id, "companyId", "branchId", code, "nameEn", "nameAr", "isDefault", "isActive", "updatedAt")
    VALUES ('${WH_SHOP}', '${COMPANY}', '${BRANCH}', 'POS-01', 'Till 1 store', 'مخزن نقطة بيع 1', false, true, now());

    INSERT INTO warehouses (id, "companyId", "branchId", code, "nameEn", "nameAr", "isDefault", "isActive", "updatedAt")
    VALUES ('${WH_HAYAN}', '${COMPANY}', '${BRANCH}', 'HAYAN', 'Hayan store', 'مخزن حيان', true, true, now());

    INSERT INTO accounts (id, "companyId", code, "nameEn", "nameAr", type, "isPostable", "isActive", "updatedAt")
    VALUES ('${CASH_ACCOUNT}', '${COMPANY}', '1101', 'Cash on hand', 'النقدية بالصندوق', 'ASSET', true, true, now());

    INSERT INTO cash_accounts (id, "companyId", "branchId", code, "nameEn", "nameAr", "accountId", kind, "isActive", "updatedAt")
    VALUES ('${CASH}', '${COMPANY}', '${BRANCH}', 'CASH-01', 'Drawer 1', 'خزنة 1', '${CASH_ACCOUNT}', 'CASH', true, now());

    INSERT INTO customers (id, "companyId", code, "nameEn", "nameAr", "isActive", "updatedAt")
    VALUES ('${CUSTOMER}', '${COMPANY}', 'C-POS', 'Walk-in', 'عميل نقدي', true, now());

    INSERT INTO users (id, "companyId", username, "fullNameEn", "fullNameAr", "passwordHash", "updatedAt")
    VALUES ('${USER}', '${COMPANY}', 'pos-pos-01', 'Till 1', 'جهاز 1', 'x', now());

    INSERT INTO items (id, "companyId", code, "nameEn", "nameAr", unit, "isStockTracked",
                       "requiresBatch", "useFefo", "allowExpiredIssue", "salePrice", "updatedAt")
    VALUES ('${ITEM}', '${COMPANY}', 'IT-1', 'Tea', 'شاي', 'قطعة', true,
            false, false, false, 10, now());

    INSERT INTO pos_devices (id, "companyId", "branchId", code, "nameAr", "nameEn", "warehouseId",
                             "cashAccountId", "customerId", "userId", "allowOverIssue", "updatedAt")
    VALUES ('${DEVICE}', '${COMPANY}', '${BRANCH}', 'POS-01', 'كاشير 1', 'Till 1', '${WH_SHOP}',
            '${CASH}', '${CUSTOMER}', '${USER}', false, now());

    -- The goods are in the office's store. The till's own shelf is empty.
    INSERT INTO warehouse_stock_balances ("companyId", "branchId", "warehouseId", "itemId", quantity, value, "updatedAt")
    VALUES ('${COMPANY}', '${BRANCH}', '${WH_HAYAN}', '${ITEM}', 12, 120, now());

    INSERT INTO warehouse_stock_balances ("companyId", "branchId", "warehouseId", "itemId", quantity, value, "updatedAt")
    VALUES ('${COMPANY}', '${BRANCH}', '${WH_SHOP}', '${ITEM}', 0, 0, now());
  `);
  return db;
}

const vmLacksDynamicImport = !(
  process.execArgv.includes('--experimental-vm-modules') ||
  (process.env.NODE_OPTIONS ?? '').includes('--experimental-vm-modules')
);

(vmLacksDynamicImport ? describe.skip : describe)('a till sells from its own store only (real HTTP, PGlite)', () => {
  jest.setTimeout(180_000);
  let db: PGlite;
  let app: INestApplication;
  let base = '';
  let seq = 0;
  const raised: Array<{ dto: any }> = [];

  const balance = async (warehouseId: string): Promise<number> => {
    const rows = await db.query<{ quantity: string }>(
      `SELECT quantity FROM warehouse_stock_balances WHERE "warehouseId" = $1 AND "itemId" = $2`,
      [warehouseId, ITEM],
    );
    return Number(rows.rows[0]?.quantity ?? -1);
  };
  const count = async (sql: string): Promise<number> => {
    const rows = await db.query<{ n: number }>(sql);
    return Number(rows.rows[0]?.n ?? 0);
  };

  beforeAll(async () => {
    db = await freshDatabase();
    const prisma = pglitePrisma(db as never);
    const audit = new AuditService(prisma as never);
    // The office's own invoice writer, stood in for: it records what it was
    // asked to raise, on which store, and writes the row the till's sale is
    // then stamped onto.
    const sales = {
      createInTransaction: async (companyId: string, branchId: string, _userId: string, dto: any, tx: any) => {
        raised.push({ dto });
        await tx.salesInvoice.create({
          data: {
            id: INVOICE,
            companyId,
            branchId,
            warehouseId: dto.warehouseId,
            invoiceNumber: 'SI-0001',
            invoiceDate: new Date(dto.invoiceDate),
            customerId: dto.customerId,
            status: 'DRAFT',
            currency: 'EGP',
            subTotal: '20.0000',
            taxAmount: '0.0000',
            totalAmount: '20.0000',
            paidAmount: '0.0000',
            costOfGoods: '0.0000',
            documentType: 'INVOICE',
          },
        });
        return { id: INVOICE, invoiceNumber: 'SI-0001', totalAmount: { toString: () => '20.0000' } };
      },
      post: async () => undefined,
    };
    const service = new PosService(
      prisma as never,
      sales as never,
      { create: async () => { throw new Error('the shelf covers this sale; no adjustment should be made'); } } as never,
      {} as never,
      { raiseSafely: async () => undefined } as never,
      audit as never,
      {} as never,
      {} as never,
      {} as never,
    );

    @Module({
      controllers: [PosController],
      providers: [{ provide: PosService, useValue: service }],
    })
    class M {}

    app = await NestFactory.create(M, { logger: false });
    app.use((req: any, _res: any, next: () => void) => {
      req.user = {
        userId: USER,
        username: 'pos-pos-01',
        companyId: COMPANY,
        branchId: BRANCH,
        isSuperAdmin: false,
        permissions: ['pos.device'],
        roles: [],
      };
      next();
    });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true, exceptionFactory: validationExceptionFactory }),
    );
    app.useGlobalFilters(new ProblemDetailsFilter());
    await app.listen(0, '127.0.0.1');
    base = (await app.getUrl()).replace('[::1]', '127.0.0.1');
  });

  afterAll(async () => {
    await app?.close();
    await db?.close();
  });

  /// Exactly what the Lite till sends: its own key, its clock, positive
  /// quantities in strings, and the price the customer was told.
  const sell = async (overrides: Record<string, unknown> = {}) => {
    seq += 1;
    const res = await fetch(`${base}/api/v1/pos/sales`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        batchKey: `B-${seq}`,
        sales: [
          {
            clientKey: `POS-01-L${seq}-1`,
            invoiceDate: today(),
            lines: [{ itemId: ITEM, quantity: '2', unitPrice: '10' }],
            ...overrides,
          },
        ],
      }),
    });
    return { status: res.status, body: await res.json() };
  };

  it('holds the sale when the goods are only in the office store, and says what this shelf holds', async () => {
    const before = { shop: await balance(WH_SHOP), hayan: await balance(WH_HAYAN) };
    const answer = await sell();

    expect(answer.status).toBe(201);
    const sale = answer.body.sales[0];
    expect(sale).toMatchObject({ status: 'HELD', reason: 'STOCK_SHORT', invoiceId: null });
    // The item and this till's own balance, in the words the cashier reads.
    expect(sale.message).toContain('IT-1');
    expect(sale.message).toContain('شاي');
    expect(sale.message).toContain('المتاح في مخزن الجهاز 0.0000');
    // Nothing was booked anywhere, and the office's store still holds its 12.
    expect(raised).toHaveLength(0);
    expect(await balance(WH_SHOP)).toBe(before.shop);
    expect(await balance(WH_HAYAN)).toBe(before.hayan);
    expect(await count(`SELECT count(*)::int AS n FROM sales_invoices`)).toBe(0);
    expect(await count(`SELECT count(*)::int AS n FROM stock_movements`)).toBe(0);
    // Held, not lost: the till's figures are kept so the sale can be answered again.
    expect(await count(`SELECT count(*)::int AS n FROM pos_sales WHERE status = 'HELD'`)).toBe(1);
  });

  it('refuses a sale that names another store instead of taking its goods', async () => {
    const before = await balance(WH_HAYAN);
    const answer = await sell({ warehouseId: WH_HAYAN });

    expect(answer.status).toBe(400);
    expect(answer.body.code).toBe('POS_OTHER_WAREHOUSE');
    expect(raised).toHaveLength(0);
    expect(await balance(WH_HAYAN)).toBe(before);
  });

  it('books the same sale once the goods are on the till own shelf, on that shelf', async () => {
    await db.exec(
      `UPDATE warehouse_stock_balances SET quantity = 10, value = 100
       WHERE "warehouseId" = '${WH_SHOP}' AND "itemId" = '${ITEM}'`,
    );
    const hayanBefore = await balance(WH_HAYAN);
    const answer = await sell();

    expect(answer.status).toBe(201);
    expect(answer.body.sales[0]).toMatchObject({ status: 'SYNCED', invoiceNumber: 'SI-0001' });
    // The invoice was raised on the till's store, and the balance of that
    // store came back with the answer, so the till shows it without asking
    // again. (The stand-in invoice writer books no movement, so the number is
    // the shelf as it stands; the real writer's own suite proves the drop.)
    expect(raised).toHaveLength(1);
    expect(raised[0].dto.warehouseId).toBe(WH_SHOP);
    expect(answer.body.sales[0].stock).toEqual([{ itemId: ITEM, quantity: '10.0000' }]);
    // The office's store was not touched by a sale that was not its own.
    expect(await balance(WH_HAYAN)).toBe(hayanBefore);
  });
});
