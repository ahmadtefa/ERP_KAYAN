import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AuditService } from '../../common/audit/audit.service';
import { AuditPurgeService } from '../../common/audit/audit-purge.service';
import { MaintenanceService } from '../../common/maintenance/maintenance';
import { PrismaService } from '../../common/prisma/prisma.service';
import { AccountMapService } from '../accounting/account-map.service';
import { CostCentersService } from '../accounting/cost-centers.service';
import { DocumentNumberService } from '../accounting/document-number.service';
import { FiscalPeriodsService } from '../accounting/fiscal-periods.service';
import { PostingService } from '../accounting/posting.service';
import { PartyOffsetsService } from '../parties/party-offsets.service';
import { AgingService } from '../reports/aging.service';
import { ReportsService } from '../reports/reports.service';
import { BackupFile, BackupService } from './backup.service';

/**
 * A company with a posted settlement between one firm's two sides, taken to a
 * file and brought back.
 *
 * The table-coverage test proves the table is named in the backup. It cannot
 * prove the round trip works: a file can carry the rows and lose what they
 * mean. This test reads the numbers a shop reads - the customer's balance, the
 * supplier's, the open invoices and their ages, and the trial balance - takes
 * the backup, empties the company, restores the file, and demands the same
 * numbers to the piaster, with the settlement document itself still there.
 */
const run = process.env.KAYAN_COMPANY_BACKUP_PG === '1';
(run ? describe : describe.skip)('a posted party offset survives the backup round trip', () => {
  jest.setTimeout(300_000);

  let prisma: PrismaService;
  let service: BackupService;
  let offsets: PartyOffsetsService;
  let reports: ReportsService;
  let aging: AgingService;
  const purge = new AuditPurgeService();
  let backupDir: string;
  const originalBackupDir = process.env.KAYAN_BACKUP_DIR;
  const companyId = randomUUID();

  const AR = randomUUID();
  const AP = randomUUID();
  const SALES = randomUUID();
  const PURCH = randomUUID();
  const EQUITY = randomUUID();
  const CUSTOMER = randomUUID();
  const SUPPLIER = randomUUID();
  const SI1 = randomUUID();
  const PI1 = randomUUID();

  beforeAll(async () => {
    const database = new URL(process.env.DATABASE_URL ?? '').pathname.slice(1);
    if (database !== 'erp_kayan_acceptance' || process.env.NODE_ENV !== 'test') {
      throw new Error('The backup round trip requires the isolated CI acceptance database');
    }
    backupDir = await mkdtemp(join(tmpdir(), 'kayan-offset-roundtrip-'));
    process.env.KAYAN_BACKUP_DIR = backupDir;
    prisma = new PrismaService();
    await prisma.$connect();
    await prisma.$executeRawUnsafe(
      `INSERT INTO installation_flags (key, enabled) VALUES ('multi_company', true) ON CONFLICT (key) DO UPDATE SET enabled = true`,
    );
    await prisma.company.create({
      data: { id: companyId, code: `OF-${companyId.slice(0, 8)}`, nameEn: 'Offset round trip', nameAr: 'اختبار المقاصة' },
    });

    const audit = new AuditService(prisma as never);
    const numbers = new DocumentNumberService();
    const posting = new PostingService(
      numbers,
      new FiscalPeriodsService(prisma as never, audit as never),
      new CostCentersService(prisma as never, audit as never),
    );
    offsets = new PartyOffsetsService(prisma as never, numbers, posting, new AccountMapService(), audit);
    reports = new ReportsService(prisma as never);
    aging = new AgingService(prisma as never);
    service = new BackupService(
      prisma,
      new AuditService(prisma),
      purge,
      { reconcile: async () => {} } as never,
      new MaintenanceService(),
    );

    const branchId = randomUUID();
    const userId = randomUUID();
    for (const stmt of [
      `INSERT INTO branches(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES ('${branchId}','${companyId}','B1','Branch','فرع',now())`,
      `INSERT INTO users(id,"companyId",username,"fullNameEn","fullNameAr","passwordHash","updatedAt") VALUES ('${userId}','${companyId}','u-${userId.slice(0, 6)}','U','م','x',now())`,
      `INSERT INTO accounts(id,"companyId",code,"nameEn","nameAr",type,"isPostable","isActive","updatedAt") VALUES
         ('${AR}','${companyId}','1103','Receivables','مدينون','ASSET',true,true,now()),
         ('${AP}','${companyId}','2101','Payables','دائنون','LIABILITY',true,true,now()),
         ('${SALES}','${companyId}','4101','Sales','مبيعات','REVENUE',true,true,now()),
         ('${PURCH}','${companyId}','5201','Purchases','مشتريات','EXPENSE',true,true,now()),
         ('${EQUITY}','${companyId}','3103','Equity','حقوق ملكية','EQUITY',true,true,now())`,
      `INSERT INTO customers(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES ('${CUSTOMER}','${companyId}','C-100','Al Noor','النور',now())`,
      `INSERT INTO suppliers(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES ('${SUPPLIER}','${companyId}','S-100','Al Noor','النور',now())`,
      // Sold them 1000 on credit on 05/12 and bought 700 from them on 06/12.
      `INSERT INTO sales_invoices(id,"companyId","branchId","invoiceNumber","invoiceDate","customerId",status,"documentType","totalAmount","paidAmount","updatedAt")
         VALUES ('${SI1}','${companyId}','${branchId}','SI-1','2026-12-05','${CUSTOMER}','POSTED','INVOICE',1000,0,now())`,
      `INSERT INTO purchase_invoices(id,"companyId","branchId","invoiceNumber","invoiceDate","supplierId",status,"documentType","totalAmount","paidAmount","updatedAt")
         VALUES ('${PI1}','${companyId}','${branchId}','PI-1','2026-12-06','${SUPPLIER}','POSTED','INVOICE',700,0,now())`,
      `INSERT INTO journal_entries(id,"companyId","branchId","entryNumber","entryDate",status,"totalDebit","totalCredit","sourceType","sourceId","sourceNumber","description","createdBy","updatedAt")
         VALUES ('${randomUUID()}','${companyId}','${branchId}','JE-AR','2026-12-05','POSTED',1000,1000,'SALES_INVOICE','${SI1}','SI-1','بيع آجل','${userId}',now()),
                ('${randomUUID()}','${companyId}','${branchId}','JE-AP','2026-12-06','POSTED',700,700,'PURCHASE_INVOICE','${PI1}','PI-1','شراء آجل','${userId}',now())`,
      `INSERT INTO journal_lines(id,"journalEntryId","lineNumber","accountId",debit,credit,description)
         SELECT gen_random_uuid(), id, 1, '${AR}'::uuid, 1000, 0, 'مدينون' FROM journal_entries WHERE "entryNumber" = 'JE-AR' AND "companyId" = '${companyId}'
         UNION ALL SELECT gen_random_uuid(), id, 2, '${SALES}'::uuid, 0, 1000, 'مبيعات' FROM journal_entries WHERE "entryNumber" = 'JE-AR' AND "companyId" = '${companyId}'
         UNION ALL SELECT gen_random_uuid(), id, 1, '${PURCH}'::uuid, 700, 0, 'مشتريات' FROM journal_entries WHERE "entryNumber" = 'JE-AP' AND "companyId" = '${companyId}'
         UNION ALL SELECT gen_random_uuid(), id, 2, '${AP}'::uuid, 0, 700, 'دائنون' FROM journal_entries WHERE "entryNumber" = 'JE-AP' AND "companyId" = '${companyId}'`,
    ]) {
      await prisma.$executeRawUnsafe(stmt);
    }
    // The settlement the whole test is about: 700 between the two sides.
    const draft = await offsets.create(companyId, userId, {
      customerId: CUSTOMER,
      supplierId: SUPPLIER,
      offsetDate: '2026-12-20',
      amount: '700',
      reference: 'مقاصة ديسمبر',
    });
    const posted = await offsets.post(companyId, userId, draft.id);
    expect(posted.journalEntryId).toBeTruthy();
  });

  const emptyFile = (tables: Record<string, unknown[]>) => ({
    format: 'kayan-backup',
    version: 1,
    createdAt: new Date().toISOString(),
    companyId,
    companyCode: 'DEMO',
    counts: {},
    tables: Object.fromEntries(Object.keys(tables).map((name) => [name, []])),
  }) as unknown as BackupFile;

  afterAll(async () => {
    if (!prisma) return;
    try {
      // Emptying the company through the backup clears every table that
      // points at it, so the company row can go without a foreign key fight.
      const any = await service.create(companyId);
      await service.restore(emptyFile(any.tables as Record<string, unknown[]>), companyId, { replace: true });
      await prisma.$transaction(async (tx) => {
        await purge.openGuard(tx);
        try { await tx.auditLog.deleteMany({ where: { companyId } }); } finally { await purge.closeGuard(tx); }
        await tx.company.deleteMany({ where: { id: companyId } });
      });
    } finally {
      await prisma.$executeRawUnsafe(`DELETE FROM installation_flags WHERE key = 'multi_company'`);
      await prisma.$disconnect();
      if (originalBackupDir === undefined) delete process.env.KAYAN_BACKUP_DIR; else process.env.KAYAN_BACKUP_DIR = originalBackupDir;
      if (backupDir) await rm(backupDir, { recursive: true, force: true });
    }
  });

  /// Everything a shop reads about this settlement and the two balances it
  /// changed, taken from the tables rather than from the file.
  const numbers = async () => {
    const customers = await reports.customerBalances(companyId, { asOf: '2026-12-31' } as never);
    const suppliers = await reports.supplierBalances(companyId, { asOf: '2026-12-31' } as never);
    const custAging = await aging.receivables(companyId, { asOf: '2026-12-31' } as never);
    const suppAging = await aging.payables(companyId, { asOf: '2026-12-31' } as never);
    const trial = await prisma.$queryRawUnsafe<Array<{ debit: string; credit: string }>>(
      `SELECT COALESCE(SUM(line.debit),0)::text AS debit, COALESCE(SUM(line.credit),0)::text AS credit
         FROM journal_lines line JOIN journal_entries entry ON entry.id = line."journalEntryId"
        WHERE entry."companyId" = $1::uuid`,
      companyId,
    );
    const document = await prisma.$queryRawUnsafe<Array<Record<string, unknown>>>(
      `SELECT "offsetNumber", "offsetDate"::text AS "offsetDate", amount::text AS amount, status::text AS status,
              "customerId", "supplierId", "journalEntryId", reference
         FROM party_offsets WHERE "companyId" = $1::uuid ORDER BY "offsetNumber"`,
      companyId,
    );
    const lines = await prisma.$queryRawUnsafe<Array<Record<string, unknown>>>(
      `SELECT line.side::text AS side, line."invoiceId", line.amount::text AS amount
         FROM party_offset_lines line JOIN party_offsets head ON head.id = line."offsetId"
        WHERE head."companyId" = $1::uuid ORDER BY line.side, line."invoiceId"`,
      companyId,
    );
    return {
      customers: customers.rows.map((row) => ({ code: row.code ?? null, balance: row.balance })),
      suppliers: suppliers.rows.map((row) => ({ code: row.code ?? null, balance: row.balance })),
      custAging: custAging.rows.map((row) => JSON.parse(JSON.stringify(row))),
      suppAging: suppAging.rows.map((row) => JSON.parse(JSON.stringify(row))),
      trial: { debit: Number(trial[0].debit), credit: Number(trial[0].credit) },
      document: JSON.parse(JSON.stringify(document)),
      lines: JSON.parse(JSON.stringify(lines)),
    };
  };

  it('carries the settlement in the file, and brings back the same balances, ages and trial balance', async () => {
    const before = await numbers();
    // The settlement did what it was for: the customer owes 300 and the
    // supplier owes nothing.
    expect(before.customers).toEqual([{ code: 'C-100', balance: '300.0000' }]);
    expect(before.suppliers).toEqual([{ code: 'S-100', balance: '0.0000' }]);
    expect(before.document).toHaveLength(1);
    expect(before.lines).toHaveLength(2);
    expect(before.trial.debit).toBe(before.trial.credit);

    const file = await service.create(companyId);
    const tables = file.tables as Record<string, Array<Record<string, unknown>>>;
    // The file itself carries the document and its two lines, not only the
    // journal entry the settlement posted.
    expect(tables.partyOffset).toHaveLength(1);
    expect(tables.partyOffsetLine).toHaveLength(2);

    // Empty the company, then restore the file that was just written.
    await service.restore(emptyFile(tables), companyId, { replace: true });
    const emptied = await numbers();
    expect(emptied.document).toEqual([]);

    await service.restore(file, companyId, { replace: true });
    const after = await numbers();
    // To the piaster, and the document is the same document.
    expect(after.customers).toEqual(before.customers);
    expect(after.suppliers).toEqual(before.suppliers);
    expect(after.custAging).toEqual(before.custAging);
    expect(after.suppAging).toEqual(before.suppAging);
    expect(after.trial).toEqual(before.trial);
    expect(after.document).toEqual(before.document);
    expect(after.lines).toEqual(before.lines);
  });
});
