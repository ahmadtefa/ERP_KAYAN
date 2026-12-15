import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { AuditService } from '../../common/audit/audit.service';
import { AuditPurgeService } from '../../common/audit/audit-purge.service';
import { MaintenanceService } from '../../common/maintenance/maintenance';
import { PrismaService } from '../../common/prisma/prisma.service';
import { BackupFile, BackupService } from './backup.service';

/**
 * A backup written by an older build, restored by this one.
 *
 * The file in demo-data was produced on 2026-10-14 and the schema has moved
 * since. An owner who kept a backup and upgraded the program must still be able
 * to restore it, so this restores that exact file into the current schema and
 * compares every table it carried with what came back out again.
 */
const run = process.env.KAYAN_OLD_BACKUP_PG === '1';
(run ? describe : describe.skip)('an older backup file restores on the current build', () => {
  jest.setTimeout(180_000);
  let prisma: PrismaService;
  let service: BackupService;
  const purge = new AuditPurgeService();
  const filePath = join(__dirname, '../../../../demo-data/kayan-company-backup-demo.json');
  let file: BackupFile;
  let companyId = '';

  beforeAll(async () => {
    const database = new URL(process.env.DATABASE_URL ?? '').pathname.slice(1);
    if (database !== 'erp_kayan_acceptance' || process.env.NODE_ENV !== 'test') {
      throw new Error('This check requires the isolated CI acceptance database');
    }
    file = JSON.parse(await readFile(filePath, 'utf8')) as BackupFile;
    companyId = file.companyId;
    prisma = new PrismaService();
    await prisma.$connect();
    await prisma.$executeRawUnsafe(
      `INSERT INTO installation_flags (key, enabled) VALUES ('multi_company', true) ON CONFLICT (key) DO UPDATE SET enabled = true`,
    );
    await prisma.company.create({
      data: { id: companyId, code: `OLD-${randomUUID().slice(0, 6)}`, nameEn: 'Old backup', nameAr: 'نسخة قديمة' },
    });
    service = new BackupService(prisma, new AuditService(prisma), purge, { reconcile: async () => {} } as never, new MaintenanceService());
  });

  afterAll(async () => {
    if (!prisma) return;
    try {
      // Empty the company through the same service first: its rows carry
      // foreign keys to the company and a bare delete would be refused.
      const any = await service.create(companyId);
      const empty = {
        format: 'kayan-backup',
        version: 1,
        createdAt: new Date().toISOString(),
        companyId,
        companyCode: 'DEMO',
        counts: {},
        tables: Object.fromEntries(Object.keys(any.tables).map((name) => [name, []])),
      } as unknown as BackupFile;
      await service.restore(empty, companyId, { replace: true });
      await prisma.$transaction(async (tx) => {
        await purge.openGuard(tx);
        try {
          await tx.auditLog.deleteMany({ where: { companyId } });
        } finally {
          await purge.closeGuard(tx);
        }
        await tx.company.deleteMany({ where: { id: companyId } });
      });
    } finally {
      await prisma.$executeRawUnsafe(`DELETE FROM installation_flags WHERE key = 'multi_company'`);
      await prisma.$disconnect();
    }
  });

  it('restores it and keeps every row it carried', async () => {
    expect(file.format).toBe('kayan-backup');
    const expected = file.counts as unknown as Record<string, number>;

    await service.restore(file, companyId, { replace: true });

    // Compare the tables whose rows belong to this company. Roles, permissions
    // and the audit trail are deliberately left out: the first two are shared
    // installation-wide and this build seeds more of them than the old one did,
    // and a restore writes its own audit line by design.
    const SHARED = new Set(['role', 'rolePermission', 'auditLog']);
    const ownRows = (tables: Record<string, unknown[]>) => {
      const counts: Record<string, number> = {};
      for (const [name, rows] of Object.entries(tables)) {
        if (SHARED.has(name)) continue;
        const list = (rows ?? []) as Array<Record<string, unknown>>;
        if (list.length === 0) continue;
        if (!list.every((row) => row && typeof row === 'object' && 'companyId' in row)) continue;
        counts[name] = list.filter((row) => row.companyId === companyId).length;
      }
      return counts;
    };
    const fromFile = ownRows(file.tables as unknown as Record<string, unknown[]>);
    const exported = await service.create(companyId);
    const fromBuild = ownRows(exported.tables as unknown as Record<string, unknown[]>);
    const lost = Object.keys(fromFile)
      .filter((name) => (fromBuild[name] ?? 0) !== fromFile[name])
      .map((name) => `${name} ${fromFile[name]}->${fromBuild[name] ?? 0}`);
    expect(Object.keys(fromFile).length).toBeGreaterThan(10);
    expect(lost).toEqual([]);

    // And the numbers an owner reads have to be the ones in the file's manifest.
    const one = async (sql: string) =>
      (await prisma.$queryRawUnsafe<Array<Record<string, number | string>>>(sql, companyId))[0];
    const items = await one(`SELECT count(*)::int AS n FROM items WHERE "companyId" = $1::uuid`);
    const customers = await one(`SELECT count(*)::int AS n FROM customers WHERE "companyId" = $1::uuid`);
    const suppliers = await one(`SELECT count(*)::int AS n FROM suppliers WHERE "companyId" = $1::uuid`);
    const sales = await one(`SELECT count(*)::int AS n FROM sales_invoices WHERE "companyId" = $1::uuid`);
    const purchases = await one(`SELECT count(*)::int AS n FROM purchase_invoices WHERE "companyId" = $1::uuid`);
    const stock = await one(`SELECT count(*)::int AS n FROM stock_balances WHERE "companyId" = $1::uuid`);
    const movements = await one(`SELECT count(*)::int AS n FROM stock_movements WHERE "companyId" = $1::uuid`);
    const entries = await one(`SELECT count(*)::int AS n FROM journal_entries WHERE "companyId" = $1::uuid`);
    const balance = await one(
      `SELECT coalesce(sum(l.debit),0)::text AS debit, coalesce(sum(l.credit),0)::text AS credit
         FROM journal_lines l JOIN journal_entries e ON e.id = l."journalEntryId" WHERE e."companyId" = $1::uuid`,
    );
    expect(Number(items.n)).toBe(expected.item);
    expect(Number(customers.n)).toBe(expected.customer);
    expect(Number(suppliers.n)).toBe(expected.supplier);
    expect(Number(sales.n)).toBe(expected.salesInvoice);
    expect(Number(purchases.n)).toBe(expected.purchaseInvoice);
    expect(Number(stock.n)).toBe(expected.stockBalance);
    expect(Number(movements.n)).toBe(expected.stockMovement);
    expect(Number(entries.n)).toBe(expected.journalEntry);
    expect(String(balance.debit)).toBe(String(balance.credit));
  });
});
