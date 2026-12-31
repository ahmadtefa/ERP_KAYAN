import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Prisma } from '@prisma/client';
import { PGlite } from '@electric-sql/pglite';

import { BatchesService } from '../inventory/batches.service';
import { AccountMapService } from '../accounting/account-map.service';
import { CostCentersService } from '../accounting/cost-centers.service';
import { DocumentNumberService } from '../accounting/document-number.service';
import { FiscalPeriodsService } from '../accounting/fiscal-periods.service';
import { PostingService } from '../accounting/posting.service';
import { AuditService } from '../../common/audit/audit.service';
import { WarehouseService } from '../../common/warehouse/warehouse.service';
import { StockLedgerService } from '../../common/warehouse/stock-ledger.service';
import { pglitePrisma } from '../../testing/pglite-adapter';

import { PurchaseInvoicesService } from './purchase-invoices.service';
import { stampDraftEdits } from '../../common/testing-draft-stamp';

const COMPANY = '11111111-1111-4111-8111-111111111111';
const BRANCH = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';
const WAREHOUSE = '44444444-4444-4444-8444-444444444444';
const ITEM = '55555555-5555-4555-8555-555555555555';
const SUPPLIER = '66666666-6666-4666-8666-666666666666';

const D = (value: string | number) => new Prisma.Decimal(value);

const migrationsDir = join(process.cwd(), 'prisma', 'migrations');

/// The three accounts a purchase posting resolves, by the codes AccountMapService
/// looks up. Nothing else is seeded: an account that only exists when counting is
/// on must not exist here.
const ACCOUNTS: Array<[string, string, string]> = [
  ['2101', 'Accounts payable', 'LIABILITY'],
  ['1104', 'Inventory', 'ASSET'],
  ['1105', 'VAT receivable', 'ASSET'],
];

function accountId(code: string): string {
  return `99999999-9999-4999-8999-${code.padStart(12, '0')}`;
}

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

  await db.exec(`
    INSERT INTO companies (id, code, "nameEn", "nameAr", "updatedAt")
    VALUES ('${COMPANY}', 'CO', 'Co', 'شركة', now());

    INSERT INTO branches (id, "companyId", code, "nameEn", "nameAr", "updatedAt")
    VALUES ('${BRANCH}', '${COMPANY}', 'BR', 'Branch', 'فرع', now());

    INSERT INTO warehouses (id, "companyId", "branchId", code, "nameEn", "nameAr", "isDefault", "isActive", "updatedAt")
    VALUES ('${WAREHOUSE}', '${COMPANY}', '${BRANCH}', 'W1', 'Main', 'رئيسي', true, true, now());

    INSERT INTO suppliers (id, "companyId", code, "nameEn", "nameAr", "isActive", "updatedAt")
    VALUES ('${SUPPLIER}', '${COMPANY}', 'S-1', 'Vendor', 'مورد', true, now());

    INSERT INTO users (id, "companyId", username, "fullNameEn", "fullNameAr", "passwordHash", "updatedAt")
    VALUES ('${USER}', '${COMPANY}', 'tester', 'Tester', 'مختبِر', 'x', now());

    -- Stock tracked, but not lot controlled: this suite is about what enters
    -- stock and when, not about lots.
    INSERT INTO items (id, "companyId", code, "nameEn", "nameAr", unit, "isStockTracked",
                       "requiresBatch", "useFefo", "allowExpiredIssue", "salePrice", "updatedAt")
    VALUES ('${ITEM}', '${COMPANY}', 'IT-1', 'Milk', 'حليب', 'piece', true,
            false, false, false, 10, now());

    ${accountRows}
  `);
  return db;
}

/// The production service, wired to real collaborators over PGlite. The settings
/// reader returns the counting flag the test sets, so the branch under test is
/// the real one in the service; the database default is asserted separately.
function serviceWith(db: PGlite, counting: boolean) {
  const prisma = pglitePrisma(db as never);
  const ledger = new StockLedgerService();
  const audit = new AuditService(prisma as never);
  const batches = new BatchesService(
    prisma as never, {} as never, {} as never, {} as never, {} as never, audit as never, ledger,
  );
  const posting = new PostingService(
    new DocumentNumberService(),
    new FiscalPeriodsService(prisma as never, audit as never),
    new CostCentersService(prisma as never, audit as never),
  );
  const service = new PurchaseInvoicesService(
    prisma as never,
    new DocumentNumberService(),
    posting,
    new AccountMapService(),
    {
      get: async () => ({
        defaultTaxRate: D(0),
        pricesIncludeTax: false,
        maxDiscountPercent: D(100),
        purchaseReceiptCounting: counting,
      }),
    } as never,
    new WarehouseService(prisma as never, audit as never),
    ledger,
    { resolvePrice: async () => null } as never,
    audit as never,
    batches,
  );
  stampDraftEdits(service as never, db, 'purchase_invoices');
  return { service, prisma };
}

const vmLacksDynamicImport = !(
  process.execArgv.includes('--experimental-vm-modules') ||
  (process.env.NODE_OPTIONS ?? '').includes('--experimental-vm-modules')
);

const q = async (db: PGlite, sql: string, params: unknown[] = []) =>
  (await db.query<Record<string, string>>(sql, params)).rows;

const dto = () => ({
  invoiceDate: '2026-12-20',
  supplierId: SUPPLIER,
  warehouseId: WAREHOUSE,
  lines: [{ itemId: ITEM, quantity: '3', unitPrice: '10.00', taxRate: '14' }],
});

/// Every line of the invoice's journal entry, by account code.
const entryLines = (db: PGlite, invoiceId: string) => q(db, `
  SELECT a.code, l.debit::text AS debit, l.credit::text AS credit
  FROM purchase_invoices i
  JOIN journal_lines l ON l."journalEntryId" = i."journalEntryId"
  JOIN accounts a ON a.id = l."accountId"
  WHERE i.id = $1
  ORDER BY a.code`, [invoiceId]);

(vmLacksDynamicImport ? describe.skip : describe)('counting what arrived (real PostgreSQL engine)', () => {
  let db: PGlite;
  beforeEach(async () => { db = await freshDatabase(); });
  afterEach(async () => { await db.close(); });

  it('counting off: the invoice books the entry it has always booked and the goods go straight into stock', async () => {
    const { service } = serviceWith(db, false);
    const created = await service.create(COMPANY, BRANCH, USER, dto() as never);
    await service.post(COMPANY, USER, created.id);

    // The same three lines, the same sides, the same figures as before counting existed.
    expect(await entryLines(db, created.id)).toEqual([
      { code: '1104', debit: '30.0000', credit: '0.0000' },
      { code: '1105', debit: '4.2000', credit: '0.0000' },
      { code: '2101', debit: '0.0000', credit: '34.2000' },
    ]);

    // The goods are in stock at posting, once, at the billed quantity.
    const movements = await q(db, `SELECT direction, quantity::text AS quantity FROM stock_movements WHERE "referenceId"=$1`, [created.id]);
    expect(movements).toEqual([{ direction: 'IN', quantity: '3.0000' }]);
    const [balance] = await q(db, `SELECT quantity::text AS quantity FROM stock_balances WHERE "itemId"=$1 AND "branchId"=$2`, [ITEM, BRANCH]);
    expect(Number(balance.quantity)).toBe(3);

    // Nothing to count, and no waiting-receipt account anywhere in the chart.
    expect(await q(db, `SELECT 1 FROM purchase_receipt_lines WHERE "invoiceId"=$1`, [created.id])).toHaveLength(0);
    const [invoice] = await q(db, `SELECT "receiptStatus" FROM purchase_invoices WHERE id=$1`, [created.id]);
    expect(invoice.receiptStatus).toBe('NOT_REQUIRED');
    expect(await q(db, `SELECT 1 FROM accounts WHERE code IN ('1108','01010304')`)).toHaveLength(0);
    expect(await q(db, `SELECT 1 FROM accounts WHERE "nameAr"='بضاعة بانتظار الاستلام'`)).toHaveLength(0);
  });

  it('the setting defaults to off in the database, so a company that never touches it never counts', async () => {
    await db.query(`INSERT INTO company_settings ("companyId","updatedAt") VALUES ($1, now())`, [COMPANY]);
    const [row] = await q(db, `SELECT "purchaseReceiptCounting"::text AS counting FROM company_settings WHERE "companyId"=$1`, [COMPANY]);
    expect(row.counting).toBe('false');
  });

  it('counting on: the same figures wait on goods awaiting receipt and no stock moves until the count', async () => {
    const { service } = serviceWith(db, true);
    const created = await service.create(COMPANY, BRANCH, USER, dto() as never);
    await service.post(COMPANY, USER, created.id);

    // The same total on both sides as the automatic mode: the payable and the
    // VAT are untouched, only the goods' own account differs.
    const lines = await entryLines(db, created.id);
    expect(lines.map((l) => [l.code, l.debit, l.credit])).toEqual([
      ['1105', '4.2000', '0.0000'],
      ['1108', '30.0000', '0.0000'],
      ['2101', '0.0000', '34.2000'],
    ]);
    const waiting = await q(db, `SELECT a.code, a."nameAr", l.debit::text AS debit FROM journal_lines l
      JOIN accounts a ON a.id = l."accountId" JOIN purchase_invoices i ON i."journalEntryId" = l."journalEntryId"
      WHERE i.id=$1 AND a.code IN ('1108','01010304')`, [created.id]);
    expect(waiting).toHaveLength(1);
    expect(waiting[0].nameAr).toBe('بضاعة بانتظار الاستلام');
    expect(Number(waiting[0].debit)).toBe(30);

    // The store has not counted, so nothing is in stock yet.
    expect(await q(db, `SELECT 1 FROM stock_movements WHERE "referenceId"=$1`, [created.id])).toHaveLength(0);
    const [invoice] = await q(db, `SELECT "receiptStatus" FROM purchase_invoices WHERE id=$1`, [created.id]);
    expect(invoice.receiptStatus).toBe('AWAITING');
  });
});
