import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { PGlite } from '@electric-sql/pglite';
import { Prisma } from '@prisma/client';

import { StockDocumentsService } from '../inventory/stock-documents.service';

/**
 * The contracting hook against a real PostgreSQL engine.
 *
 * PGlite is PostgreSQL compiled to WASM: the project's own migration files run
 * on it unchanged, and the hook's own SQL runs against real tables with real
 * constraints. What is proved here is the part that decides where a voucher's
 * counterpart goes: work in progress for a voucher linked to a contract, and
 * exactly the old posting for one that is not.
 */
const COMPANY = '11111111-1111-4111-8111-111111111111';
const BRANCH = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';
const CUSTOMER = '44444444-4444-4444-8444-444444444444';
const CONTRACT = '55555555-5555-4555-8555-555555555555';
const COST_CENTER = '66666666-6666-4666-8666-666666666666';
const ITEM = '77777777-7777-4777-8777-777777777777';
const OTHER_ITEM = '77777777-7777-4777-8777-777777777778';
const WIP_ACCOUNT = '88888888-8888-4888-8888-888888888888';
const INVENTORY_ACCOUNT = '88888888-8888-4888-8888-888888888881';
const DIFFERENCE_ACCOUNT = '88888888-8888-4888-8888-888888888882';
const ISSUE_DOC = '99999999-9999-4999-8999-999999999991';
const RECEIPT_DOC = '99999999-9999-4999-8999-999999999992';
const FREE_DOC = '99999999-9999-4999-8999-999999999993';

const D = (value: string | number) => new Prisma.Decimal(value);

/** Prisma.sql to PGlite's (text, params), as the project's own guard does. */
function pgliteClient(db: PGlite) {
  const run = async (sql: Prisma.Sql) => {
    let text = '';
    sql.strings.forEach((part, index) => {
      text += part;
      if (index < sql.values.length) text += `$${index + 1}`;
    });
    const result = await db.query(text, sql.values as unknown[]);
    return result.rows as unknown[];
  };
  return { $queryRaw: run, $executeRaw: run };
}

jest.setTimeout(300_000);

describe('a voucher on a contract posts to work in progress (real PostgreSQL)', () => {
  let db: PGlite;
  let hook: (document: { id: string; voucherKind: string | null }, valueChange: Prisma.Decimal) => Promise<
    { wipAccountId: string; amount: Prisma.Decimal; costCenterId: string } | null
  >;

  beforeAll(async () => {
    db = new PGlite();
    const dir = join('prisma', 'migrations');
    const dirs = readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
    for (const name of dirs) {
      let sql: string;
      try {
        sql = readFileSync(join(dir, name, 'migration.sql'), 'utf8');
      } catch {
        continue;
      }
      await db.exec(sql);
    }

    const insert = async (sql: string, values: unknown[] = []) => db.query(sql, values);
    await insert(`INSERT INTO companies (id, code, "nameEn", "nameAr", "updatedAt") VALUES ($1,'CO','Company','شركة',now())`, [COMPANY]);
    await insert(`INSERT INTO branches (id, "companyId", code, "nameEn", "nameAr", "updatedAt") VALUES ($1,$2,'A','A','أ',now())`, [BRANCH, COMPANY]);
    await insert(`INSERT INTO users (id, "companyId", username, "fullNameEn", "fullNameAr", "passwordHash", "updatedAt") VALUES ($1,$2,'u','U','م','x',now())`, [USER, COMPANY]);
    await insert(`INSERT INTO customers (id, "companyId", code, "nameEn", "nameAr", "updatedAt") VALUES ($1,$2,'C','Customer','عميل',now())`, [CUSTOMER, COMPANY]);
    await insert(`INSERT INTO items (id, "companyId", code, "nameEn", "nameAr", "isStockTracked", "updatedAt") VALUES ($1,$2,'I1','Cable','كابل',true,now()),($3,$2,'I2','Panel','لوحة',true,now())`, [ITEM, COMPANY, OTHER_ITEM]);
    await insert(`INSERT INTO cost_centers (id, "companyId", code, "nameEn", "nameAr", "updatedAt") VALUES ($1,$2,'K-1','Station','محطة',now())`, [COST_CENTER, COMPANY]);
    await insert(
      `INSERT INTO contracts (id, "companyId", code, "titleAr", "customerId", "serviceItemId", "costCenterId", "contractValue", "advanceAmount", "retentionPercent", status)
       VALUES ($1,$2,'K-1','محطة مياه',$3,$4,$5,100000,0,0,'OPEN')`,
      [CONTRACT, COMPANY, CUSTOMER, ITEM, COST_CENTER],
    );
    // The chart: a grouping parent, the inventory account, the difference
    // account, and «أعمال تحت التنفيذ» which the add-on posts to.
    await insert(
      `INSERT INTO accounts (id, "companyId", code, "nameEn", "nameAr", type, "isPostable", "isActive", "updatedAt") VALUES
         ('88888888-8888-4888-8888-888888888880',$1,'11','Current assets','أصول متداولة','ASSET',false,true,now()),
         ($2,$1,'1104','Inventory','المخزون','ASSET',true,true,now()),
         ($3,$1,'5107','Inventory difference','فروق المخزون','EXPENSE',true,true,now()),
         ($4,$1,'1108','Work in progress - contracting','أعمال تحت التنفيذ','ASSET',true,true,now())`,
      [COMPANY, INVENTORY_ACCOUNT, DIFFERENCE_ACCOUNT, WIP_ACCOUNT],
    );

    // An issue of 10 units at 40.00 each, posted: 400.00 standing in the station.
    await insert(
      `INSERT INTO stock_documents (id, "companyId", "branchId", "documentNumber", kind, "voucherKind", "counterpartyName", "documentDate", status, "updatedAt", "createdAt")
       VALUES ($1,$2,$3,'EX-1','ADJUSTMENT','ISSUE','مقاول','2026-12-01','POSTED',now(),now()),
              ($4,$2,$3,'RV-1','ADJUSTMENT','RECEIPT','مقاول','2026-12-02','DRAFT',now(),now()),
              ($5,$2,$3,'EX-2','ADJUSTMENT','ISSUE','مقاول','2026-12-02','POSTED',now(),now())`,
      [ISSUE_DOC, COMPANY, BRANCH, RECEIPT_DOC, FREE_DOC],
    );
    await insert(
      `INSERT INTO stock_document_lines (id, "documentId", "lineNumber", "itemId", quantity, "unitCost", "totalCost")
       VALUES ('aaaaaaa1-0000-4000-8000-000000000001',$1,1,$2,10,40,400),
              ('aaaaaaa1-0000-4000-8000-000000000002',$3,1,$2,5,40,200),
              ('aaaaaaa1-0000-4000-8000-000000000003',$4,1,$5,3,40,120)`,
      [ISSUE_DOC, ITEM, RECEIPT_DOC, FREE_DOC, OTHER_ITEM],
    );
    await insert(
      `INSERT INTO contracting_stock_links ("stockDocumentId", "companyId", "contractId", "createdBy")
       VALUES ($1,$2,$3,$4), ($5,$2,$3,$4)`,
      [ISSUE_DOC, COMPANY, CONTRACT, USER, RECEIPT_DOC],
    );
    // The posted entry the issue produced: work in progress 400.00 on the
    // contract's cost centre, against inventory.
    await insert(
      `INSERT INTO journal_entries (id, "companyId", "branchId", "entryNumber", "entryDate", status, "totalDebit", "totalCredit", "sourceType", "sourceId", "sourceNumber", "updatedAt")
       VALUES ('bbbbbbb1-0000-4000-8000-000000000001',$1,$2,'JE-1','2026-12-01','POSTED',400,400,'STOCK_DOCUMENT',$3,'EX-1',now())`,
      [COMPANY, BRANCH, ISSUE_DOC],
    );
    await insert(
      `INSERT INTO journal_lines (id, "journalEntryId", "lineNumber", "accountId", debit, credit, "costCenterId")
       VALUES ('ccccccc1-0000-4000-8000-000000000001','bbbbbbb1-0000-4000-8000-000000000001',1,$1,400,0,$2),
              ('ccccccc1-0000-4000-8000-000000000002','bbbbbbb1-0000-4000-8000-000000000001',2,$3,0,400,$2)`,
      [WIP_ACCOUNT, COST_CENTER, INVENTORY_ACCOUNT],
    );

    const service = Object.create(StockDocumentsService.prototype) as StockDocumentsService;
    const client = pgliteClient(db);
    hook = (document, valueChange) =>
      (service as unknown as {
        contractingCounterpart: (
          tx: unknown,
          companyId: string,
          document: { id: string; voucherKind: string | null },
          valueChange: Prisma.Decimal,
        ) => Promise<{ wipAccountId: string; amount: Prisma.Decimal; costCenterId: string } | null>;
      }).contractingCounterpart(client, COMPANY, document, valueChange);
  });

  afterAll(async () => {
    await db.close();
  });

  it('an issue on a contract takes its whole value to work in progress on the contract cost centre', async () => {
    const result = await hook({ id: ISSUE_DOC, voucherKind: 'ISSUE' }, D(-400));
    expect(result).toMatchObject({ wipAccountId: WIP_ACCOUNT, costCenterId: COST_CENTER });
    expect(result?.amount.toFixed(2)).toBe('400.00');
  });

  it('a voucher that is not linked to a contract keeps the old posting', async () => {
    expect(await hook({ id: FREE_DOC, voucherKind: 'ISSUE' }, D(-120))).toBeNull();
  });

  it('a receipt comes back at the cost the material was issued at, not at today’s shelf value', async () => {
    // 5 units at the 40.00 they were issued at, although the shelf values them
    // at 200.00 in total only by coincidence here.
    const result = await hook({ id: RECEIPT_DOC, voucherKind: 'RECEIPT' }, D(200));
    expect(result?.amount.toFixed(2)).toBe('200.00');
    expect(result?.wipAccountId).toBe(WIP_ACCOUNT);
  });

  it('a return never takes the contract below zero: the balance is the limit', async () => {
    await db.query(
      `INSERT INTO stock_document_lines (id, "documentId", "lineNumber", "itemId", quantity, "unitCost", "totalCost")
       VALUES ('aaaaaaa1-0000-4000-8000-000000000009',$1,2,$2,20,40,800)`,
      [RECEIPT_DOC, ITEM],
    );
    const result = await hook({ id: RECEIPT_DOC, voucherKind: 'RECEIPT' }, D(1000));
    // 25 units at 40.00 is 1,000.00 asked for, but only 400.00 stands in the station.
    expect(result?.amount.toFixed(2)).toBe('400.00');
  });

  it('a receipt of something never issued to the contract moves no work in progress', async () => {
    const receipt2 = '99999999-9999-4999-8999-999999999994';
    await db.query(
      `INSERT INTO stock_documents (id, "companyId", "branchId", "documentNumber", kind, "voucherKind", "counterpartyName", "documentDate", status, "updatedAt", "createdAt")
       VALUES ($1,$2,$3,'RV-2','ADJUSTMENT','RECEIPT','مقاول','2026-12-03','DRAFT',now(),now())`,
      [receipt2, COMPANY, BRANCH],
    );
    await db.query(
      `INSERT INTO stock_document_lines (id, "documentId", "lineNumber", "itemId", quantity, "unitCost", "totalCost")
       VALUES ('aaaaaaa1-0000-4000-8000-00000000000a',$1,1,$2,2,60,120)`,
      [receipt2, OTHER_ITEM],
    );
    await db.query(
      `INSERT INTO contracting_stock_links ("stockDocumentId", "companyId", "contractId", "createdBy") VALUES ($1,$2,$3,$4)`,
      [receipt2, COMPANY, CONTRACT, USER],
    );
    // This panel was never issued to the station, so there is no station cost
    // to give back: the whole value stays on inventory differences.
    expect(await hook({ id: receipt2, voucherKind: 'RECEIPT' }, D(120))).toBeNull();
  });
});
