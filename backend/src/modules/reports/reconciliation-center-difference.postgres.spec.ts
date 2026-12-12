import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

import { AuditService } from '../../common/audit/audit.service';
import { AccountMapService } from '../accounting/account-map.service';
import { CostCentersService } from '../accounting/cost-centers.service';
import { DocumentNumberService } from '../accounting/document-number.service';
import { FiscalPeriodsService } from '../accounting/fiscal-periods.service';
import { PostingService } from '../accounting/posting.service';
import { WarehouseService } from '../../common/warehouse/warehouse.service';
import { FixedAssetsService } from '../fixed-assets/fixed-assets.service';
import { PartyReconciliationService } from './party-reconciliation.service';
import { ReconciliationCenterService } from './reconciliation-center.service';

const COMPANY = '11111111-1111-4111-8111-111111111111';
const BRANCH = '22222222-2222-4222-8222-222222222222';
const WAREHOUSE = '44444444-4444-4444-8444-444444444444';
const CUSTOMER = '55555555-5555-4555-8555-555555555555';
const AR = '99999999-9999-4999-8999-000000001103';
const INV = '99999999-9999-4999-8999-000000001104';
const EQUITY = '99999999-9999-4999-8999-000000003103';
const ITEM = '77777777-7777-4777-8777-777777777701';

const vmReady =
  !!process.env.DATABASE_URL && (process.env.NODE_OPTIONS ?? '').includes('--experimental-vm-modules');

/// A difference planted on purpose, and the centre naming it.
///
/// Books that agree prove nothing: every section reads zero and a report that
/// always answers "matched" would pass. These cases break the books the two
/// ways they really break - a posting with no document behind it, and a
/// movement whose document posted nothing - and check the centre says which.
(vmReady ? describe : describe.skip)('the reconciliation centre names what it finds', () => {
  let prisma: PrismaClient;
  let center: ReconciliationCenterService;

  const entry = async (
    id: string,
    number: string,
    date: string,
    lines: Array<[string, string, string]>,
    source?: { type: string; id: string },
  ) => {
    const debit = lines.reduce((sum, line) => sum + Number(line[1]), 0);
    const credit = lines.reduce((sum, line) => sum + Number(line[2]), 0);
    await prisma.$executeRawUnsafe(
      `INSERT INTO journal_entries(id,"companyId","branchId","entryNumber","entryDate",status,"totalDebit","totalCredit","sourceType","sourceId","sourceNumber","updatedAt")
       VALUES ('${id}','${COMPANY}','${BRANCH}','${number}','${date}','POSTED',${debit},${credit},
               ${source ? `'${source.type}'` : 'NULL'}, ${source ? `'${source.id}'` : 'NULL'},
               ${source ? `'${number}'` : 'NULL'}, now())`,
    );
    let lineNumber = 0;
    for (const [accountId, lineDebit, lineCredit] of lines) {
      lineNumber += 1;
      await prisma.$executeRawUnsafe(
        `INSERT INTO journal_lines(id,"journalEntryId","lineNumber","accountId",debit,credit)
         VALUES (gen_random_uuid(),'${id}',${lineNumber},'${accountId}',${lineDebit},${lineCredit})`,
      );
    }
  };

  beforeEach(async () => {
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
    await prisma.$executeRawUnsafe(
      'TRUNCATE companies, branches, warehouses, customers, items, accounts, journal_entries, journal_lines, sales_invoices, sales_invoice_lines, stock_movements, stock_balances, warehouse_stock_balances CASCADE',
    );
    for (const stmt of [
      `INSERT INTO companies(id,code,"nameEn","nameAr","updatedAt") VALUES ('${COMPANY}','CO','Company','شركة',now())`,
      `INSERT INTO branches(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES ('${BRANCH}','${COMPANY}','B','Branch','فرع',now())`,
      `INSERT INTO warehouses(id,"companyId","branchId",code,"nameEn","nameAr","isDefault","isActive","updatedAt") VALUES ('${WAREHOUSE}','${COMPANY}','${BRANCH}','W','Store','مخزن',true,true,now())`,
      `INSERT INTO customers(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES ('${CUSTOMER}','${COMPANY}','C1','Buyer','مشتري',now())`,
      `INSERT INTO items(id,"companyId",code,"nameEn","nameAr",unit,"isStockTracked","isActive","updatedAt") VALUES ('${ITEM}','${COMPANY}','I1','Item','صنف','قطعة',true,true,now())`,
      `INSERT INTO accounts(id,"companyId",code,"nameEn","nameAr",type,"isPostable","isActive","updatedAt") VALUES
         ('${AR}','${COMPANY}','1103','Receivables','مدينون','ASSET',true,true,now()),
         ('${INV}','${COMPANY}','1104','Inventory','مخزون','ASSET',true,true,now()),
         ('${EQUITY}','${COMPANY}','3103','Opening equity','رأس المال الافتتاحي','EQUITY',true,true,now())`,
      // The centre reads the branch balance the shop's reports read, not the
      // per-warehouse split.
      `INSERT INTO stock_balances("companyId","branchId","itemId",quantity,value,"updatedAt")
         VALUES ('${COMPANY}','${BRANCH}','${ITEM}',10,600,now())`,
    ]) {
      await prisma.$executeRawUnsafe(stmt);
    }
    center = new ReconciliationCenterService(
      prisma as never,
      new PartyReconciliationService(prisma as never),
      new FixedAssetsService(
        prisma as never,
        new DocumentNumberService(),
        new PostingService(
          new DocumentNumberService(),
          new FiscalPeriodsService(prisma as never, new AuditService(prisma as never)),
          new CostCentersService(prisma as never, new AuditService(prisma as never)),
        ),
        new AccountMapService(),
        new AuditService(prisma as never),
        new WarehouseService(prisma as never, new AuditService(prisma as never)),
      ),
    );
  });

  afterEach(async () => { await prisma.$disconnect(); });

  const section = async (key: string) => {
    const answer = await center.center(COMPANY, { asOf: '2026-12-31' });
    const found = answer.sections.find((row) => row.key === key);
    expect(found).toBeDefined();
    return found!;
  };

  const received = async (quantity: number, unitCost: number) => {
    await prisma.$executeRawUnsafe(
      `INSERT INTO stock_movements(id,"companyId","branchId","warehouseId","itemId","movementDate",direction,quantity,"unitCost","totalCost","referenceType","referenceId","referenceNumber")
       VALUES (gen_random_uuid(),'${COMPANY}','${BRANCH}','${WAREHOUSE}','${ITEM}','2026-12-01','IN',${quantity},${unitCost},${quantity * unitCost},'STOCK_DOCUMENT','99999999-9999-4999-8999-000000000001','GR-1')`,
    );
  };

  it('says nothing is wrong when the books agree', async () => {
    // Stock 600, built by a movement of its own, and the ledger holds 600.
    await received(10, 60);
    await entry(
      '77777777-7777-4777-8777-000000000001',
      'JE-1',
      '2026-12-01',
      [
        [INV, '600', '0'],
        [EQUITY, '0', '600'],
      ],
      { type: 'STOCK_DOCUMENT', id: '99999999-9999-4999-8999-000000000001' },
    );
    const inventory = await section('inventory');
    expect(inventory.status).toBe('matched');
    expect(inventory.difference).toBe('0.0000');
    expect(inventory.reason).toBeNull();
  });

  it('names the entry that moved the inventory account with no movement behind it', async () => {
    await received(10, 60);
    await entry(
      '77777777-7777-4777-8777-000000000001',
      'JE-1',
      '2026-12-01',
      [
        [INV, '600', '0'],
        [EQUITY, '0', '600'],
      ],
      { type: 'STOCK_DOCUMENT', id: '99999999-9999-4999-8999-000000000001' },
    );
    // A posting on its own: nothing moved on a shelf, and the two sides part.
    await entry('77777777-7777-4777-8777-000000000002', 'JE-9', '2026-12-05', [
      [INV, '250', '0'],
      [EQUITY, '0', '250'],
    ]);
    const inventory = await section('inventory');
    expect(inventory.status).toBe('difference');
    expect(inventory.difference).toBe('-250.0000');
    expect(inventory.reason).toContain('JE-9');
    expect(inventory.reason).toContain('250.00');
  });

  it('names the movement whose document posted nothing', async () => {
    await received(10, 60);
    await entry(
      '77777777-7777-4777-8777-000000000001',
      'JE-1',
      '2026-12-01',
      [
        [INV, '600', '0'],
        [EQUITY, '0', '600'],
      ],
      { type: 'STOCK_DOCUMENT', id: '99999999-9999-4999-8999-000000000001' },
    );
    // Goods left the shelf against a document that never reached the ledger.
    await prisma.$executeRawUnsafe(
      `INSERT INTO stock_movements(id,"companyId","branchId","warehouseId","itemId","movementDate",direction,quantity,"unitCost","totalCost","referenceType","referenceId","referenceNumber")
       VALUES (gen_random_uuid(),'${COMPANY}','${BRANCH}','${WAREHOUSE}','${ITEM}','2026-12-06','OUT',2,60,120,'SALES_INVOICE','99999999-9999-4999-8999-000000000009','SI-LOST')`,
    );
    const inventory = await section('inventory');
    // The books still agree with each other: the balance and the account both
    // say 600. What does not agree is the balance and the movements that were
    // supposed to build it.
    expect(inventory.status).toBe('difference');
    expect(inventory.difference).toBe('0.0000');
    expect(inventory.reason).toContain('SI-LOST');
    expect(inventory.reason).toContain('120.00');
  });

  it('names the receivable posting that no invoice explains', async () => {
    // The control account carries 400 that no invoice put there.
    await entry('77777777-7777-4777-8777-000000000003', 'JE-7', '2026-12-07', [
      [AR, '400', '0'],
      [EQUITY, '0', '400'],
    ]);
    const receivables = await section('receivables');
    expect(receivables.status).toBe('difference');
    expect(receivables.difference).toBe('400.0000');
    expect(receivables.reason).toContain('400');
  });


  // What the seven difference cases sent to us add up to, checked against this
  // centre rather than assumed:
  //
  //  * a cost posting with no movement behind it (case 1), a movement whose
  //    document posted nothing (case 2) and a return whose cost was never
  //    reversed (case 3) are the three tests above, whatever the amounts;
  //  * an opening balance entered as a period entry (case 5, first picture)
  //    reaches the party section as a receivable posting no invoice explains,
  //    so it is named there - measured, not guessed: the section answered a
  //    difference of 500 when the entry was added to books that agreed;
  //  * a transfer recorded on one side only (case 4) moves the branch balance
  //    and the branch ledger by the same amount, so only a per-warehouse
  //    comparison would see it, and this centre compares the branch balance the
  //    shop's reports read;
  //  * a receipt with no allocation (case 6) and a purchase return with no
  //    invoice linked (case 7) change no balance at all - they change which
  //    invoices are open, which the ageing report answers.
});