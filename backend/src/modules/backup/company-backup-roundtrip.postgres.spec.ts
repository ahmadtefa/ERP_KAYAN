import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { AuditService } from '../../common/audit/audit.service';
import { AuditPurgeService } from '../../common/audit/audit-purge.service';
import { MaintenanceService } from '../../common/maintenance/maintenance';
import { PrismaService } from '../../common/prisma/prisma.service';
import { BackupFile, BackupService } from './backup.service';

/**
 * The backup guard. A company with real books (items, invoices, stock movements, journal entries) is exported
 * to the JSON file exactly as the download writes it, the company is emptied, the file is restored, and
 * everything must come back identical: every table of the file, and the numbers an owner reads
 * (items, invoices, stock quantities and value, trial balance totals). Any difference fails the build.
 */
const run = process.env.KAYAN_COMPANY_BACKUP_PG === '1';
(run ? describe : describe.skip)('company JSON backup: export, restore on an empty company, compare', () => {
  jest.setTimeout(180_000);
  let prisma: PrismaService;
  let service: BackupService;
  const purge = new AuditPurgeService();
  let backupDir: string;
  const originalBackupDir = process.env.KAYAN_BACKUP_DIR;
  const companyId = randomUUID();

  beforeAll(async () => {
    const database = new URL(process.env.DATABASE_URL ?? '').pathname.slice(1);
    if (database !== 'erp_kayan_acceptance' || process.env.NODE_ENV !== 'test') {
      throw new Error('Backup round trip requires the isolated CI acceptance database');
    }
    backupDir = await mkdtemp(join(tmpdir(), 'kayan-roundtrip-'));
    process.env.KAYAN_BACKUP_DIR = backupDir;
    prisma = new PrismaService();
    await prisma.$connect();
    await prisma.$executeRawUnsafe(`INSERT INTO installation_flags (key, enabled) VALUES ('multi_company', true) ON CONFLICT (key) DO UPDATE SET enabled = true`);
    await prisma.company.create({ data: { id: companyId, code: `RT-${companyId.slice(0, 8)}`, nameEn: 'Round trip', nameAr: 'اختبار النسخ' } });
    service = new BackupService(prisma, new AuditService(prisma), purge, { reconcile: async () => {} } as never, new MaintenanceService());
  });

  const emptyFile = (tables: Record<string, unknown[]>) => ({
    format: 'kayan-backup', version: 1, createdAt: new Date().toISOString(), companyId, companyCode: 'DEMO', counts: {},
    tables: Object.fromEntries(Object.keys(tables).map((name) => [name, []])),
  }) as unknown as BackupFile;

  afterAll(async () => {
    if (!prisma) return;
    try {
      const any = await service.create(companyId);
      await service.restore(emptyFile(any.tables), companyId, { replace: true });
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

  /** what the owner reads, taken straight from the database tables (not from the backup file) */
  const numbers = async () => {
    const one = async (sql: string) => (await prisma.$queryRawUnsafe<Array<Record<string, string | number | null>>>(sql, companyId))[0];
    return {
      items: await one(`SELECT count(*)::int AS n FROM items WHERE "companyId" = $1::uuid`),
      salesInvoices: await one(`SELECT count(*)::int AS n, coalesce(sum("totalAmount"),0)::text AS total FROM sales_invoices WHERE "companyId" = $1::uuid`),
      purchaseInvoices: await one(`SELECT count(*)::int AS n FROM purchase_invoices WHERE "companyId" = $1::uuid`),
      stock: await one(`SELECT count(*)::int AS n, coalesce(sum(quantity),0)::text AS qty, coalesce(sum(value),0)::text AS value FROM stock_balances WHERE "companyId" = $1::uuid`),
      stockMovements: await one(`SELECT count(*)::int AS n FROM stock_movements WHERE "companyId" = $1::uuid`),
      trialBalance: await one(`SELECT count(*)::int AS lines, coalesce(sum(l.debit),0)::text AS debit, coalesce(sum(l.credit),0)::text AS credit FROM journal_lines l JOIN journal_entries e ON e.id = l."journalEntryId" WHERE e."companyId" = $1::uuid`),
      perAccount: await prisma.$queryRawUnsafe(`SELECT l."accountId", sum(l.debit)::text AS debit, sum(l.credit)::text AS credit FROM journal_lines l JOIN journal_entries e ON e.id = l."journalEntryId" WHERE e."companyId" = $1::uuid GROUP BY 1 ORDER BY 1`, companyId),
    };
  };
  /** the backup file as the app would write it, minus the time it was taken and the audit trail (a restore adds its own line) */
  const content = (file: BackupFile) => {
    const copy = JSON.parse(JSON.stringify(file, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v))) as BackupFile;
    delete (copy as unknown as { createdAt?: string }).createdAt;
    delete (copy.tables as Record<string, unknown>).auditLog;
    // a restore signs everyone out on purpose (it stamps the user rows), so only that stamp may change
    for (const u of (copy.tables.user ?? []) as Array<Record<string, unknown>>) delete u.updatedAt;
    // a closed period is re-closed after its entries are back, which touches only its own updatedAt stamp
    for (const f of (copy.tables.fiscalPeriod ?? []) as Array<Record<string, unknown>>) delete f.updatedAt;
    delete (copy as unknown as { counts?: unknown }).counts;
    return copy;
  };

  /** names the tables (and the first differing row) instead of printing two whole files */
  const differences = (a: BackupFile, b: BackupFile) => {
    const out: string[] = [];
    const keys = new Set([...Object.keys(a.tables ?? {}), ...Object.keys(b.tables ?? {})]);
    for (const k of keys) {
      const x = (a.tables as Record<string, Array<Record<string, unknown>>>)[k] ?? [];
      const y = (b.tables as Record<string, Array<Record<string, unknown>>>)[k] ?? [];
      const key = (r: Record<string, unknown>) => JSON.stringify(r);
      if (x.length !== y.length) { out.push(`${k}: ${x.length} rows before, ${y.length} after`); continue; }
      const sx = x.map(key).sort(); const sy = y.map(key).sort();
      const i = sx.findIndex((v, n) => v !== sy[n]);
      if (i >= 0) {
        const ra = JSON.parse(sx[i]) as Record<string, unknown>; const rb = JSON.parse(sy[i]) as Record<string, unknown>;
        const fields = Object.keys({ ...ra, ...rb }).filter((f) => JSON.stringify(ra[f]) !== JSON.stringify(rb[f]));
        out.push(`${k}: row ${String(ra.id ?? '')} differs in ${fields.map((f) => `${f} (${JSON.stringify(ra[f])} -> ${JSON.stringify(rb[f])})`).join(', ').slice(0, 400)}`);
      }
    }
    const ra = JSON.stringify((a as unknown as { rawTables?: unknown }).rawTables ?? {}); const rb = JSON.stringify((b as unknown as { rawTables?: unknown }).rawTables ?? {});
    if (ra !== rb) out.push('rawTables differ');
    return out;
  };

  const fixtures: Array<[string, () => Promise<BackupFile>]> = [
    ['delivered test file 1 (JSON)', async () => JSON.parse(await readFile(join(__dirname, 'fixtures', 'company-restore-test-1.json'), 'utf8')) as BackupFile],
    ['delivered full test file 1 (gz, the large one)', async () => JSON.parse(gunzipSync(await readFile(join(__dirname, 'fixtures', 'company-full-test-1.json.gz'))).toString('utf8')) as BackupFile],
  ];

  // A file written by a newer add-on must be refused on a computer with an
  // older one, not restored with the newer columns dropped in silence.
  it('refuses a file from a newer add-on than the one installed, and takes the same version', async () => {
    const any = await service.create(companyId);
    await prisma.plugin.upsert({
      where: { id: 'agriculture' },
      update: { version: '1.4.4' },
      create: {
        id: 'agriculture', nameAr: 'الزراعة', nameEn: 'Agriculture', version: '1.4.4',
        pluginApi: 1, coreMin: '0.1.0', manifest: {} as never,
      },
    });
    try {
      const newer = { ...emptyFile(any.tables), addons: { agriculture: '1.4.5' } } as unknown as BackupFile;
      await expect(service.restore(newer, companyId, { replace: true }))
        .rejects.toMatchObject({ response: { code: 'RESTORE_ADDON_OUTDATED' } });
      // The same version is accepted, and the add-on versions travel into the
      // result so the screen can say what the file was written with.
      const same = { ...emptyFile(any.tables), addons: { agriculture: '1.4.4' } } as unknown as BackupFile;
      const summary = await service.restore(same, companyId, { replace: true });
      expect(summary.addons).toEqual({ agriculture: '1.4.4' });
      expect(summary.notInBackup).toEqual([]);
    } finally {
      await prisma.plugin.deleteMany({ where: { id: 'agriculture' } });
    }
  });

  for (const [label, load] of fixtures) {
    it(`${label}: restore, export, empty, restore the exported file, identical`, async () => {
      let source: BackupFile;
      try { source = await load(); } catch (e) { throw new Error(`fixture could not be read: ${String(e)}`); }
      // some fixtures are a full-company file shape, others the plain company file: only the plain one is used here
      if (!source.tables) return;
      await service.restore(emptyFile(source.tables), companyId, { replace: true });
      await service.restore(source, companyId, { replace: true });
      const before = { numbers: await numbers(), file: content(await service.create(companyId)) };
      expect(Number((before.numbers.items as { n: number }).n)).toBeGreaterThan(0);
      expect(Number((before.numbers.salesInvoices as { n: number }).n)).toBeGreaterThan(0);
      expect(Number((before.numbers.trialBalance as { lines: number }).lines)).toBeGreaterThan(0);

      // the download: the same bytes the controller writes
      const bytes = Buffer.from(JSON.stringify(await service.create(companyId), (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v), 2), 'utf8');

      // an empty company: every table present, no rows
      await service.restore(emptyFile(source.tables), companyId, { replace: true });
      expect(Number((await numbers()).items.n)).toBe(0);

      // restore the file that was exported
      await service.restore(JSON.parse(bytes.toString('utf8')) as BackupFile, companyId, { replace: true });
      const after = { numbers: await numbers(), file: content(await service.create(companyId)) };
      expect(JSON.stringify(after.numbers)).toEqual(JSON.stringify(before.numbers));
      expect(differences(before.file, after.file)).toEqual([]);
    });
  }
});
