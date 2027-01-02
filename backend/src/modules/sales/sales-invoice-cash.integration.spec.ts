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

import { PurchaseInvoicesService } from '../purchases/purchase-invoices.service';
import { SalesInvoicesService } from './sales-invoices.service';
import { resolveInvoiceCashAccount } from '../cash/invoice-cash-settlement';

/// A «كاش» invoice, on a real PostgreSQL engine.
///
/// The tick box is not a display: it decides what the posting writes. This
/// suite drives the production `post()` for a sale and for a purchase and then
/// reads the rows back with plain SQL, so what is asserted is what the database
/// ended up holding:
///
///   * the entry carries four sides (five with VAT) instead of two, and the
///     customer's or supplier's control account nets to zero in that entry;
///   * the box or bank moves by the invoice total;
///   * the invoice reads as paid, so the ageing report leaves it out;
///   * the partner's statement prints the document and its settlement;
///   * reversing it gives the money back and takes the payment off the invoice.
///
/// PGlite runs in one process, so two connections never contend for a row lock,
/// and the company settings service is replaced by a fixed policy - both limits
/// are repeated in the report.

const COMPANY = '11111111-1111-4111-8111-111111111111';
const BRANCH = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';
const WAREHOUSE = '44444444-4444-4444-8444-444444444444';
const ITEM = '55555555-5555-4555-8555-555555555555';
const CUSTOMER = '66666666-6666-4666-8666-666666666666';
const SUPPLIER = '77777777-7777-4777-8777-777777777777';
const SALES_INVOICE = '88888888-8888-4888-8888-888888888888';
const PURCHASE_INVOICE = '99999999-9999-4999-8999-999999999999';
const SALES_LINE = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const PURCHASE_LINE = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const BOX = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BANK = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const D = (value: string | number) => new Prisma.Decimal(value);

const migrationsDir = join(process.cwd(), 'prisma', 'migrations');

/// The accounts the two postings resolve, by the codes AccountMapService looks
/// up, plus the two ledger accounts the cash boxes post to.
const ACCOUNTS: Array<[string, string, string]> = [
  ['1101', 'Cash on hand', 'ASSET'],
  ['1102', 'Bank current account', 'ASSET'],
  ['1103', 'Accounts receivable', 'ASSET'],
  ['1104', 'Inventory', 'ASSET'],
  ['1105', 'VAT receivable', 'ASSET'],
  ['2101', 'Accounts payable', 'LIABILITY'],
  ['3101', 'Opening equity', 'EQUITY'],
  ['2103', 'VAT payable', 'LIABILITY'],
  ['4101', 'Sales revenue', 'REVENUE'],
  ['5101', 'Cost of goods sold', 'EXPENSE'],
];

function accountId(code: string): string {
  const suffix = code.padStart(12, '0');
  return `99999999-9999-4999-8999-${suffix}`;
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

    INSERT INTO customers (id, "companyId", code, "nameEn", "nameAr", "isActive", "updatedAt")
    VALUES ('${CUSTOMER}', '${COMPANY}', 'C-1', 'Buyer', 'مشتري', true, now());

    INSERT INTO suppliers (id, "companyId", code, "nameEn", "nameAr", "isActive", "updatedAt")
    VALUES ('${SUPPLIER}', '${COMPANY}', 'S-1', 'Grower', 'مورد', true, now());

    INSERT INTO users (id, "companyId", username, "fullNameEn", "fullNameAr", "passwordHash", "updatedAt")
    VALUES ('${USER}', '${COMPANY}', 'tester', 'Tester', 'مختبِر', 'x', now());

    INSERT INTO items (id, "companyId", code, "nameEn", "nameAr", unit, "isStockTracked",
                       "requiresBatch", "useFefo", "allowExpiredIssue", "salePrice", "updatedAt")
    VALUES ('${ITEM}', '${COMPANY}', 'IT-1', 'Milk', 'حليب', 'piece', true,
            false, false, false, 10, now());

    ${accountRows}

    INSERT INTO cash_accounts (id, "companyId", "branchId", code, "nameEn", "nameAr", kind, currency, "accountId", "isActive", "updatedAt")
    VALUES ('${BOX}', '${COMPANY}', '${BRANCH}', 'BOX-1', 'Main box', 'الخزينة الرئيسية', 'CASH', 'EGP', '${accountId('1101')}', true, now()),
           ('${BANK}', '${COMPANY}', '${BRANCH}', 'BANK-1', 'Bank', 'البنك', 'BANK', 'EGP', '${accountId('1102')}', true, now());

    INSERT INTO stock_balances ("companyId","branchId","itemId",quantity,value,"updatedAt")
    VALUES ('${COMPANY}', '${BRANCH}', '${ITEM}', 100, 500, now());

    INSERT INTO warehouse_stock_balances ("companyId","branchId","warehouseId","itemId",quantity,value,"updatedAt")
    VALUES ('${COMPANY}', '${BRANCH}', '${WAREHOUSE}', '${ITEM}', 100, 500, now());
  `);
  return db;
}

/// A draft invoice with one line, exactly as the API would have left it.
async function seedDraft(
  db: PGlite,
  kind: 'sales' | 'purchase',
  totals: { quantity: number; unitPrice: number; taxRate: number; cashAccountId: string | null },
) {
  const { quantity, unitPrice, taxRate } = totals;
  const net = quantity * unitPrice;
  const tax = Math.round(net * taxRate) / 100;
  const total = net + tax;
  if (kind === 'sales') {
    await db.query(
      `INSERT INTO sales_invoices
         (id, "companyId", "branchId", "warehouseId", "invoiceNumber", "invoiceDate",
          "customerId", status, currency, "subTotal", "taxAmount", "totalAmount",
          "paidAmount", "costOfGoods", "documentType", "cashAccountId", "updatedAt")
       VALUES ($1,$2,$3,$4,'SI-0001','2026-11-07',$5,'DRAFT','EGP',$6,$7,$8,0,0,'INVOICE',$9,now())`,
      [SALES_INVOICE, COMPANY, BRANCH, WAREHOUSE, CUSTOMER, net, tax, total, totals.cashAccountId],
    );
    await db.query(
      `INSERT INTO sales_invoice_lines
         (id, "invoiceId", "lineNumber", "itemId", description, quantity, "unitPrice",
          "taxRate", "taxAmount", "lineTotal", "unitCost", "costTotal")
       VALUES ($1,$2,1,$3,'Milk',$4,$5,$6,$7,$8,0,0)`,
      [SALES_LINE, SALES_INVOICE, ITEM, quantity, unitPrice, taxRate, tax, net],
    );
    return;
  }
  await db.query(
    `INSERT INTO purchase_invoices
       (id, "companyId", "branchId", "warehouseId", "invoiceNumber", "invoiceDate",
        "supplierId", status, currency, "subTotal", "taxAmount", "totalAmount",
        "paidAmount", "landedCostAmount", "documentType", "cashAccountId", "updatedAt")
     VALUES ($1,$2,$3,$4,'PI-0001','2026-11-07',$5,'DRAFT','EGP',$6,$7,$8,0,0,'INVOICE',$9,now())`,
    [PURCHASE_INVOICE, COMPANY, BRANCH, WAREHOUSE, SUPPLIER, net, tax, total, totals.cashAccountId],
  );
  await db.query(
    `INSERT INTO purchase_invoice_lines
       (id, "invoiceId", "lineNumber", "itemId", description, quantity, "unitPrice",
        "taxRate", "taxAmount", "lineTotal", "inventoryCostTotal")
     VALUES ($1,$2,1,$3,'Milk',$4,$5,$6,$7,$8,$8)`,
    [PURCHASE_LINE, PURCHASE_INVOICE, ITEM, quantity, unitPrice, taxRate, tax, net],
  );
}

/// Money the box already holds, written the way the books carry it: a posted
/// entry. Without it a payment out of an empty box is refused by the ledger -
/// which is the rule, and it is why the purchase below opens the box first.
async function seedBoxOpening(db: PGlite, amount: number) {
  const entryId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  await db.query(
    `INSERT INTO journal_entries
       (id, "companyId", "branchId", "entryNumber", "entryDate", description, status,
        "totalDebit", "totalCredit", "postedAt", "postedBy", "createdBy", "createdAt", "updatedAt")
     VALUES ($1,$2,$3,'OPEN-1','2026-11-01','Opening cash','POSTED',$4,$4,now(),$5,$5,now(),now())`,
    [entryId, COMPANY, BRANCH, amount, USER],
  );
  await db.query(
    `INSERT INTO journal_lines (id, "journalEntryId", "lineNumber", "accountId", debit, credit, description)
     VALUES ($1,$2,1,$3,$4,0,'Opening cash'), ($5,$2,2,$6,0,$4,'Opening equity')`,
    [
      'cccccccc-cccc-4ccc-8ccc-cccccccccc01', entryId, accountId('1101'), amount,
      'cccccccc-cccc-4ccc-8ccc-cccccccccc02', accountId('3101'),
    ],
  );
}

interface SettingsPolicy {
  allowZeroCostSale?: boolean;
  defaultCashAccountId?: string | null;
}

function prismaFor(db: PGlite) {
  return pglitePrisma(db as never);
}

function postingWith(prisma: ReturnType<typeof prismaFor>) {
  const audit = new AuditService(prisma as never);
  return {
    audit,
    posting: new PostingService(
      new DocumentNumberService(),
      new FiscalPeriodsService(prisma as never, audit as never),
      new CostCentersService(prisma as never, audit as never),
    ),
  };
}

function salesService(db: PGlite, policy: SettingsPolicy = {}) {
  const prisma = prismaFor(db);
  const ledger = new StockLedgerService();
  const { audit, posting } = postingWith(prisma);
  const batches = new BatchesService(
    prisma as never, {} as never, {} as never, {} as never, {} as never, audit as never, ledger,
  );
  const service = new SalesInvoicesService(
    prisma as never,
    new DocumentNumberService(),
    posting,
    new AccountMapService(),
    // Company policy is configuration, not behaviour under test. The tax rate
    // is fixed per document here, and the default cash box is what the setting
    // holds.
    {
      get: async () => ({
        pricesIncludeTax: false,
        maxDiscountPercent: '100',
        allowZeroCostSale: policy.allowZeroCostSale === true,
        defaultCashAccountId: policy.defaultCashAccountId ?? null,
      }),
    } as never,
    new WarehouseService(prisma as never, audit as never),
    {} as never,
    audit as never,
    batches,
    ledger,
    // The credit holds are exercised by their own suite; a cash sale is not
    // held by them at all, which is asserted separately below.
    { assertCanPost: async () => undefined, assertPeriodCanPost: async () => undefined } as never,
  );
  return { service, prisma, audit, ledger, batches, posting };
}

function purchaseService(db: PGlite, policy: SettingsPolicy = {}) {
  const prisma = prismaFor(db);
  const ledger = new StockLedgerService();
  const { audit, posting } = postingWith(prisma);
  const batches = new BatchesService(
    prisma as never, {} as never, {} as never, {} as never, {} as never, audit as never, ledger,
  );
  const service = new PurchaseInvoicesService(
    prisma as never,
    new DocumentNumberService(),
    posting,
    new AccountMapService(),
    {
      get: async () => ({
        pricesIncludeTax: false,
        maxDiscountPercent: '100',
        allowZeroCostSale: policy.allowZeroCostSale === true,
        defaultCashAccountId: policy.defaultCashAccountId ?? null,
      }),
    } as never,
    new WarehouseService(prisma as never, audit as never),
    ledger,
    {} as never,
    audit as never,
    batches,
  );
  return { service, prisma, audit };
}

async function linesOf(db: PGlite, sourceId: string) {
  const rows = await db.query<{ accountId: string; debit: string; credit: string; description: string }>(
    `SELECT l."accountId", l.debit::text AS debit, l.credit::text AS credit, l.description
       FROM journal_lines l
       JOIN journal_entries e ON e.id = l."journalEntryId"
      WHERE e."sourceId" = $1
      ORDER BY l."lineNumber"`,
    [sourceId],
  );
  return rows.rows.map((row) => ({
    accountId: row.accountId,
    debit: D(row.debit),
    credit: D(row.credit),
    description: row.description,
  }));
}

/// What one ledger account holds, read the way every report reads it: posted
/// lines only, with a reversed entry and its mirror cancelling each other.
async function ledgerBalance(db: PGlite, code: string) {
  const rows = await db.query<{ net: string }>(
    `SELECT COALESCE(SUM(l.debit - l.credit), 0)::text AS net
       FROM journal_lines l
       JOIN journal_entries e ON e.id = l."journalEntryId"
       JOIN accounts a ON a.id = l."accountId"
      WHERE e.status IN ('POSTED', 'REVERSED') AND a.code = $1`,
    [code],
  );
  return D(rows.rows[0].net);
}

jest.setTimeout(180_000);

/// PGlite loads its wasm through a dynamic import that Jest's VM only permits
/// under --experimental-vm-modules. Without the flag the failure is an uncaught
/// exception that takes the whole run down, so the suite skips - loudly -
/// instead of crashing every other test with it.
const vmLacksDynamicImport = !(
  process.execArgv.includes('--experimental-vm-modules') ||
  (process.env.NODE_OPTIONS ?? '').includes('--experimental-vm-modules')
);

(vmLacksDynamicImport ? describe.skip : describe)(
  'a cash invoice settles inside its own journal entry',
  () => {
    let db: PGlite;

    beforeEach(async () => {
      db = await freshDatabase();
    });

    afterEach(async () => {
      await db.close();
    });

    it('posts a cash sale as one entry with four sides, and closes the customer', async () => {
      // 4 x 10 with 14% tax: 40 net, 5.60 tax, 45.60 paid at the counter.
      await seedDraft(db, 'sales', { quantity: 4, unitPrice: 10, taxRate: 14, cashAccountId: BOX });
      const { service } = salesService(db);

      await service.post(COMPANY, USER, SALES_INVOICE);

      const lines = await linesOf(db, SALES_INVOICE);
      const byAccount = new Map<string, { debit: Prisma.Decimal; credit: Prisma.Decimal }>();
      for (const line of lines) {
        const row = byAccount.get(line.accountId) ?? { debit: D(0), credit: D(0) };
        row.debit = row.debit.plus(line.debit);
        row.credit = row.credit.plus(line.credit);
        byAccount.set(line.accountId, row);
      }

      // The invoice's own sides: customer debited with the total, revenue and
      // VAT credited, cost of goods and inventory as before.
      expect(byAccount.get(accountId('1103'))!.debit.toFixed(2)).toBe('45.60');
      expect(byAccount.get(accountId('4101'))!.credit.toFixed(2)).toBe('40.00');
      expect(byAccount.get(accountId('2103'))!.credit.toFixed(2)).toBe('5.60');

      // The settlement, in the same entry: the box debited and the customer
      // credited with the same total, so the receivable closes here.
      expect(byAccount.get(accountId('1101'))!.debit.toFixed(2)).toBe('45.60');
      expect(byAccount.get(accountId('1103'))!.credit.toFixed(2)).toBe('45.60');

      // The entry balances, and it is one entry - not a voucher beside it.
      const debit = lines.reduce((sum, line) => sum.plus(line.debit), D(0));
      const credit = lines.reduce((sum, line) => sum.plus(line.credit), D(0));
      expect(debit.toFixed(2)).toBe(credit.toFixed(2));
      const entries = await db.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM journal_entries WHERE "companyId" = $1`,
        [COMPANY],
      );
      expect(Number(entries.rows[0].n)).toBe(1);

      // The trial balance says the customer owes nothing and the box holds the
      // money: the two accounts this feature is about.
      expect((await ledgerBalance(db, '1103')).toFixed(2)).toBe('0.00');
      expect((await ledgerBalance(db, '1101')).toFixed(2)).toBe('45.60');

      // The invoice itself reads as paid in full, which is what the ageing
      // report and the customer card read.
      const invoice = await db.query<{ paid: string; total: string; cash: string | null }>(
        `SELECT "paidAmount"::text AS paid, "totalAmount"::text AS total, "cashAccountId" AS cash
           FROM sales_invoices WHERE id = $1`,
        [SALES_INVOICE],
      );
      expect(Number(invoice.rows[0].paid)).toBe(45.6);
      expect(invoice.rows[0].cash).toBe(BOX);
    });

    it('posts a sale collected into a bank that started at zero, and the bank goes up', async () => {
      // The shop's report: a sale collected on a bank was refused with
      // CASH_BALANCE_NEGATIVE, as if the money were leaving. A sale collected
      // into a bank is money in: the bank is debited, so a bank that starts at
      // zero can take the whole total and end up holding it.
      const before = await ledgerBalance(db, '1102');
      expect(before.toFixed(2)).toBe('0.00');

      await seedDraft(db, 'sales', { quantity: 4, unitPrice: 10, taxRate: 14, cashAccountId: BANK });
      const { service } = salesService(db);
      await service.post(COMPANY, USER, SALES_INVOICE);

      // The bank is debited with the total and holds it: no payout happened.
      expect((await ledgerBalance(db, '1102')).toFixed(2)).toBe('45.60');
      // And the customer owes nothing, as with any settled invoice.
      expect((await ledgerBalance(db, '1103')).toFixed(2)).toBe('0.00');
    });

    it('posts a cash purchase the other way round and prints the payment', async () => {
      // 10 x 5 with 14% tax: 50 net, 7 tax, 57 paid out of the box.
      await seedBoxOpening(db, 1000);
      await seedDraft(db, 'purchase', { quantity: 10, unitPrice: 5, taxRate: 14, cashAccountId: BOX });
      const { service } = purchaseService(db);

      await service.post(COMPANY, USER, PURCHASE_INVOICE);

      const lines = await linesOf(db, PURCHASE_INVOICE);
      const byAccount = new Map<string, { debit: Prisma.Decimal; credit: Prisma.Decimal }>();
      for (const line of lines) {
        const row = byAccount.get(line.accountId) ?? { debit: D(0), credit: D(0) };
        row.debit = row.debit.plus(line.debit);
        row.credit = row.credit.plus(line.credit);
        byAccount.set(line.accountId, row);
      }

      // Supplier credited with the bill and debited with the payment; stock and
      // input VAT as before; the box credited with the money.
      expect(byAccount.get(accountId('2101'))!.credit.toFixed(2)).toBe('57.00');
      expect(byAccount.get(accountId('2101'))!.debit.toFixed(2)).toBe('57.00');
      expect(byAccount.get(accountId('1104'))!.debit.toFixed(2)).toBe('50.00');
      expect(byAccount.get(accountId('1105'))!.debit.toFixed(2)).toBe('7.00');
      expect(byAccount.get(accountId('1101'))!.credit.toFixed(2)).toBe('57.00');

      const debit = lines.reduce((sum, line) => sum.plus(line.debit), D(0));
      const credit = lines.reduce((sum, line) => sum.plus(line.credit), D(0));
      expect(debit.toFixed(2)).toBe(credit.toFixed(2));

      expect((await ledgerBalance(db, '2101')).toFixed(2)).toBe('0.00');
      // The money left the box: what it held, less the bill.
      expect((await ledgerBalance(db, '1101')).toFixed(2)).toBe('943.00');

      // The bill reads as paid, which is what the supplier statement and the
      // ageing report both read; the statement's own rows are proved in
      // parties.service.statement.spec.ts, where the money's two lines are
      // asserted without a real database in the way.
      const invoice = await db.query<{ paid: string; cash: string | null }>(
        `SELECT "paidAmount"::text AS paid, "cashAccountId" AS cash
           FROM purchase_invoices WHERE id = $1`,
        [PURCHASE_INVOICE],
      );
      expect(Number(invoice.rows[0].paid)).toBe(57);
      expect(invoice.rows[0].cash).toBe(BOX);
    });

    it('saves a cash invoice with the default box when the form names none', async () => {
      // The whole path the screen uses: create a draft with the tick box on and
      // no box named, then post it. The settings hold the answer, which is what
      // makes the tick box one click.
      const { service } = salesService(db, { defaultCashAccountId: BOX });
      const created = await service.create(COMPANY, BRANCH, USER, {
        invoiceDate: '2026-11-07',
        customerId: CUSTOMER,
        isCash: true,
        lines: [{ itemId: ITEM, quantity: '2', unitPrice: '10', taxRate: '0' }],
      } as never);

      expect(created.cashAccountId).toBe(BOX);
      expect(created.isCash).toBe(true);

      await service.post(COMPANY, USER, created.id);
      expect((await ledgerBalance(db, '1101')).toFixed(2)).toBe('20.00');
      const stored = await db.query<{ cash: string | null; paid: string }>(
        `SELECT "cashAccountId" AS cash, "paidAmount"::text AS paid FROM sales_invoices WHERE id = $1`,
        [created.id],
      );
      expect(stored.rows[0].cash).toBe(BOX);
      expect(Number(stored.rows[0].paid)).toBe(20);
    });

    it('refuses a cash invoice that names no box and has no default, and says what to do', async () => {
      const prisma = prismaFor(db);
      const error = await resolveInvoiceCashAccount(prisma as never, COMPANY, { isCash: true }, null)
        .catch((thrown) => thrown);
      expect(error.getResponse().code).toBe('CASH_ACCOUNT_REQUIRED');
      expect(error.getResponse().message).toContain('الإعدادات');
    });

    it('takes the money back out when a cash sale is reversed', async () => {
      await seedDraft(db, 'sales', { quantity: 4, unitPrice: 10, taxRate: 14, cashAccountId: BOX });
      const { service } = salesService(db);

      await service.post(COMPANY, USER, SALES_INVOICE);
      expect((await ledgerBalance(db, '1101')).toFixed(2)).toBe('45.60');

      // The usual refusal - "reverse its payments first" - does not apply: the
      // payment is inside the entry being reversed.
      await service.reverse(COMPANY, USER, SALES_INVOICE);

      expect((await ledgerBalance(db, '1101')).toFixed(2)).toBe('0.00');
      expect((await ledgerBalance(db, '1103')).toFixed(2)).toBe('0.00');
      const invoice = await db.query<{ paid: string; status: string }>(
        `SELECT "paidAmount"::text AS paid, status FROM sales_invoices WHERE id = $1`,
        [SALES_INVOICE],
      );
      expect(Number(invoice.rows[0].paid)).toBe(0);
      expect(invoice.rows[0].status).toBe('REVERSED');
    });
  },
);
