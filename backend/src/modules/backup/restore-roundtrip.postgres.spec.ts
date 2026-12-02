import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { AuditService } from '../../common/audit/audit.service';
import { AuditPurgeService } from '../../common/audit/audit-purge.service';
import { MaintenanceService } from '../../common/maintenance/maintenance';
import { PrismaService } from '../../common/prisma/prisma.service';
import { BackupFile, BackupService, TABLES } from './backup.service';

const run = process.env.KAYAN_COMPANY_BACKUP_PG === '1';
(run ? describe : describe.skip)('restore round trip: every list the file holds is there afterwards', () => {
  jest.setTimeout(300_000);
  let prisma: PrismaService;
  let service: BackupService;
  const purge = new AuditPurgeService();

  beforeAll(async () => {
    const database = new URL(process.env.DATABASE_URL ?? '').pathname.slice(1);
    if (database !== 'erp_kayan_acceptance' || process.env.NODE_ENV !== 'test') {
      throw new Error('requires the isolated CI acceptance database');
    }
    prisma = new PrismaService();
    await prisma.$connect();
    service = new BackupService(prisma, new AuditService(prisma), purge, { reconcile: async () => {} } as never, new MaintenanceService());
  });
  const created: string[] = [];
  const newCompany = async (label: string) => {
    const id = randomUUID();
    await prisma.company.create({ data: { id, code: `${label}-${id.slice(0, 8)}`, nameEn: label, nameAr: label } });
    created.push(id);
    return id;
  };
  afterEach(async () => {
    const ids = created.splice(0);
    for (const id of ids) {
      await prisma.$executeRawUnsafe(`UPDATE companies SET "accountCodeScheme" = 'LEGACY' WHERE id = '${id}'::uuid`).catch(() => undefined);
      const emptyTables = Object.fromEntries(TABLES.map((spec) => [spec.model, []]));
      const emptyFile = { format: 'kayan-backup', version: 1, createdAt: new Date().toISOString(), companyId: id, companyCode: 'X', counts: {}, tables: emptyTables } as unknown as BackupFile;
      await service.restore(emptyFile, id, { replace: true }).catch(() => undefined);
    }
    if (ids.length > 0) {
      await prisma.$transaction(async (tx) => {
        await purge.openGuard(tx);
        try {
          await tx.auditLog.deleteMany({ where: { companyId: { in: ids } } });
        } finally {
          await purge.closeGuard(tx);
        }
        await tx.company.deleteMany({ where: { id: { in: ids } } });
      });
    }
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('a full company file restored into a company brings back every table it holds', async () => {
    const file = JSON.parse(gunzipSync(readFileSync(join(__dirname, 'fixtures', 'company-full-test-1.json.gz'))).toString('utf8')) as BackupFile;
    const id = await newCompany('RT');
    await service.restore(file, id, { replace: true });
    const after = (await service.summary(id)) as unknown as { counts?: Record<string, number>; tables?: Record<string, number> };
    const got = after.counts ?? after.tables ?? (after as unknown as Record<string, number>);
    const missing: string[] = [];
    // A restore adds the program's own starter roles and their grants, and writes its own audit rows.
    const added = new Set(['role', 'rolePermission', 'auditLog']);
    for (const [name, n] of Object.entries(file.counts)) {
      if (added.has(name)) continue;
      if ((got[name] ?? 0) !== n) missing.push(`${name}: file ${n}, company ${got[name] ?? 0}`);
    }
    console.log('TABLES in file:', Object.keys(file.tables).length, 'raw:', Object.keys(file.rawTables ?? {}).length);
    console.log('MISMATCH', JSON.stringify(missing));
    expect(missing).toEqual([]);
    void TABLES;
  });

  it("a company's own backup brings back every list it had, including ones a demo file does not carry", async () => {
    const demo = JSON.parse(gunzipSync(readFileSync(join(__dirname, 'fixtures', 'company-full-test-1.json.gz'))).toString('utf8')) as BackupFile;
    const id = await newCompany('OWN');
    await service.restore(demo, id, { replace: true });
    // Lists the demo file does not carry, entered by the company itself.
    await prisma.quotationTermTemplate.createMany({ data: [
      { companyId: id, title: 'شروط الدفع', body: 'خلال 30 يوم' },
      { companyId: id, title: 'شروط التسليم', body: 'خلال أسبوع' },
    ] });
    await prisma.costCenter.create({ data: { companyId: id, code: 'CC1', nameEn: 'Sales', nameAr: 'المبيعات' } });
    await prisma.companySetting.upsert({ where: { companyId: id }, update: { managerName: 'المدير' }, create: { companyId: id, managerName: 'المدير' } });
    const before = (await service.summary(id)).counts;
    const own = await service.create(id);

    // Someone empties the lists, then the company's own backup is restored.
    await prisma.quotationTermTemplate.deleteMany({ where: { companyId: id } });
    await service.restore(own, id, { replace: true });
    const after = (await service.summary(id)).counts;
    for (const name of ['quotationTermTemplate', 'costCenter', 'companySetting', 'customer', 'supplier', 'item', 'itemCategory', 'priceList', 'warehouse']) {
      expect({ [name]: after[name] ?? 0 }).toEqual({ [name]: before[name] ?? 0 });
    }
    expect(after.quotationTermTemplate).toBe(2);

    // A demo file over a company that holds its own lists is refused and changes nothing.
    await expect(service.restore(demo, id, { replace: true })).rejects.toBeDefined();
    expect((await service.summary(id)).counts.quotationTermTemplate).toBe(2);
  });
});
