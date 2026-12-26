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
import { pglitePrisma } from '../../testing/pglite-adapter';
import { ItemsController } from './items.controller';
import { ItemsService } from './items.service';
import { ItemRepriceService } from './item-reprice.service';
import { SalePriceSuggestionService } from './sale-price-suggestion.service';

/// The balance column of the items screen: the figure is the item's on-hand
/// total over EVERY warehouse of the company (both branches here), an item
/// with no balance row shows 0, and the list can be ordered by that column
/// with the same rows a plain list holds. Real HTTP, the production
/// ValidationPipe and a real PostgreSQL engine (PGlite) built from the
/// project's own migrations. Synthetic company only.
const COMPANY = '11111111-1111-4111-8111-111111111111';
const BRANCH = '22222222-2222-4222-8222-222222222222';
const OTHER_BRANCH = '66666666-6666-4666-8666-666666666666';
const USER = '33333333-3333-4333-8333-333333333333';
const migrationsDir = join(process.cwd(), 'prisma', 'migrations');

async function freshDatabase(): Promise<PGlite> {
  const db = new PGlite();
  const dirs = readdirSync(migrationsDir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
  for (const dir of dirs) {
    try {
      await db.exec(readFileSync(join(migrationsDir, dir, 'migration.sql'), 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
  }
  await db.exec(`
    INSERT INTO companies (id, code, "nameEn", "nameAr", "updatedAt") VALUES ('${COMPANY}','CO','Co','شركة',now());
    INSERT INTO branches (id, "companyId", code, "nameEn", "nameAr", "updatedAt") VALUES ('${BRANCH}','${COMPANY}','BR','Branch','فرع',now());
    INSERT INTO branches (id, "companyId", code, "nameEn", "nameAr", "updatedAt") VALUES ('${OTHER_BRANCH}','${COMPANY}','B2','Branch 2','فرع ٢',now());
    INSERT INTO users (id,"companyId",username,"fullNameEn","fullNameAr","passwordHash","updatedAt") VALUES ('${USER}','${COMPANY}','tester','Tester','مختبِر','x',now());
  `);
  return db;
}

const item = (id: string, code: string, nameAr: string, extra = '') =>
  `('${id}','${COMPANY}','${code}','${code} name','${nameAr}','باكو',true,true,now()${extra})`;

/// Four items: one split over the two branches, one that only the first
/// branch holds, one with no balance row at all, and one switched off.
const SPLIT = 'aaaaaaaa-0000-4000-8000-000000000001';
const ONE_BRANCH = 'aaaaaaaa-0000-4000-8000-000000000002';
const NO_STOCK = 'aaaaaaaa-0000-4000-8000-000000000003';
const INACTIVE = 'aaaaaaaa-0000-4000-8000-000000000004';

async function seedItems(db: PGlite) {
  await db.exec(`
    INSERT INTO items (id,"companyId",code,"nameEn","nameAr",unit,"isActive","isStockTracked","updatedAt") VALUES
      ${item(SPLIT, 'BAL-A', 'شاي')},
      ${item(ONE_BRANCH, 'BAL-B', 'سكر')},
      ${item(NO_STOCK, 'BAL-C', 'ملح')},
      ('${INACTIVE}','${COMPANY}','BAL-D','BAL-D name','فلفل','باكو',false,true,now());
    INSERT INTO stock_balances ("companyId","branchId","itemId",quantity,value,"updatedAt") VALUES
      ('${COMPANY}','${BRANCH}','${SPLIT}',30,300,now()),
      ('${COMPANY}','${OTHER_BRANCH}','${SPLIT}',12.5,125,now()),
      ('${COMPANY}','${BRANCH}','${ONE_BRANCH}',100,2000,now()),
      ('${COMPANY}','${BRANCH}','${INACTIVE}',500,5000,now());
  `);
}

/// PGlite needs --experimental-vm-modules; without it the run would crash, so
/// the suite skips loudly (the no-skip runner and test:pglite pass the flag).
const vmLacksDynamicImport = !(
  process.execArgv.includes('--experimental-vm-modules') ||
  (process.env.NODE_OPTIONS ?? '').includes('--experimental-vm-modules')
);

(vmLacksDynamicImport ? describe.skip : describe)('GET /inventory/items: the balance column (real HTTP, real pipe, PGlite)', () => {
  jest.setTimeout(180_000);
  let db: PGlite;
  let app: INestApplication;
  let base = '';


  beforeAll(async () => {
    db = await freshDatabase();
    await seedItems(db);
    const prisma = pglitePrisma(db as never);
    const audit = new AuditService(prisma as never);
    const posting = new PostingService(
      new DocumentNumberService(),
      new FiscalPeriodsService(prisma as never, audit as never),
      new CostCentersService(prisma as never, audit as never),
    );
    const service = new ItemsService(
      prisma as never,
      audit as never,
      new AccountMapService(),
      posting,
      new WarehouseService(prisma as never, audit as never),
      new StockLedgerService(),
    );
    @Module({
      controllers: [ItemsController],
      providers: [
        { provide: ItemsService, useValue: service },
        { provide: SalePriceSuggestionService, useValue: { suggestionFor: async () => null, apply: async () => null } },
        { provide: ItemRepriceService, useValue: { preview: async () => ({}), apply: async () => ({}) } },
      ],
    })
    class M {}
    app = await NestFactory.create(M, { logger: false });
    app.use((req: any, _res: any, next: () => void) => {
      req.user = {
        userId: USER,
        username: 'tester',
        companyId: COMPANY,
        branchId: BRANCH,
        isSuperAdmin: true,
        permissions: ['inventory.items.read', 'inventory.cost.read'],
        roles: [],
      };
      next();
    });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true, exceptionFactory: validationExceptionFactory }));
    app.useGlobalFilters(new ProblemDetailsFilter());
    await app.listen(0, '127.0.0.1');
    base = (await app.getUrl()).replace('[::1]', '127.0.0.1');
  });
  afterAll(async () => {
    await app?.close();
    await db?.close();
  });

  const list = async (qs = '') => {
    const res = await fetch(`${base}/api/v1/inventory/items${qs ? `?${qs}` : ''}`);
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* */ }
    return { status: res.status, json };
  };
  const shape = (r: { json: any }): Array<[string, string]> =>
    (r.json.items as any[]).map((row) => [row.code, row.stockBalance] as [string, string]);

  it('1. the column is the total over every branch: 30 + 12.5 = 42.5, and an item with no balance row is 0', async () => {
    const r = await list();
    expect(r.status).toBe(200);
    const byCode = new Map(shape(r));
    expect(byCode.get('BAL-A')).toBe('42.5000');
    expect(byCode.get('BAL-B')).toBe('100.0000');
    expect(byCode.get('BAL-C')).toBe('0.0000');
  });

  it('2. the plain list keeps its own order (code) and does not sort by balance', async () => {
    const r = await list();
    expect((r.json.items as any[]).map((row) => row.code)).toEqual(['BAL-A', 'BAL-B', 'BAL-C']);
  });

  it('3. sort=balance&dir=desc orders the same rows by the total', async () => {
    const r = await list('sort=balance&dir=desc');
    expect(r.status).toBe(200);
    expect(shape(r)).toEqual([['BAL-B', '100.0000'], ['BAL-A', '42.5000'], ['BAL-C', '0.0000']]);
    expect(r.json.total).toBe(3);
  });

  it('4. sort=balance&dir=asc is the same rows the other way round', async () => {
    const r = await list('sort=balance&dir=asc');
    expect(shape(r)).toEqual([['BAL-C', '0.0000'], ['BAL-A', '42.5000'], ['BAL-B', '100.0000']]);
  });

  it('5. a search keeps the search AND the balance, and the figure is still the company-wide total', async () => {
    const r = await list('q=BAL-A&sort=balance&dir=desc');
    expect(shape(r)).toEqual([['BAL-A', '42.5000']]);
    expect(r.json.total).toBe(1);
  });

  it('6. the search reaches an Arabic name and a unit barcode while sorting by balance', async () => {
    await db.exec(`INSERT INTO item_units (id,"itemId",unit,factor,barcode,"updatedAt") VALUES ('bbbbbbbb-0000-4000-8000-000000000001','${SPLIT}','كرتونة',12,'6221000000017',now())`);
    expect((await list('q=شاي&sort=balance')).json.items.map((row: any) => row.code)).toEqual(['BAL-A']);
    expect((await list('q=6221000000017&sort=balance')).json.items.map((row: any) => row.code)).toEqual(['BAL-A']);
  });

  it('7. paging while sorted walks the whole ordered list once, with no repeat and no gap', async () => {
    const first = await list('sort=balance&dir=desc&pageSize=2&page=1');
    const second = await list('sort=balance&dir=desc&pageSize=2&page=2');
    expect((first.json.items as any[]).map((row) => row.code)).toEqual(['BAL-B', 'BAL-A']);
    expect((second.json.items as any[]).map((row) => row.code)).toEqual(['BAL-C']);
    expect(first.json.total).toBe(3);
    expect(second.json.total).toBe(3);
  });

  it('8. an inactive item stays out of the list unless it is asked for, and then shows its balance', async () => {
    expect((await list('sort=balance&dir=desc')).json.items.map((row: any) => row.code)).not.toContain('BAL-D');
    const r = await list('sort=balance&dir=desc&includeInactive=true');
    expect(shape(r)).toEqual([['BAL-D', '500.0000'], ['BAL-B', '100.0000'], ['BAL-A', '42.5000'], ['BAL-C', '0.0000']]);
  });

  it('9. an unknown sort is refused rather than silently ignored', async () => {
    const r = await list('sort=whatever');
    expect(r.status).toBe(400);
  });
});
