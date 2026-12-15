import { randomUUID } from 'node:crypto';

import { AuditService } from '../../common/audit/audit.service';
import { MaintenanceService } from '../../common/maintenance/maintenance';
import { PrismaService } from '../../common/prisma/prisma.service';

import { AuditPurgeService } from '../../common/audit/audit-purge.service';
import { BackupFile, BackupService } from './backup.service';

/// Restoring one company must leave every other company on the installation
/// exactly as it was.
///
/// The restore is the most destructive action in the program: it empties the
/// company and writes the file back. This suite proves the blast radius is that
/// one company - a second company's rows are counted before and after, id by
/// id, and nothing may move.
const run = process.env.KAYAN_COMPANY_ISOLATION_PG === '1';

(run ? describe : describe.skip)('a company restore leaves the other company untouched', () => {
  jest.setTimeout(120_000);
  let prisma: PrismaService;
  let service: BackupService;
  const a = randomUUID();
  const b = randomUUID();

  const seed = async (companyId: string, tag: string): Promise<void> => {
    await prisma.$executeRawUnsafe(
      `INSERT INTO branches (id, "companyId", code, "nameEn", "nameAr", "isActive", "createdAt", "updatedAt")
       VALUES ($1::uuid, $2::uuid, $3, 'Main', 'الرئيسي', true, now(), now())`,
      randomUUID(), companyId, `MAIN-${tag}`,
    );
    for (const n of [1, 2, 3]) {
      await prisma.$executeRawUnsafe(
        `INSERT INTO items (id, "companyId", code, "nameEn", "nameAr", unit, "salePrice", "purchasePrice", "reorderLevel", "isStockTracked", "isActive", "createdAt", "updatedAt")
         VALUES ($1::uuid, $2::uuid, $3, 'Item', 'صنف', 'piece', 10, 8, 1, true, true, now(), now())`,
        randomUUID(), companyId, `${tag}-IT-${n}`,
      );
      await prisma.$executeRawUnsafe(
        `INSERT INTO customers (id, "companyId", code, "nameEn", "nameAr", "creditLimit", "isActive", "createdAt", "updatedAt")
         VALUES ($1::uuid, $2::uuid, $3, 'Customer', 'عميل', 0, true, now(), now())`,
        randomUUID(), companyId, `${tag}-CU-${n}`,
      );
    }
  };

  const snapshot = async (companyId: string) => ({
    items: Number((await prisma.$queryRawUnsafe<Array<{ n: bigint }>>(
      `SELECT count(*)::bigint AS n FROM items WHERE "companyId" = $1::uuid`, companyId))[0].n),
    customers: Number((await prisma.$queryRawUnsafe<Array<{ n: bigint }>>(
      `SELECT count(*)::bigint AS n FROM customers WHERE "companyId" = $1::uuid`, companyId))[0].n),
    ids: (await prisma.$queryRawUnsafe<Array<{ id: string }>>(
      `SELECT id::text FROM items WHERE "companyId" = $1::uuid ORDER BY id`, companyId)).map((row) => row.id),
  });

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    await prisma.$executeRawUnsafe(
      `INSERT INTO installation_flags (key, enabled) VALUES ('multi_company', true)
       ON CONFLICT (key) DO UPDATE SET enabled = true`,
    );
    await prisma.company.create({ data: { id: a, code: `ISO-A-${a.slice(0, 6)}`, nameEn: 'Isolation A', nameAr: 'عزل أ' } });
    await prisma.company.create({ data: { id: b, code: `ISO-B-${b.slice(0, 6)}`, nameEn: 'Isolation B', nameAr: 'عزل ب' } });
    await seed(a, 'A');
    await seed(b, 'B');
    service = new BackupService(
      prisma,
      new AuditService(prisma),
      new AuditPurgeService(),
      { reconcile: async () => {} } as never,
      new MaintenanceService(),
    );
  });

  afterAll(async () => {
    for (const id of [a, b]) {
      await prisma.$executeRawUnsafe(`DELETE FROM items WHERE "companyId" = $1::uuid`, id);
      await prisma.$executeRawUnsafe(`DELETE FROM customers WHERE "companyId" = $1::uuid`, id);
      await prisma.$executeRawUnsafe(`DELETE FROM branches WHERE "companyId" = $1::uuid`, id);
      await prisma.company.delete({ where: { id } }).catch(() => undefined);
    }
    await prisma.$disconnect();
  });

  it('restores A and leaves B exactly as it was', async () => {
    const before = await snapshot(a);
    const otherBefore = await snapshot(b);
    const file = (await service.create(a)) as unknown as BackupFile;

    // Damage A the way a bad day would: half its items are gone.
    await prisma.$executeRawUnsafe(
      `DELETE FROM items WHERE "companyId" = $1::uuid AND code LIKE 'A-IT-2%'`, a,
    );
    const damaged = await snapshot(a);
    expect(damaged.items).toBeLessThan(before.items);

    await service.restore(file, a, { replace: true });

    const after = await snapshot(a);
    expect(after.items).toBe(before.items);
    expect(after.customers).toBe(before.customers);
    expect(after.ids).toEqual(before.ids);

    const otherAfter = await snapshot(b);
    expect(otherAfter).toEqual(otherBefore);
  });
});
