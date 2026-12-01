import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { PGlite } from '@electric-sql/pglite';

import { pglitePrisma } from '../../testing/pglite-adapter';
import { ApprovalsService } from '../../common/approvals/approvals.service';
import { StockLedgerService } from '../../common/warehouse/stock-ledger.service';
import { WarehouseService } from '../../common/warehouse/warehouse.service';
import { AccountMapService } from '../accounting/account-map.service';
import { CostCentersService } from '../accounting/cost-centers.service';
import { DocumentNumberService } from '../accounting/document-number.service';
import { FiscalPeriodsService } from '../accounting/fiscal-periods.service';
import { PostingService } from '../accounting/posting.service';
import { StockDocumentsService } from './stock-documents.service';
import { StockTransfersService } from './stock-transfers.service';

/// The money path of a warehouse transfer over a real engine: what the
/// dispatch values the goods at, what the receipt lands them at, and what a
/// shortage write-off carries. The item is NOT batch-tracked, which is the
/// case the transit-lot cost cannot cover: everything must travel on the
/// transfer line's own cost, written by the dispatch after posting.
///
/// Needs PGlite's wasm engine and runs under
/// `NODE_OPTIONS=--experimental-vm-modules`; without it the suite skips.

const COMPANY = '11111111-1111-4111-8111-111111111111';
const BRANCH_A = '22222222-2222-4222-8222-222222222222';
const BRANCH_B = '22222222-2222-4222-8222-222222222223';
const USER = '33333333-3333-4333-8333-333333333333';
const APPROVER = '33333333-3333-4333-8333-333333333334';
const FROM = '44444444-4444-4444-8444-444444444444';
const TO = '55555555-5555-4555-8555-555555555555';
const ITEM = '66666666-6666-4666-8666-666666666666';
const ACCOUNT_INVENTORY = '99999999-9999-4999-8999-999999999991';
const ACCOUNT_DIFF = '99999999-9999-4999-8999-999999999992';

const migrationsDir = join(process.cwd(), 'prisma', 'migrations');

async function database(): Promise<PGlite> {
  const db = new PGlite();
  for (const dir of readdirSync(migrationsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()) {
    try {
      await db.exec(readFileSync(join(migrationsDir, dir, 'migration.sql'), 'utf8'));
    } catch (e) {
      if (!(e instanceof Error) || !e.message.includes('already exists')) throw e;
    }
  }
  await db.exec(`
    INSERT INTO companies (id, code, "nameEn", "nameAr", "updatedAt")
    VALUES ('${COMPANY}', 'CO', 'Company', 'شركة', now());
    INSERT INTO branches (id, "companyId", code, "nameEn", "nameAr", "updatedAt")
    VALUES ('${BRANCH_A}', '${COMPANY}', 'A', 'A', 'أ', now()),
           ('${BRANCH_B}', '${COMPANY}', 'B', 'B', 'ب', now());
    INSERT INTO warehouses (id, "companyId", "branchId", code, "nameEn", "nameAr", "isDefault", "isActive", "updatedAt")
    VALUES ('${FROM}', '${COMPANY}', '${BRANCH_A}', 'FROM', 'From', 'من', true, true, now()),
           ('${TO}', '${COMPANY}', '${BRANCH_B}', 'TO', 'To', 'إلى', true, true, now());
    INSERT INTO users (id, "companyId", username, "fullNameEn", "fullNameAr", "passwordHash", "isActive", "isSuperAdmin", "tokenVersion", "updatedAt")
    VALUES ('${USER}', '${COMPANY}', 'keeper', 'Keeper', 'أمين', 'not-a-real-hash', true, false, 0, now()),
           ('${APPROVER}', '${COMPANY}', 'approver', 'Approver', 'معتمد', 'not-a-real-hash', true, false, 0, now());
    INSERT INTO accounts (id, "companyId", code, "nameEn", "nameAr", type, "isPostable", "isActive", "updatedAt")
    VALUES ('${ACCOUNT_INVENTORY}', '${COMPANY}', '1104', 'Inventory', 'المخزون', 'ASSET', true, true, now()),
           ('${ACCOUNT_DIFF}', '${COMPANY}', '5107', 'Inventory difference', 'فروق المخزون', 'EXPENSE', true, true, now());
    INSERT INTO items (id, "companyId", code, "nameEn", "nameAr", unit, "isStockTracked", "requiresBatch", "useFefo", "salePrice", "updatedAt")
    VALUES ('${ITEM}', '${COMPANY}', 'IT-1', 'Sugar', 'سكر', 'kg', true, false, true, 5, now());
  `);
  return db;
}

function services(db: PGlite) {
  const prisma = pglitePrisma(db);
  const audit = { record: async () => undefined, recordRequired: async () => undefined };
  const numbers = new DocumentNumberService();
  const posting = new PostingService(
    numbers,
    new FiscalPeriodsService(prisma as never, audit as never),
    new CostCentersService(prisma as never, audit as never),
  );
  const ledger = new StockLedgerService();
  const documents = new StockDocumentsService(
    prisma as never,
    numbers as never,
    posting as never,
    new AccountMapService() as never,
    audit as never,
    { get: async () => ({ allowNegativeStock: false }) } as never,
    new WarehouseService(prisma as never, audit as never),
    new CostCentersService(prisma as never, audit as never),
    ledger,
  );
  const notifications = {
    raise: async () => ({ id: 'notification-1' }),
    resolveEntity: async () => ({ closed: 0 }),
  };
  const transfers = new StockTransfersService(
    prisma as never,
    documents as never,
    audit as never,
    notifications as never,
    new ApprovalsService(prisma as never, audit as never),
    { get: async () => ({ segregationOfDuties: false }) } as never,
  );
  return { prisma, documents, transfers };
}

const one = async (db: PGlite, sql: string, args: unknown[] = []) =>
  (await db.query<Record<string, string>>(sql, args)).rows[0];

jest.setTimeout(180_000);
const vmReady =
  process.execArgv.includes('--experimental-vm-modules') ||
  (process.env.NODE_OPTIONS ?? '').includes('--experimental-vm-modules');

(vmReady ? describe : describe.skip)('transfer valuation over a real engine', () => {
  let db: PGlite;
  let documents: StockDocumentsService;
  let transfers: StockTransfersService;
  let transitId: string;

  beforeEach(async () => {
    db = await database();
    ({ documents, transfers } = services(db));
    // Two receipts make the source warehouse average 15: 20 at 10, then 20 at 20.
    for (const [quantity, cost] of [['20', '10'], ['20', '20']] as const) {
      const receipt = (await documents.create(
        COMPANY, BRANCH_A, USER,
        {
          kind: 'ADJUSTMENT', voucherKind: 'RECEIPT', toWarehouseId: FROM,
          documentDate: '2026-11-08', reason: 'opening stock',
          counterpartyName: 'Opening count',
          idempotencyKey: `seed-receipt-${quantity}-${cost}`,
          lines: [{ itemId: ITEM, quantity, unitCost: cost }],
        } as never,
      )) as unknown as { id: string };
      await documents.transitionVoucher(COMPANY, BRANCH_A, USER, receipt.id, 'REVIEW');
      await documents.transitionVoucher(COMPANY, BRANCH_A, USER, receipt.id, 'APPROVE');
      await documents.post(COMPANY, USER, receipt.id, true, BRANCH_A);
    }
    const seeded = await one(db, `SELECT quantity::text q, value::text v FROM warehouse_stock_balances WHERE "warehouseId"=$1 AND "itemId"=$2`, [FROM, ITEM]);
    if (seeded.q !== '40.0000' || seeded.v !== '600.0000') throw new Error(`seed failed: ${JSON.stringify(seeded)}`);
  });
  afterEach(async () => { await db.close(); });

  const openTransfer = async (quantity: string) => {
    const row = await transfers.create(COMPANY, USER, {
      sourceWarehouseId: FROM, destinationWarehouseId: TO, transferDate: '2026-11-21',
      reason: 'valuation', idempotencyKey: `create-${quantity}-${Date.now()}`,
      lines: [{ itemId: ITEM, quantity }],
    } as never);
    await transfers.review(COMPANY, USER, row.id, `review-${row.id.slice(0, 8)}`);
    await transfers.approve(COMPANY, USER, row.id, `approve-${row.id.slice(0, 8)}`);
    return row;
  };
  const shelf = (warehouse: string) =>
    one(db, `SELECT COALESCE(quantity,0)::text q, COALESCE(value,0)::text v FROM warehouse_stock_balances WHERE "warehouseId"=$1 AND "itemId"=$2`, [warehouse, ITEM]);

  it('values dispatch, receipt and the transfer line at the source cost, and transit ends empty of value', async () => {
    const row = await openTransfer('10');
    const dispatched = await transfers.dispatch(COMPANY, USER, row.id, `dispatch-${row.id.slice(0, 8)}`, [{ lineId: row.lines[0].id, quantity: '10' }]);
    // The transfer line carries what the goods were dispatched at: the source
    // warehouse average of 15, not a draft zero.
    expect(dispatched.lines[0].unitCost.toFixed(4)).toBe('15.0000');
    transitId = (await one(db, `SELECT id FROM warehouses WHERE "companyId"=$1 AND "branchId"=$2 AND "isTransit"=true`, [COMPANY, BRANCH_A])).id;
    const inTransit = await shelf(transitId);
    expect(inTransit).toEqual({ q: '10.0000', v: '150.0000' });

    const received = await transfers.receive(COMPANY, USER, row.id, `receive-${row.id.slice(0, 8)}`, [{ lineId: row.lines[0].id, quantity: '10' }]);
    expect(received.status).toBe('RECEIVED');
    // The same 150 arrives at the destination: value is preserved across the
    // branch move, and the transit warehouse holds neither quantity nor value.
    expect(await shelf(TO)).toEqual({ q: '10.0000', v: '150.0000' });
    expect(await shelf(transitId)).toEqual({ q: '0.0000', v: '0.0000' });
    expect(await shelf(FROM)).toEqual({ q: '30.0000', v: '450.0000' });
    const branchB = await one(db, `SELECT quantity::text q, value::text v FROM stock_balances WHERE "branchId"=$1 AND "itemId"=$2`, [BRANCH_B, ITEM]);
    expect(branchB).toEqual({ q: '10.0000', v: '150.0000' });
  });

  it('values every partial receipt at the same dispatch cost', async () => {
    const row = await openTransfer('10');
    await transfers.dispatch(COMPANY, USER, row.id, `dispatch-${row.id.slice(0, 8)}`, [{ lineId: row.lines[0].id, quantity: '10' }]);
    await transfers.receive(COMPANY, USER, row.id, `receive-a-${row.id.slice(0, 8)}`, [{ lineId: row.lines[0].id, quantity: '4' }]);
    const done = await transfers.receive(COMPANY, USER, row.id, `receive-b-${row.id.slice(0, 8)}`, [{ lineId: row.lines[0].id, quantity: '6' }]);
    expect(done.status).toBe('RECEIVED');
    expect(await shelf(TO)).toEqual({ q: '10.0000', v: '150.0000' });
  });

  it('values a returned consignment at the dispatch cost', async () => {
    const row = await openTransfer('10');
    await transfers.dispatch(COMPANY, USER, row.id, `dispatch-${row.id.slice(0, 8)}`, [{ lineId: row.lines[0].id, quantity: '10' }]);
    await transfers.receive(COMPANY, USER, row.id, `receive-${row.id.slice(0, 8)}`, [{ lineId: row.lines[0].id, quantity: '4' }]);
    const settled = await transfers.settle(COMPANY, USER, row.id, `settle-${row.id.slice(0, 8)}`, [{ lineId: row.lines[0].id, returnedQuantity: '6', reason: 'not needed' }]);
    expect(settled.status).toBe('SETTLED');
    // 6 at 15 are back at the source (450 + 90 = 540), 4 at 15 at the destination.
    expect(await shelf(FROM)).toEqual({ q: '36.0000', v: '540.0000' });
    expect(await shelf(TO)).toEqual({ q: '4.0000', v: '60.0000' });
    transitId = (await one(db, `SELECT id FROM warehouses WHERE "companyId"=$1 AND "branchId"=$2 AND "isTransit"=true`, [COMPANY, BRANCH_A])).id;
    expect(await shelf(transitId)).toEqual({ q: '0.0000', v: '0.0000' });
  });

  it('values a shortage write-off and its journal at the dispatch cost', async () => {
    const row = await openTransfer('10');
    await transfers.dispatch(COMPANY, USER, row.id, `dispatch-${row.id.slice(0, 8)}`, [{ lineId: row.lines[0].id, quantity: '10' }]);
    await transfers.receive(COMPANY, USER, row.id, `receive-${row.id.slice(0, 8)}`, [{ lineId: row.lines[0].id, quantity: '8' }]);
    const pending = await transfers.settle(COMPANY, USER, row.id, `settle-${row.id.slice(0, 8)}`, [{ lineId: row.lines[0].id, shortage: '2', reason: 'lost on the road' }]);
    expect(pending.status).toBe('SETTLEMENT_PENDING');
    await transfers.approveSettlement(COMPANY, APPROVER, row.id, `settle-approve-${row.id.slice(0, 8)}`);

    // The write-off line kept the dispatch cost of 15, not the transit blend.
    const writeOff = await one(
      db,
      `SELECT l."unitCost"::text c, l."totalCost"::text t
         FROM stock_document_lines l JOIN stock_documents d ON d.id = l."documentId"
        WHERE d.id = $1`,
      [pending.settlementDocumentId],
    );
    expect(writeOff).toEqual({ c: '15.0000', t: '30.0000' });
    // The difference journal is built on the same figure: 30 against 5107.
    const journal = await one(
      db,
      `SELECT COALESCE(SUM(CASE WHEN a.code='5107' THEN l.debit ELSE 0 END),0)::text diff,
              COALESCE(SUM(CASE WHEN a.code='1104' THEN l.credit ELSE 0 END),0)::text inv
         FROM journal_lines l
         JOIN journal_entries e ON e.id = l."journalEntryId"
         JOIN accounts a ON a.id = l."accountId"
        WHERE e."sourceId" = $1`,
      [pending.settlementDocumentId],
    );
    expect(journal).toEqual({ diff: '30.0000', inv: '30.0000' });
    transitId = (await one(db, `SELECT id FROM warehouses WHERE "companyId"=$1 AND "branchId"=$2 AND "isTransit"=true`, [COMPANY, BRANCH_A])).id;
    expect(await shelf(transitId)).toEqual({ q: '0.0000', v: '0.0000' });
  });
});
