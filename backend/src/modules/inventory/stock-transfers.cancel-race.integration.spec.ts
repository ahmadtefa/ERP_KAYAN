import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

import { AccountMapService } from '../accounting/account-map.service';
import { CostCentersService } from '../accounting/cost-centers.service';
import { DocumentNumberService } from '../accounting/document-number.service';
import { FiscalPeriodsService } from '../accounting/fiscal-periods.service';
import { PostingService } from '../accounting/posting.service';
import { AuditService } from '../../common/audit/audit.service';
import { ApprovalsService } from '../../common/approvals/approvals.service';
import { CompanySettingsService } from '../../common/settings/company-settings.module';
import { WarehouseService } from '../../common/warehouse/warehouse.service';
import { StockLedgerService } from '../../common/warehouse/stock-ledger.service';

import { StockDocumentsService } from './stock-documents.service';
import { StockTransfersService } from './stock-transfers.service';

const COMPANY = '11111111-1111-4111-8111-111111111111';
const BRANCH_A = '22222222-2222-4222-8222-222222222222';
const BRANCH_B = '22222222-2222-4222-8222-222222222223';
const USER_A = '33333333-3333-4333-8333-333333333333';
const USER_B = '33333333-3333-4333-8333-333333333334';
const USER_C = '33333333-3333-4333-8333-333333333335';
const FROM = '44444444-4444-4444-8444-444444444444';
const TO = '55555555-5555-4555-8555-555555555555';
const ITEM = '66666666-6666-4666-8666-666666666666';
const UNIT = '77777777-7777-4777-8777-777777777777';

jest.setTimeout(120_000);
// Needs a PostgreSQL with every migration applied (DATABASE_URL), like the
// other database-backed specs; it is skipped when none is configured. PGlite
// cannot run this one: two connections must contend for the same transfer row.
const vmReady =
  !!process.env.DATABASE_URL &&
  (process.execArgv.includes('--experimental-vm-modules') ||
    (process.env.NODE_OPTIONS ?? '').includes('--experimental-vm-modules'));

/// A receipt of a dispatched transfer racing its cancellation, through the real
/// StockTransfersService and StockDocumentsService against a real PostgreSQL.
/// The cancellation claims the transfer row and then reverses what it finds;
/// the receipt holds the row, posts its document outside that lock, and only
/// then re-checks the status. Exactly one side may win: the loser is refused
/// with a coded refusal, and the shelf totals and posted documents must tell
/// the winner's story - never both, never half.
(vmReady ? describe : describe.skip)('transfer receipt racing its cancellation (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  let docs: StockDocumentsService;
  let transfers: StockTransfersService;

  const shelf = async (warehouseId: string) => {
    const rows = await prisma.$queryRawUnsafe<Array<{ q: string }>>(
      `SELECT COALESCE(SUM(CASE WHEN direction='IN' THEN "quantity" ELSE -"quantity" END),0)::text AS q FROM stock_movements WHERE "companyId"='${COMPANY}' AND "warehouseId"='${warehouseId}' AND "itemId"='${ITEM}'`,
    );
    return Number(rows[0]?.q ?? 0);
  };

  beforeEach(async () => {
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
    await prisma.$executeRawUnsafe('TRUNCATE companies CASCADE');
    for (const stmt of [
      `INSERT INTO companies(id,code,"nameEn","nameAr","updatedAt") VALUES ('${COMPANY}','CO','Company','شركة',now())`,
      `INSERT INTO users(id,"companyId",username,"fullNameEn","fullNameAr","passwordHash","updatedAt") VALUES ('${USER_A}','${COMPANY}','u0','U0','م','x',now()),('${USER_B}','${COMPANY}','u1','U1','م','x',now()),('${USER_C}','${COMPANY}','u2','U2','م','x',now())`,
      `INSERT INTO branches(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES ('${BRANCH_A}','${COMPANY}','A','A','أ',now()),('${BRANCH_B}','${COMPANY}','B','B','ب',now())`,
      `INSERT INTO warehouses(id,"companyId","branchId",code,"nameEn","nameAr","isDefault","isActive","updatedAt") VALUES ('${FROM}','${COMPANY}','${BRANCH_A}','FROM','From','من',true,true,now()),('${TO}','${COMPANY}','${BRANCH_B}','TO','To','إلى',true,true,now())`,
      `INSERT INTO accounts(id,"companyId",code,"nameEn","nameAr",type,"isPostable","isActive","updatedAt") VALUES ('99999999-9999-4999-8999-999999999911','${COMPANY}','1104','Inventory','المخزون','ASSET',true,true,now()),('99999999-9999-4999-8999-999999999912','${COMPANY}','5107','Inventory difference','فروق المخزون','EXPENSE',true,true,now())`,
      `INSERT INTO items(id,"companyId",code,"nameEn","nameAr",unit,"isStockTracked","requiresBatch","useFefo","salePrice","purchasePrice","updatedAt") VALUES('${ITEM}','${COMPANY}','I-1','Item','صنف','piece',true,false,true,0,5,now())`,
      `INSERT INTO item_units(id,"itemId",unit,factor,"isActive","createdAt","updatedAt") VALUES ('${UNIT}','${ITEM}','piece',1,true,now(),now())`,
    ]) await prisma.$executeRawUnsafe(stmt);

    const audit = new AuditService(prisma as never);
    const costCenters = new CostCentersService(prisma as never, audit as never);
    const numbers = new DocumentNumberService();
    const periods = new FiscalPeriodsService(prisma as never, audit as never);
    docs = new StockDocumentsService(
      prisma as never,
      numbers as never,
      new PostingService(numbers as never, periods as never, costCenters as never) as never,
      new AccountMapService() as never,
      audit as never,
      new CompanySettingsService(prisma as never, audit as never) as never,
      new WarehouseService(prisma as never, audit as never) as never,
      costCenters as never,
      new StockLedgerService() as never,
    );
    transfers = new StockTransfersService(
      prisma as never,
      docs as never,
      { record: async () => undefined } as never,
      { raise: async () => ({ id: 'notification' }), resolveEntity: async () => ({ closed: 0 }) } as never,
      new ApprovalsService(prisma as never, { record: async () => undefined } as never),
    );
  });

  afterEach(async () => { await prisma.$disconnect(); });

  const dispatchedTransfer = async () => {
    // Opening stock in the source warehouse: a zero-cost receipt of 20.
    const opening = await docs.create(COMPANY, BRANCH_A, USER_A, {
      idempotencyKey: 'race-opening-0001',
      kind: 'ADJUSTMENT',
      documentDate: '2026-12-01',
      toWarehouseId: FROM,
      reason: 'Synthetic opening',
      lines: [{ itemId: ITEM, quantity: '20' }],
    } as never);
    await docs.post(COMPANY, USER_A, opening.id);
    expect(await shelf(FROM)).toBe(20);

    // A fully dispatched transfer of 10 sits in transit.
    const row = await transfers.create(COMPANY, USER_A, {
      sourceWarehouseId: FROM,
      destinationWarehouseId: TO,
      transferDate: '2026-12-01',
      reason: 'Synthetic race',
      idempotencyKey: 'race-transfer-001',
      lines: [{ itemId: ITEM, quantity: '10' }],
    } as never);
    await transfers.review(COMPANY, USER_B, row.id, 'race-review-0001');
    await transfers.approve(COMPANY, USER_C, row.id, 'race-approve-0001');
    const dispatched = await transfers.dispatch(COMPANY, USER_A, row.id, 'race-dispatch-0001', [
      { lineId: row.lines[0].id, quantity: '10' },
    ]);
    expect(dispatched.status).toBe('DISPATCHED');
    expect(await shelf(FROM)).toBe(10);
    return row;
  };

  it('a receipt of 10 racing the cancellation of a dispatched transfer: one wins, the shelves and documents agree', async () => {
    const row = await dispatchedTransfer();

    // The race: the receipt posts its document while the cancellation claims
    // the row and reverses what it finds.
    const results = await Promise.allSettled([
      transfers.receive(COMPANY, USER_B, row.id, 'race-receive-0001', [
        { lineId: row.lines[0].id, quantity: '10' },
      ]),
      transfers.cancel(COMPANY, USER_A, row.id, 'race-cancel-0001'),
    ]);
    const won = results.filter((r) => r.status === 'fulfilled');
    const lost = results.filter((r) => r.status === 'rejected');
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    // The loser is refused by the status claim or re-check (a receipt meeting a
    // transfer already being cancelled gets the reviewed receive-stage refusal), or asked to retry after a
    // deadlock. Anything else would be a new failure mode.
    const reason = (lost[0] as PromiseRejectedResult).reason as { response?: { code?: string }; status?: number };
    expect(['TRANSFER_CHANGED_RELOAD', 'STOCKXFER_RECEIVE_STAGE', 'CONCURRENT_UPDATE_RETRY']).toContain(reason?.response?.code);

    const final = await transfers.findOne(COMPANY, row.id);
    const from = await shelf(FROM);
    const to = await shelf(TO);
    // Goods are conserved either way: ten units live in exactly one warehouse.
    expect(from + to).toBe(20);
    if (final.status === 'RECEIVED') {
      // The receipt won: the goods arrived, and every transfer document of the
      // transfer is posted - none was reversed under the winner's feet.
      expect(from).toBe(10);
      expect(to).toBe(10);
      const posted = await prisma.stockDocument.findMany({
        where: { companyId: COMPANY, status: 'POSTED' },
        select: { id: true },
      });
      expect(posted.length).toBeGreaterThanOrEqual(2);
    } else {
      // The cancellation won: everything it reversed is undone, the goods are
      // back on the source shelf, and nothing the receipt posted survives as
      // posted stock.
      expect(final.status).toBe('CANCELLED');
      expect(from).toBe(20);
      expect(to).toBe(0);
      const stillPosted = await prisma.stockDocument.findMany({
        where: { companyId: COMPANY, status: 'POSTED' },
        select: { id: true },
      });
      expect(stillPosted).toHaveLength(1); // the opening receipt only
    }
  });

  // The two orderings of the race, forced, so both outcome branches are
  // proven on every run instead of whichever one the timing happens to pick.
  it('cancellation first: the later receipt is refused with a coded refusal, goods are back at the source', async () => {
    const row = await dispatchedTransfer();
    await transfers.cancel(COMPANY, USER_A, row.id, 'order-cancel-0001');
    const refused = await transfers
      .receive(COMPANY, USER_B, row.id, 'order-receive-0001', [{ lineId: row.lines[0].id, quantity: '10' }])
      .then(() => null, (e: { response?: { code?: string } }) => e);
    expect(refused).not.toBeNull();
    expect(['STOCKXFER_RECEIVE_STAGE', 'TRANSFER_CHANGED_RELOAD']).toContain(refused?.response?.code);
    expect((await transfers.findOne(COMPANY, row.id)).status).toBe('CANCELLED');
    expect(await shelf(FROM)).toBe(20);
    expect(await shelf(TO)).toBe(0);
    const posted = await prisma.stockDocument.findMany({ where: { companyId: COMPANY, status: 'POSTED' }, select: { id: true } });
    expect(posted).toHaveLength(1); // the opening receipt only
  });

  it('receipt first: the transfer is received, and a later cancellation undoes every movement', async () => {
    const row = await dispatchedTransfer();
    const received = await transfers.receive(COMPANY, USER_B, row.id, 'order-receive-0002', [
      { lineId: row.lines[0].id, quantity: '10' },
    ]);
    expect(received.status).toBe('RECEIVED');
    expect(await shelf(FROM)).toBe(10);
    expect(await shelf(TO)).toBe(10);
    await transfers.cancel(COMPANY, USER_A, row.id, 'order-cancel-0002');
    expect((await transfers.findOne(COMPANY, row.id)).status).toBe('CANCELLED');
    expect(await shelf(FROM)).toBe(20);
    expect(await shelf(TO)).toBe(0);
    const posted = await prisma.stockDocument.findMany({ where: { companyId: COMPANY, status: 'POSTED' }, select: { id: true } });
    expect(posted).toHaveLength(1);
  });

  it('two cancellations of one transfer at the same moment: nothing is reversed twice, any loser gets a coded refusal', async () => {
    const row = await dispatchedTransfer();
    const results = await Promise.allSettled([
      transfers.cancel(COMPANY, USER_A, row.id, 'dup-cancel-a-000001'),
      transfers.cancel(COMPANY, USER_B, row.id, 'dup-cancel-b-000001'),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled').length).toBeGreaterThanOrEqual(1);
    for (const result of results) {
      if (result.status === 'fulfilled') continue;
      const reason = result.reason as { response?: { code?: string } };
      expect([
        'STOCK_DOCUMENTS_REVERSE_E145',
        'STOCK_DOCUMENTS_REVERSE_E144',
        'TRANSFER_CHANGED_RELOAD',
        'CONCURRENT_UPDATE_RETRY',
      ]).toContain(reason?.response?.code);
    }
    // A refused duplicate leaves the winner to finish; a retry of the loser is
    // an ordinary replay and completes the same cancellation.
    await transfers.cancel(COMPANY, USER_A, row.id, 'dup-cancel-a-000001');
    expect((await transfers.findOne(COMPANY, row.id)).status).toBe('CANCELLED');
    expect(await shelf(FROM)).toBe(20);
    expect(await shelf(TO)).toBe(0);
    const posted = await prisma.stockDocument.findMany({ where: { companyId: COMPANY, status: 'POSTED' }, select: { id: true } });
    expect(posted).toHaveLength(1); // the opening receipt only: no double reversal
  });
});
