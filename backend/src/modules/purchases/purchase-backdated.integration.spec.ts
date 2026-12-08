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
import { stampDraftEdits } from '../../common/testing-draft-stamp';

import { PurchaseInvoicesService } from './purchase-invoices.service';
import { SalesInvoicesService } from '../sales/sales-invoices.service';

/// A purchase invoice dated before stock that already moved, on a real
/// PostgreSQL engine.
///
/// The promise this suite holds the code to is narrow and checkable: posting
/// such an invoice still receives the goods and still writes its own entry, but
/// it changes nothing that was already posted. The earlier sale keeps the cost
/// frozen on its line, keeps its movement at the old unit cost, and keeps its
/// journal entry byte for byte. What the person posting gets is a warning, and
/// that warning is asserted here too.
///
/// The alternative - a mock that records "no update was called" - would pass
/// just as happily against a service that recosted through a path the mock did
/// not model. Reading the rows back after the real `post()` is the only version
/// of this test worth having.

const COMPANY = '11111111-1111-4111-8111-111111111111';
const BRANCH = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';
const WAREHOUSE = '44444444-4444-4444-8444-444444444444';
const ITEM = '55555555-5555-4555-8555-555555555555';
const SUPPLIER = '66666666-6666-4666-8666-666666666666';
const CUSTOMER = '77777777-7777-4777-8777-777777777777';
const SALE = '88888888-8888-4888-8888-888888888888';
const SALE_LINE = '99999999-9999-4999-8999-999999999999';

const D = (value: string | number) => new Prisma.Decimal(value);

const migrationsDir = join(process.cwd(), 'prisma', 'migrations');

/// Every account the two postings resolve, by the codes AccountMapService
/// looks up. Tax is zero in this suite, so the VAT accounts are only here so a
/// chart that happens to name them does not fail the lookup.
const ACCOUNTS: Array<[string, string, string]> = [
  ['1103', 'Accounts receivable', 'debtors'],
  ['1104', 'Inventory', 'inventory'],
  ['1105', 'VAT receivable', 'vat'],
  ['2101', 'Accounts payable', 'payable'],
  ['2103', 'VAT payable', 'vat'],
  ['4101', 'Sales revenue', 'revenue'],
  ['5101', 'Cost of goods sold', 'cogs'],
];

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
    ([code, nameEn], index) => `
    INSERT INTO accounts (id, "companyId", code, "nameEn", "nameAr", type, "isPostable", "isActive", "updatedAt")
    VALUES ('${accountId(code)}', '${COMPANY}', '${code}', '${nameEn}', '${nameEn}', '${['ASSET', 'ASSET', 'ASSET', 'LIABILITY', 'LIABILITY', 'REVENUE', 'EXPENSE'][index]}', true, true, now());`,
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

    INSERT INTO customers (id, "companyId", code, "nameEn", "nameAr", "isActive", "updatedAt")
    VALUES ('${CUSTOMER}', '${COMPANY}', 'C-1', 'Buyer', 'مشتري', true, now());

    -- The journal stamps createdBy, and that column carries a real foreign key
    -- to users. Without the row the posting would fail at the database.
    INSERT INTO users (id, "companyId", username, "fullNameEn", "fullNameAr", "passwordHash", "updatedAt")
    VALUES ('${USER}', '${COMPANY}', 'tester', 'Tester', 'مختبِر', 'x', now());

    -- No batch and no FEFO: this suite is about dates and cost, and a lot layer
    -- in the way would only obscure which figure changed.
    INSERT INTO items (id, "companyId", code, "nameEn", "nameAr", unit, "isStockTracked",
                       "requiresBatch", "useFefo", "allowExpiredIssue", "salePrice", "updatedAt")
    VALUES ('${ITEM}', '${COMPANY}', 'IT-1', 'Milk', 'حليب', 'piece', true,
            false, false, false, 10, now());

    ${accountRows}
  `);
  return db;
}

function accountId(code: string): string {
  const suffix = code.padStart(12, '0');
  return `aaaaaaaa-aaaa-4aaa-8aaa-${suffix}`;
}

/// A posted sale of two units, seeded as the API would have left it, so the
/// earlier movement and its frozen cost exist before the backdated invoice is
/// posted. `post()` computes the cost from the live average, which is what
/// makes the "nothing earlier changed" assertion meaningful.
async function seedSaleDraft(db: PGlite, quantity = 2, unitPrice = 10) {
  await db.query(
    `INSERT INTO sales_invoices
       (id, "companyId", "branchId", "warehouseId", "invoiceNumber", "invoiceDate",
        "customerId", status, currency, "subTotal", "taxAmount", "totalAmount",
        "paidAmount", "costOfGoods", "documentType", "updatedAt")
     VALUES ($1,$2,$3,$4,'SI-0001','2026-11-05',$5,'DRAFT','EGP',$6,0,$6,0,0,'INVOICE',now())`,
    [SALE, COMPANY, BRANCH, WAREHOUSE, CUSTOMER, unitPrice * quantity],
  );
  await db.query(
    `INSERT INTO sales_invoice_lines
       (id, "invoiceId", "lineNumber", "itemId", description, quantity, "unitPrice",
        "taxRate", "taxAmount", "lineTotal", "unitCost", "costTotal")
     VALUES ($1,$2,1,$3,'Milk',$4,$5,0,0,$6,0,0)`,
    [SALE_LINE, SALE, ITEM, quantity, unitPrice, unitPrice * quantity],
  );
}

/// The production services, wired to real collaborators over PGlite.
function servicesWith(db: PGlite) {
  const prisma = pglitePrisma(db as never);
  const ledger = new StockLedgerService();
  const audit = new AuditService(prisma as never);
  const batches = new BatchesService(
    prisma as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    audit as never,
    ledger,
  );
  const posting = new PostingService(
    new DocumentNumberService(),
    new FiscalPeriodsService(prisma as never, audit as never),
    new CostCentersService(prisma as never, audit as never),
  );
  const purchases = new PurchaseInvoicesService(
    prisma as never,
    new DocumentNumberService(),
    posting,
    new AccountMapService(),
    // Tax policy is configuration, not behaviour under test: a zero rate keeps
    // the journal to the accounts seeded above.
    { get: async () => ({ defaultTaxRate: D(0), pricesIncludeTax: false, maxDiscountPercent: D(100) }) } as never,
    new WarehouseService(prisma as never, audit as never),
    ledger,
    { resolvePrice: async () => null } as never,
    audit as never,
    batches,
  );
  stampDraftEdits(purchases as never, db, 'purchase_invoices');
  const sales = new SalesInvoicesService(
    prisma as never,
    new DocumentNumberService(),
    posting,
    new AccountMapService(),
    { get: async () => ({ defaultTaxRate: D(0), pricesIncludeTax: false }) } as never,
    new WarehouseService(prisma as never, audit as never),
    {} as never,
    audit as never,
    batches,
    ledger,
    { assertCanPost: async () => undefined, assertPeriodCanPost: async () => undefined } as never,
  );
  return { purchases, sales, prisma, ledger };
}

const vmLacksDynamicImport = !(
  process.execArgv.includes('--experimental-vm-modules') ||
  (process.env.NODE_OPTIONS ?? '').includes('--experimental-vm-modules')
);

const q = async (db: PGlite, sql: string, params: unknown[] = []) =>
  (await db.query<Record<string, string>>(sql, params)).rows;

/// The sale's journal lines as the database holds them, ordered so two reads
/// are comparable without sorting the meaning away.
const saleJournalLines = (db: PGlite) =>
  q(
    db,
    `SELECT l."lineNumber"::text AS n, l."accountId" AS account, l.debit::text AS debit, l.credit::text AS credit
       FROM journal_lines l
       JOIN journal_entries e ON e.id = l."journalEntryId"
      WHERE e."sourceType" = 'SALES_INVOICE' AND e."sourceId" = $1
      ORDER BY l."lineNumber"`,
    [SALE],
  );

const purchaseDto = (invoiceDate: string, quantity: string, unitPrice: string) => ({
  invoiceDate,
  supplierId: SUPPLIER,
  warehouseId: WAREHOUSE,
  lines: [{ itemId: ITEM, quantity, unitPrice, taxRate: '0' }],
});

type PostedWarning = { code: string; message: string; messageAr: string; params: Record<string, string> };

(vmLacksDynamicImport ? describe.skip : describe)('a purchase invoice dated before stock that already moved (real PostgreSQL engine)', () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await freshDatabase();
  });
  afterEach(async () => {
    await db.close();
  });

  /// One lot in at 10, a sale of two at that cost, then the backdated invoice.
  async function postEarlierPurchaseAndSale() {
    const { purchases, sales } = servicesWith(db);
    const first = await purchases.create(COMPANY, BRANCH, USER, purchaseDto('2026-11-01', '10', '10') as never);
    await purchases.post(COMPANY, USER, first.id);

    await seedSaleDraft(db);
    await sales.post(COMPANY, USER, SALE);

    return { purchases, sales };
  }

  it('posts the goods, warns the person posting, and leaves the earlier sale untouched', async () => {
    const { purchases } = await postEarlierPurchaseAndSale();

    const before = await saleJournalLines(db);
    expect(before.length).toBeGreaterThan(0);
    const [saleLineBefore] = await q(
      db,
      `SELECT "unitCost"::text AS unit_cost, "costTotal"::text AS cost_total FROM sales_invoice_lines WHERE id = $1`,
      [SALE_LINE],
    );
    expect(Number(saleLineBefore.cost_total)).toBe(20);
    const [saleMovementBefore] = await q(
      db,
      `SELECT "unitCost"::text AS unit_cost, "totalCost"::text AS total_cost FROM stock_movements
        WHERE "referenceType" = 'SALES_INVOICE' AND "referenceId" = $1`,
      [SALE],
    );
    expect(Number(saleMovementBefore.unit_cost)).toBe(10);

    // The invoice under test: dated between the first receipt and the sale, at
    // double the cost. If posting recosted anything, the sale above is where it
    // would show.
    const backdated = await purchases.create(COMPANY, BRANCH, USER, purchaseDto('2026-11-02', '10', '20') as never);
    const posted = (await purchases.post(COMPANY, USER, backdated.id)) as unknown as {
      status: string;
      warnings?: PostedWarning[];
    };

    expect(posted.status.toLowerCase()).toBe('posted');
    // The backdated invoice and the sale it lands beside each carry their own
    // day into the ledger and the movement: that is the whole point of posting
    // an old document - the reports read November, not the day it was keyed in.
    const [backdatedMovement] = await q(
      db,
      `SELECT "movementDate"::text AS day FROM stock_movements
        WHERE "referenceType" = 'PURCHASE_INVOICE' AND "referenceId" = $1`,
      [backdated.id],
    );
    expect(backdatedMovement.day).toBe('2026-11-02');
    const [saleMovementDay] = await q(
      db,
      `SELECT "movementDate"::text AS day FROM stock_movements
        WHERE "referenceType" = 'SALES_INVOICE' AND "referenceId" = $1`,
      [SALE],
    );
    expect(saleMovementDay.day).toBe('2026-11-05');
    const [saleEntryDay] = await q(
      db,
      `SELECT "entryDate"::text AS day FROM journal_entries
        WHERE "sourceType" = 'SALES_INVOICE' AND "sourceId" = $1`,
      [SALE],
    );
    expect(saleEntryDay.day).toBe('2026-11-05');
    const warning = posted.warnings?.[0];
    expect(warning?.code).toBe('PURCHASE_BACKDATED');
    expect(warning?.params).toMatchObject({ items: '1', date: '2026-11-02', latest: '2026-11-05' });
    expect(warning?.message).toContain('2026-11-02');
    expect(warning?.messageAr).toContain('2026-11-02');

    // Nothing already posted moved: same lines, same accounts, same figures.
    expect(await saleJournalLines(db)).toEqual(before);
    const [saleLineAfter] = await q(
      db,
      `SELECT "unitCost"::text AS unit_cost, "costTotal"::text AS cost_total FROM sales_invoice_lines WHERE id = $1`,
      [SALE_LINE],
    );
    expect(saleLineAfter).toEqual(saleLineBefore);
    const [saleMovementAfter] = await q(
      db,
      `SELECT "unitCost"::text AS unit_cost, "totalCost"::text AS total_cost FROM stock_movements
        WHERE "referenceType" = 'SALES_INVOICE' AND "referenceId" = $1`,
      [SALE],
    );
    expect(saleMovementAfter).toEqual(saleMovementBefore);

    // The sale still has exactly one entry: no adjusting or reversing entry was
    // written behind its back.
    const [entries] = await q(
      db,
      `SELECT COUNT(*)::text AS n FROM journal_entries WHERE "sourceType" = 'SALES_INVOICE' AND "sourceId" = $1`,
      [SALE],
    );
    expect(Number(entries.n)).toBe(1);

    // The backdated invoice did post on its own account: goods in, its own
    // entry, and the new cost only for what happens next.
    const [backdatedEntry] = await q(
      db,
      `SELECT COUNT(*)::text AS n FROM journal_entries WHERE "sourceType" = 'PURCHASE_INVOICE' AND "sourceId" = $1`,
      [backdated.id],
    );
    expect(Number(backdatedEntry.n)).toBe(1);
    const [shelf] = await q(
      db,
      `SELECT quantity::text AS quantity, value::text AS value FROM stock_balances
        WHERE "companyId" = $1 AND "branchId" = $2 AND "itemId" = $3`,
      [COMPANY, BRANCH, ITEM],
    );
    expect(Number(shelf.quantity)).toBe(18);
    // 8 left at the frozen cost of 10 is 80, plus the 10 that came in at 20 is
    // 200: the shelf is worth 280 because the sale was not re-costed.
    expect(Number(shelf.value)).toBe(280);
  });

  it('refuses a document whose period is closed, and says which period and how to open it', async () => {
    const { purchases } = servicesWith(db);
    // A finished month: the posting has to stop rather than move the document
    // to another day, because a figure belongs to the period it names.
    await db.query(
      `INSERT INTO fiscal_periods (id, "companyId", code, "nameEn", "nameAr", "startDate", "endDate", status, "updatedAt")
       VALUES ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', $1, '2026-11', 'November 2026', 'نوفمبر 2026',
               DATE '2026-11-01', DATE '2026-11-30', 'CLOSED', now())`,
      [COMPANY],
    );
    const draft = await purchases.create(COMPANY, BRANCH, USER, purchaseDto('2026-11-15', '5', '10') as never);
    const refusal = await purchases.post(COMPANY, USER, draft.id).then(
      () => null,
      (error: unknown) => error as { getResponse?: () => unknown; message?: string },
    );
    expect(refusal).not.toBeNull();
    const body = (typeof refusal?.getResponse === 'function'
      ? refusal.getResponse()
      : refusal?.message) as { code?: string; message?: string } | string;
    const described = typeof body === 'string' ? { message: body } : body ?? {};
    expect(described.code).toBe('PERIOD_CLOSED');
    expect(described.message).toContain('2026-11');
    expect(described.message).toContain('2026-11-01');
    expect(described.message).toContain('2026-11-30');
    expect(described.message).toContain('Fiscal periods');

    // Nothing leaked into the ledger or the shelf while the posting was refused.
    const [counts] = await q(
      db,
      `SELECT (SELECT COUNT(*) FROM stock_movements WHERE "referenceId" = $1)::text AS movements,
              (SELECT COUNT(*) FROM journal_entries WHERE "sourceId" = $1)::text AS entries`,
      [draft.id],
    );
    expect(Number(counts.movements)).toBe(0);
    expect(Number(counts.entries)).toBe(0);
  });

  it('says nothing when the invoice is the latest thing to happen to its items', async () => {
    const { purchases } = await postEarlierPurchaseAndSale();
    const latest = await purchases.create(COMPANY, BRANCH, USER, purchaseDto('2026-11-06', '5', '12') as never);
    const posted = await purchases.post(COMPANY, USER, latest.id);
    expect(posted).not.toHaveProperty('warnings');
  });
});
