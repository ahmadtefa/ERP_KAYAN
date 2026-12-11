import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Module, ValidationPipe, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PGlite } from '@electric-sql/pglite';

import { AccountMapService } from '../accounting/account-map.service';
import { CostCentersService } from '../accounting/cost-centers.service';
import { DocumentNumberService } from '../accounting/document-number.service';
import { FiscalPeriodsService } from '../accounting/fiscal-periods.service';
import { PostingService } from '../accounting/posting.service';
import { AuditService } from '../../common/audit/audit.service';
import { ProblemDetailsFilter } from '../../common/filters/problem-details.filter';
import { validationExceptionFactory } from '../../common/validation/field-errors';
import { StockLedgerService } from '../../common/warehouse/stock-ledger.service';
import { WarehouseService } from '../../common/warehouse/warehouse.service';
import { CashVouchersService } from '../cash/cash-vouchers.service';
import { ReturnsService } from '../returns/returns.service';
import { pglitePrisma } from '../../testing/pglite-adapter';
import { PosController } from './pos.controller';
import { PosService } from './pos.service';

/// `POST /pos/returns` from a till, on a real PostgreSQL engine (PGlite) built
/// from the project's own migrations, then the stock ledger read back with
/// plain SQL.
///
/// What this suite answers, in the order a shop asks it:
///   * does the return find its sale by the `saleClientKey` the till printed?
///   * does it write a stock movement, on which warehouse, and in which
///     direction?
///   * does the warehouse balance actually go back up, and does another
///     warehouse stay untouched?
///   * a resend of the same return: one credit note, one movement, no double.
///   * a return whose sale never arrived: it waits (PENDING), writes nothing.
///
/// The sale itself is seeded as the rows a posted till sale leaves behind
/// (invoice POSTED, its OUT movement, the `pos_sales` row with the sale key):
/// the suite is about the return leg, and the sale leg is proved by the
/// acceptance run. The cash refund voucher is exercised through the real
/// service; its own posting is not the subject here.

const COMPANY = '11111111-1111-4111-8111-111111111111';
const BRANCH = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';
/// The shelf this till sells from, and the office's own warehouse: the two
/// must never be confused for one another.
const WH_SHOP = '44444444-4444-4444-8444-444444444444';
const WH_HAYAN = '55555555-5555-4555-8555-555555555555';
const ITEM = '66666666-6666-4666-8666-666666666666';
const CUSTOMER = '77777777-7777-4777-8777-777777777777';
const CASH = '88888888-8888-4888-8888-888888888888';
const DEVICE = '99999999-9999-4999-8999-999999999999';
const INVOICE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const LINE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const POS_SALE = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const SALE_MOVEMENT = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

/// One fixed till clock for every send: a resend is the same request, and the
/// office refuses a key that comes back with different content.
const RETURNED_AT = new Date().toISOString();
const SALE_KEY = 'POS-01-L1-1';
const RETURN_KEY = 'POS-01-R1-1';

const migrationsDir = join(process.cwd(), 'prisma', 'migrations');

function accountId(code: string): string {
  return `99999999-9999-4999-8999-${code.padStart(12, '0')}`;
}

const ACCOUNTS: Array<[string, string, string]> = [
  ['1101', 'Cash on hand', 'ASSET'],
  ['1103', 'Accounts receivable', 'ASSET'],
  ['1104', 'Inventory', 'ASSET'],
  ['2101', 'Accounts payable', 'LIABILITY'],
  ['2103', 'VAT payable', 'LIABILITY'],
  ['4101', 'Sales revenue', 'REVENUE'],
  ['4102', 'Sales returns', 'REVENUE'],
  ['5101', 'Cost of goods sold', 'EXPENSE'],
];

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

  const accountRows = ACCOUNTS.map(
    ([code, nameEn, type]) => `
    INSERT INTO accounts (id, "companyId", code, "nameEn", "nameAr", type, "isPostable", "isActive", "updatedAt")
    VALUES ('${accountId(code)}', '${COMPANY}', '${code}', '${nameEn}', '${nameEn}', '${type}', true, true, now());`,
  ).join('');

  const day = today();
  await db.exec(`
    INSERT INTO companies (id, code, "nameEn", "nameAr", "updatedAt")
    VALUES ('${COMPANY}', 'CO', 'Co', 'شركة', now());

    INSERT INTO branches (id, "companyId", code, "nameEn", "nameAr", "updatedAt")
    VALUES ('${BRANCH}', '${COMPANY}', 'BR', 'Branch', 'فرع', now());

    INSERT INTO warehouses (id, "companyId", "branchId", code, "nameEn", "nameAr", "isDefault", "isActive", "updatedAt")
    VALUES ('${WH_SHOP}', '${COMPANY}', '${BRANCH}', 'POS-01', 'Till 1 store', 'مخزن نقطة بيع 1', false, true, now());

    INSERT INTO warehouses (id, "companyId", "branchId", code, "nameEn", "nameAr", "isDefault", "isActive", "updatedAt")
    VALUES ('${WH_HAYAN}', '${COMPANY}', '${BRANCH}', 'HAYAN', 'Hayan store', 'مخزن حيان', true, true, now());

    ${accountRows}

    INSERT INTO cash_accounts (id, "companyId", "branchId", code, "nameEn", "nameAr", "accountId", kind, "isActive", "updatedAt")
    VALUES ('${CASH}', '${COMPANY}', '${BRANCH}', 'CASH-01', 'Drawer 1', 'خزنة 1', '${accountId('1101')}', 'CASH', true, now());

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
            '${CASH}', '${CUSTOMER}', '${USER}', true, now());

    -- The sale the return returns: 5 pieces, posted, its stock already out of
    -- the till's own warehouse.
    INSERT INTO sales_invoices (id, "companyId", "branchId", "warehouseId", "invoiceNumber", "invoiceDate",
                                "customerId", status, currency, "subTotal", "taxAmount", "totalAmount",
                                "paidAmount", "costOfGoods", "documentType", "updatedAt")
    VALUES ('${INVOICE}', '${COMPANY}', '${BRANCH}', '${WH_SHOP}', 'SI-0001', '${day}',
            '${CUSTOMER}', 'POSTED', 'EGP', 50, 0, 50, 0, 30, 'INVOICE', now());

    INSERT INTO sales_invoice_lines (id, "invoiceId", "lineNumber", "itemId", description, quantity,
                                     "unitPrice", "taxRate", "taxAmount", "lineTotal", "unitCost", "costTotal",
                                     "returnedQuantity")
    VALUES ('${LINE}', '${INVOICE}', 1, '${ITEM}', 'شاي', 5, 10, 0, 0, 50, 6, 30, 0);

    INSERT INTO pos_sales (id, "companyId", "deviceId", "clientKey", "payloadHash", status, "invoiceId",
                           "soldAt", "totalAmount", "cashAmount", "updatedAt")
    VALUES ('${POS_SALE}', '${COMPANY}', '${DEVICE}', '${SALE_KEY}', 'seeded', 'SYNCED', '${INVOICE}',
            now(), 50, 50, now());

    INSERT INTO stock_movements (id, "companyId", "branchId", "warehouseId", "itemId", "movementDate",
                                 direction, quantity, "unitCost", "totalCost", "referenceType", "createdAt")
    VALUES ('${SALE_MOVEMENT}', '${COMPANY}', '${BRANCH}', '${WH_SHOP}', '${ITEM}', '${day}', 'OUT', 5, 6, 30, 'SALES_INVOICE', now());

    INSERT INTO warehouse_stock_balances ("companyId", "branchId", "warehouseId", "itemId", quantity, value, "updatedAt")
    VALUES ('${COMPANY}', '${BRANCH}', '${WH_SHOP}', '${ITEM}', 0, 0, now());

    INSERT INTO warehouse_stock_balances ("companyId", "branchId", "warehouseId", "itemId", quantity, value, "updatedAt")
    VALUES ('${COMPANY}', '${BRANCH}', '${WH_HAYAN}', '${ITEM}', 0, 0, now());
  `);
  return db;
}

const vmLacksDynamicImport = !(
  process.execArgv.includes('--experimental-vm-modules') ||
  (process.env.NODE_OPTIONS ?? '').includes('--experimental-vm-modules')
);

(vmLacksDynamicImport ? describe.skip : describe)('POST /pos/returns moves the goods back (real HTTP, PGlite)', () => {
  jest.setTimeout(180_000);
  let db: PGlite;
  let app: INestApplication;
  let base = '';
  let serviceRef: any;

  const balance = async (warehouseId: string): Promise<number> => {
    const rows = await db.query<{ quantity: string }>(
      `SELECT quantity FROM warehouse_stock_balances WHERE "warehouseId" = $1 AND "itemId" = $2`,
      [warehouseId, ITEM],
    );
    return Number(rows.rows[0]?.quantity ?? -1);
  };
  const returnMovements = async (): Promise<Array<{ direction: string; quantity: string; warehouseId: string }>> => {
    const rows = await db.query<{ direction: string; quantity: string; warehouseId: string }>(
      `SELECT direction, quantity, "warehouseId" FROM stock_movements WHERE "referenceType" = 'SALES_RETURN'`,
    );
    return rows.rows;
  };
  const creditNotes = async (): Promise<Array<{ status: string; warehouseId: string }>> => {
    const rows = await db.query<{ status: string; warehouseId: string }>(
      `SELECT status, "warehouseId" FROM sales_invoices WHERE "documentType" = 'CREDIT_NOTE'`,
    );
    return rows.rows;
  };

  beforeAll(async () => {
    db = await freshDatabase();
    const prisma = pglitePrisma(db as never);
    const audit = new AuditService(prisma as never);
    const numbers = new DocumentNumberService();
    const accounts = new AccountMapService();
    const posting = new PostingService(
      numbers,
      new FiscalPeriodsService(prisma as never, audit as never),
      new CostCentersService(prisma as never, audit as never),
    );
    const warehouses = new WarehouseService(prisma as never, audit as never);
    const ledger = new StockLedgerService();
    const returns = new ReturnsService(prisma as never, numbers, posting, accounts, audit as never, warehouses, ledger);
    const cashVouchers = new CashVouchersService(prisma as never, numbers, posting, accounts, audit as never);
    // The sale's own cash receipt, exactly as the till's sale posts it: the
    // drawer holds the money the return will hand back. Without it a refund is
    // a payment out of an empty box, which the office refuses on purpose.
    const receipt = (await cashVouchers.create(
      COMPANY,
      BRANCH,
      USER,
      {
        kind: 'RECEIPT',
        cashAccountId: CASH,
        voucherDate: today(),
        amount: '50.0000',
        customerId: CUSTOMER,
        reference: 'POS-01-L1-1:CASH',
        description: 'POS POS-01 L1-1',
        allocations: [{ salesInvoiceId: INVOICE, amount: '50.0000' }],
      },
      { canApprove: true },
    )) as { id: string };
    await cashVouchers.post(COMPANY, USER, receipt.id);
    // The return leg never touches the sales service, the stock documents, the
    // transfer engine or the notification centre: those are the sale's and the
    // office's own paths, and are proved by their own suites.
    const service = new PosService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      { record: async () => undefined } as never,
      audit as never,
      cashVouchers,
      {} as never,
      returns,
    );

    @Module({
      controllers: [PosController],
      providers: [{ provide: PosService, useValue: service }],
    })
    class M {}

    serviceRef = service;
    app = await NestFactory.create(M, { logger: ['error'] });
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

  /// Exactly what the Lite till sends: its own key, the sale's key, the till's
  /// clock, positive quantities, and the money it handed back.
  const sendReturn = async (overrides: Record<string, unknown> = {}) => {
    const body = {
      batchKey: `${RETURN_KEY}-B1`,
      returns: [
        {
          clientKey: RETURN_KEY,
          saleClientKey: SALE_KEY,
          returnedAt: RETURNED_AT,
          lines: [{ itemId: ITEM, quantity: '2' }],
          ...overrides,
        },
      ],
    };
    const res = await fetch(`${base}/api/v1/pos/returns`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* the assertion below prints the raw body */
    }
    return { status: res.status, json, text };
  };

  it('1. the sale left the till store empty and the office store untouched', async () => {
    expect(await balance(WH_SHOP)).toBe(0);
    expect(await balance(WH_HAYAN)).toBe(0);
  });

  it('2. the return finds its sale by saleClientKey and posts a credit note on the same warehouse', async () => {
    const r = await sendReturn();
    expect(r.status).toBe(201);
    const row = r.json.returns[0];
    expect(row.status).toBe('SYNCED');
    expect(row.returnNumber).toBeTruthy();
    const notes = await creditNotes();
    expect(notes).toHaveLength(1);
    expect(notes[0].status).toBe('POSTED');
    expect(notes[0].warehouseId).toBe(WH_SHOP);
  });

  it('3. one IN movement of 2 pieces on the till store, and the balance is back to 2', async () => {
    const movements = await returnMovements();
    expect(movements).toHaveLength(1);
    expect(movements[0].direction).toBe('IN');
    expect(Number(movements[0].quantity)).toBe(2);
    expect(movements[0].warehouseId).toBe(WH_SHOP);
    expect(await balance(WH_SHOP)).toBe(2);
    // The office's own warehouse is not touched by a till return.
    expect(await balance(WH_HAYAN)).toBe(0);
  });

  it('4. the same return sent again books nothing twice', async () => {
    const r = await sendReturn();
    expect(r.status).toBe(201);
    expect(r.json.returns[0].status).toBe('SYNCED');
    expect(await returnMovements()).toHaveLength(1);
    expect(await creditNotes()).toHaveLength(1);
    expect(await balance(WH_SHOP)).toBe(2);
  });

  it('5. a return whose sale never arrived waits and writes nothing', async () => {
    const r = await sendReturn({ clientKey: 'POS-01-R1-9', saleClientKey: 'POS-01-L1-9' });
    expect(r.status).toBe(201);
    expect(r.json.returns[0].status).toBe('PENDING');
    expect(r.json.returns[0].reason).toBe('POS_SALE_NOT_ARRIVED');
    expect(await returnMovements()).toHaveLength(1);
    expect(await balance(WH_SHOP)).toBe(2);
  });

  // The till that gets its own store on registration is proved on the real stack, in the
  // pairing acceptance run (a till registered with no warehouse named lands on POS-POS-01),
  // not here: this harness has no role/permission tables for the account registration creates.

  it('6. a return refused because its period is closed writes nothing, and one resend after the period opens finishes it', async () => {
    const before = await balance(WH_SHOP);
    const movementsBefore = (await returnMovements()).length;
    const notesBefore = (await creditNotes()).length;
    // The period the return is dated in is closed, the way a shop closes a month.
    await db.query(
      `INSERT INTO fiscal_periods (id, "companyId", code, "nameEn", "nameAr", "startDate", "endDate", status, "updatedAt")
       VALUES (gen_random_uuid(), $1, '2026-12', 'December', 'ديسمبر', $2::date, $2::date, 'CLOSED', now())`,
      [COMPANY, today()],
    );
    const closed = await sendReturn({ clientKey: 'POS-01-R1-CLOSED', lines: [{ itemId: ITEM, quantity: '1' }] });
    expect(closed.status).toBe(201);
    expect(closed.json.returns[0]).toMatchObject({ status: 'HELD', reason: 'PERIOD_CLOSED' });
    // The cashier is told which period, from when to when, and what to do - in Arabic.
    expect(closed.json.returns[0].message).toContain('2026-12');
    expect(closed.json.returns[0].message).toContain('مقفولة');
    // Nothing moved: the shelf is where it was and no credit note was posted.
    expect(await balance(WH_SHOP)).toBe(before);
    expect(await returnMovements()).toHaveLength(movementsBefore);
    expect((await creditNotes()).filter((note) => note.status === 'POSTED')).toHaveLength(notesBefore);
    // A second send while the period is still closed answers the same, and books nothing twice.
    const stillClosed = await sendReturn({ clientKey: 'POS-01-R1-CLOSED', lines: [{ itemId: ITEM, quantity: '1' }] });
    expect(stillClosed.json.returns[0]).toMatchObject({ status: 'HELD', reason: 'PERIOD_CLOSED' });
    expect((await creditNotes())).toHaveLength(notesBefore + 1);
    expect(await balance(WH_SHOP)).toBe(before);
    // The period opens: one more send finishes the same draft, and moves the shelf once.
    await db.query(`UPDATE fiscal_periods SET status = 'OPEN' WHERE "companyId" = $1 AND code = '2026-12'`, [COMPANY]);
    const opened = await sendReturn({ clientKey: 'POS-01-R1-CLOSED', lines: [{ itemId: ITEM, quantity: '1' }] });
    expect(opened.status).toBe(201);
    expect(opened.json.returns[0]).toMatchObject({ status: 'SYNCED', reason: null });
    expect(await balance(WH_SHOP)).toBe(before + 1);
    expect(await returnMovements()).toHaveLength(movementsBefore + 1);
    expect(await creditNotes()).toHaveLength(notesBefore + 1);
  });

  it('10. a return that hands the cash back posts a payment voucher and answers SYNCED', async () => {
    const before = await balance(WH_SHOP);
    // Exactly what the till sends when the customer takes the money back: the
    // piece's worth in cash, which the drawer pays out as a voucher.
    const r = await sendReturn({
      clientKey: 'POS-01-R1-CASH',
      lines: [{ itemId: ITEM, quantity: '1' }],
      cashAmount: '10.00',
      cardAmount: '0',
    });
    expect(r.status).toBe(201);
    expect(r.json.returns[0]).toMatchObject({ status: 'SYNCED', reason: null });
    expect(await balance(WH_SHOP)).toBe(before + 1);
    expect(await balance(WH_HAYAN)).toBe(0);
    // The drawer paid the piece's worth out: one payment voucher, posted, for
    // the same customer the credit note credited. The seeded receipt that
    // funded the drawer is the only other voucher on this cash account.
    const vouchers = await db.query<{ kind: string; status: string; amount: string; customerId: string | null }>(
      `SELECT kind, status, amount, "customerId" FROM cash_vouchers WHERE "cashAccountId" = $1 ORDER BY kind`,
      [CASH],
    );
    const paid = vouchers.rows.filter((row) => row.kind === 'PAYMENT');
    expect(paid).toHaveLength(1);
    expect(paid[0].status).toBe('POSTED');
    expect(Number(paid[0].amount)).toBe(10);
    expect(paid[0].customerId).toBe(CUSTOMER);
  });
});
