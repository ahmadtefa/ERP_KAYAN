import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { PGlite } from '@electric-sql/pglite';
import { Module, ValidationPipe, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

import { AuditService } from '../../common/audit/audit.service';
import { ProblemDetailsFilter } from '../../common/filters/problem-details.filter';
import { validationExceptionFactory } from '../../common/validation/field-errors';
import { pglitePrisma } from '../../testing/pglite-adapter';
import { PosController } from './pos.controller';
import { PosService } from './pos.service';

/// `GET /pos/changes` on a real PostgreSQL engine (PGlite) built from this
/// repository's own migrations.
///
/// What this proves, and why each one matters to a shop:
///   * a change bumps the company revision exactly once;
///   * a till that sends the revision it holds gets back only what changed
///     since, never the whole catalogue;
///   * a deleted row comes back as a tombstone, so the till drops it instead
///     of selling it for ever;
///   * another company's rows never cross over;
///   * the shelf balances are this till's own store only - the office's shelf
///     is never mixed into what the till believes it has;
///   * a revision the office does not know is answered with `full: true`, so
///     the machine takes the whole bootstrap rather than a half picture.

const COMPANY = '11111111-1111-4111-8111-111111111111';
const OTHER_COMPANY = '12121212-1212-4212-8212-121212121212';
const BRANCH = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';
const WH_SHOP = '44444444-4444-4444-8444-444444444444';
const WH_OFFICE = '55555555-5555-4555-8555-555555555555';
const ITEM = '66666666-6666-4666-8666-666666666666';
const ITEM_OTHER = '67676767-6767-4767-8767-676767676767';
const CUSTOMER = '77777777-7777-4777-8777-777777777777';
const CASH = '88888888-8888-4888-8888-888888888888';
const DEVICE = '99999999-9999-4999-8999-999999999999';
const LEDGER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const migrationsDir = join(process.cwd(), 'prisma', 'migrations');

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

  const day = new Date().toISOString().slice(0, 10);
  await db.exec(`
    -- Two companies on one database is the multi-company switch; without the
    -- flag the installation guard refuses the second company (by design).
    INSERT INTO installation_flags (key, enabled) VALUES ('multi_company', true);

    INSERT INTO companies (id, code, "nameEn", "nameAr", "updatedAt")
    VALUES ('${COMPANY}', 'CO', 'Co', 'شركة', now()),
           ('${OTHER_COMPANY}', 'CO2', 'Other', 'شركة تانية', now());

    INSERT INTO branches (id, "companyId", code, "nameEn", "nameAr", "updatedAt")
    VALUES ('${BRANCH}', '${COMPANY}', 'BR', 'Branch', 'فرع', now());

    INSERT INTO warehouses (id, "companyId", "branchId", code, "nameEn", "nameAr", "isDefault", "isActive", "updatedAt")
    VALUES ('${WH_SHOP}', '${COMPANY}', '${BRANCH}', 'POS-01', 'Till 1 store', 'مخزن نقطة بيع', false, true, now()),
           ('${WH_OFFICE}', '${COMPANY}', '${BRANCH}', 'MAIN', 'Main store', 'المخزن الرئيسي', true, true, now());

    INSERT INTO accounts (id, "companyId", code, "nameEn", "nameAr", type, "isPostable", "isActive", "updatedAt")
    VALUES ('${LEDGER}', '${COMPANY}', '1101', 'Cash on hand', 'النقدية بالخزينة', 'ASSET', true, true, now());

    INSERT INTO cash_accounts (id, "companyId", "branchId", code, "nameEn", "nameAr", "accountId", kind, "isActive", "updatedAt")
    VALUES ('${CASH}', '${COMPANY}', '${BRANCH}', 'CASH-01', 'Drawer 1', 'خزنة 1', '${LEDGER}', 'CASH', true, now());

    INSERT INTO customers (id, "companyId", code, "nameEn", "nameAr", "isActive", "updatedAt")
    VALUES ('${CUSTOMER}', '${COMPANY}', 'C-POS', 'Walk-in', 'عميل نقدي', true, now());

    INSERT INTO users (id, "companyId", username, "fullNameEn", "fullNameAr", "passwordHash", "updatedAt")
    VALUES ('${USER}', '${COMPANY}', 'pos-pos-01', 'Till 1', 'جهاز 1', 'x', now());

    INSERT INTO items (id, "companyId", code, "nameEn", "nameAr", unit, "isStockTracked",
                       "requiresBatch", "useFefo", "allowExpiredIssue", "salePrice", "updatedAt")
    VALUES ('${ITEM}', '${COMPANY}', 'IT-1', 'Tea', 'شاي', 'قطعة', true, false, false, false, 10, now()),
           ('${ITEM_OTHER}', '${OTHER_COMPANY}', 'IT-X', 'Other tea', 'شاي تاني', 'قطعة', true, false, false, false, 99, now());

    INSERT INTO pos_devices (id, "companyId", "branchId", code, "nameAr", "nameEn", "warehouseId",
                             "cashAccountId", "customerId", "userId", "allowOverIssue", "updatedAt")
    VALUES ('${DEVICE}', '${COMPANY}', '${BRANCH}', 'POS-01', 'كاشير 1', 'Till 1', '${WH_SHOP}',
            '${CASH}', '${CUSTOMER}', '${USER}', true, now());

    INSERT INTO warehouse_stock_balances ("companyId", "branchId", "warehouseId", "itemId", quantity, value, "updatedAt")
    VALUES ('${COMPANY}', '${BRANCH}', '${WH_SHOP}', '${ITEM}', 5, 30, now()),
           ('${COMPANY}', '${BRANCH}', '${WH_OFFICE}', '${ITEM}', 40, 240, now());
  `);
  void day;
  return db;
}

describe('GET /pos/changes keeps a till up to date without a full pull', () => {
  jest.setTimeout(180_000);
  let db: PGlite;
  let app: INestApplication;
  let base = '';

  const rev = async (): Promise<bigint> => {
    const rows = await db.query<{ rev: string }>(`SELECT rev FROM pos_sync_state WHERE "companyId" = $1`, [COMPANY]);
    return BigInt(rows.rows[0]?.rev ?? 0);
  };
  const changes = async (since?: string) => {
    const url = since === undefined ? `${base}/api/v1/pos/changes` : `${base}/api/v1/pos/changes?since=${encodeURIComponent(since)}`;
    const res = await fetch(url);
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* the assertions print the raw body */
    }
    return { status: res.status, json, text };
  };

  beforeAll(async () => {
    db = await freshDatabase();
    const prisma = pglitePrisma(db as never);
    const audit = new AuditService(prisma as never);
    const service = new PosService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      { record: async () => undefined } as never,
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

  it('1. a till with no revision is told to take the whole catalogue', async () => {
    const r = await changes();
    expect(r.status).toBe(200);
    expect(r.json.full).toBe(true);
    expect(r.json.rev).toBe((await rev()).toString());
  });

  it('2. the revision the till holds came back unchanged means nothing to send', async () => {
    const held = (await rev()).toString();
    const r = await changes(held);
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ full: false, unchanged: true, rev: held });
    expect(r.json.items).toBeUndefined();
  });

  it('3. a price change bumps the revision once and comes back on its own', async () => {
    const before = await rev();
    await db.exec(`UPDATE items SET "salePrice" = 12 WHERE id = '${ITEM}'`);
    expect(await rev()).toBe(before + BigInt(1));

    const r = await changes(before.toString());
    expect(r.status).toBe(200);
    expect(r.json.full).toBe(false);
    expect(r.json.items).toHaveLength(1);
    expect(r.json.items[0]).toMatchObject({ id: ITEM, salePrice: '12.0000', isDeleted: false });
    // Nothing else moved, so nothing else is sent.
    expect(r.json.customers).toHaveLength(0);
    expect(r.json.deleted).toHaveLength(0);
    expect(r.json.rev).toBe((before + BigInt(1)).toString());
  });

  it('4. a customer added at the office reaches the till, and only that customer', async () => {
    const before = await rev();
    await db.exec(`
      INSERT INTO customers (id, "companyId", code, "nameEn", "nameAr", "isActive", "updatedAt")
      VALUES ('88888888-8888-4888-8888-888888888899', '${COMPANY}', 'C-2', 'Second', 'عميل تاني', true, now())`);
    const r = await changes(before.toString());
    expect(r.json.customers).toHaveLength(1);
    expect(r.json.customers[0]).toMatchObject({ code: 'C-2', isDeleted: false });
    expect(r.json.items).toHaveLength(0);
  });

  it('5. the shelf comes back for this till store only, never the office store', async () => {
    const before = await rev();
    await db.exec(`
      UPDATE warehouse_stock_balances SET quantity = 3
       WHERE "warehouseId" = '${WH_SHOP}' AND "itemId" = '${ITEM}';
      UPDATE warehouse_stock_balances SET quantity = 38
       WHERE "warehouseId" = '${WH_OFFICE}' AND "itemId" = '${ITEM}';`);
    const r = await changes(before.toString());
    expect(r.json.stock).toHaveLength(1);
    expect(r.json.stock[0]).toMatchObject({ itemId: ITEM, quantity: '3.0000' });
  });

  it('6. a deleted item comes back as a tombstone so the till drops it', async () => {
    const before = await rev();
    // The shelf rows point at the item, so they go first - the same order the
    // office follows when it removes an item that still has stock on a shelf.
    await db.exec(`
      DELETE FROM warehouse_stock_balances WHERE "itemId" = '${ITEM}';
      DELETE FROM items WHERE id = '${ITEM}';`);
    const r = await changes(before.toString());
    expect(r.json.deleted).toEqual([{ entity: 'item', id: ITEM }]);
  });

  it('7. another company\'s rows never cross over', async () => {
    const before = await rev();
    await db.exec(`UPDATE items SET "salePrice" = 150 WHERE id = '${ITEM_OTHER}'`);
    const r = await changes(before.toString());
    // Another company's row may leave this company's revision untouched (the
    // answer is then "nothing to send") or it may arrive as an empty delta.
    // Either way not one of its rows may cross over.
    expect(r.json.items ?? []).toHaveLength(0);
    expect(r.json.deleted ?? []).toHaveLength(0);
  });

  it('8. a revision the office does not know asks for the whole catalogue', async () => {
    const ahead = (await rev()) + BigInt(100);
    const r = await changes(ahead.toString());
    expect(r.status).toBe(200);
    expect(r.json.full).toBe(true);
  });

  it('10. a counter that cannot be written never blocks the change and never loses it', async () => {
    // The revision counter is bookkeeping. If it is unusable the shop must keep
    // selling, and the change must still reach every till.
    const before = await rev();
    await db.exec(`ALTER TABLE pos_sync_state RENAME TO pos_sync_state_off`);
    // The row goes in with the counter unusable: nothing may fail here.
    await db.exec(`
      INSERT INTO items (id, "companyId", code, "nameEn", "nameAr", unit, "isStockTracked",
                         "requiresBatch", "useFefo", "allowExpiredIssue", "salePrice", "updatedAt")
      VALUES ('abababab-abab-4bab-8bab-abababababab', '${COMPANY}', 'IT-2', 'Coffee', 'قهوة', 'قطعة',
              true, false, false, false, 20, now());`);
    // It carries the top revision, so no machine can miss it.
    const stamped = await db.query<{ syncRev: string }>(
      `SELECT "syncRev"::text AS "syncRev" FROM items WHERE code = 'IT-2'`,
    );
    expect(stamped.rows[0]?.syncRev).toBe('9223372036854775807');
    // And the till is told to take the whole catalogue rather than a delta it
    // cannot date.
    const r = await changes(before.toString());
    expect(r.status).toBe(200);
    expect(r.json.full).toBe(true);
    await db.exec(`ALTER TABLE pos_sync_state_off RENAME TO pos_sync_state`);
  });

  it('11. the full bootstrap names the revision it is as of', async () => {
    // A machine that has just taken the whole catalogue must be able to ask
    // for changes from there, not take the whole catalogue again.
    const res = await fetch(`${base}/api/v1/pos/bootstrap`);
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.rev).toBe((await rev()).toString());
  });

  it('9. something that is not a revision number is refused, not guessed', async () => {
    const r = await changes('yesterday');
    expect(r.status).toBe(400);
    expect(r.json.code).toBe('POS_SINCE_INVALID');
  });
});
