import { randomUUID } from 'node:crypto';
import * as argon2 from 'argon2';

import { AuditService } from '../../common/audit/audit.service';
import { AuditPurgeService } from '../../common/audit/audit-purge.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { MaintenanceService } from '../../common/maintenance/maintenance';
import { BackupFile, BackupService } from './backup.service';

/**
 * A company restore must never cost the person their own installation.
 *
 * The file's user rows replace the company's, and a file can never carry
 * installation-wide super-admin powers - so before this the account that ran
 * the restore was deleted by its own restore and could not sign in again. The
 * first install then had to be removed and rebuilt.
 */
// Its own gate: this suite builds its own company and its own file, and needs
// nothing from the customer's 18 MB farm file that KAYAN_FARM_FILE_PG is for.
const run = process.env.KAYAN_RESTORE_ACTOR_PG === '1';
(run ? describe : describe.skip)('a company restore keeps the account that ran it', () => {
  jest.setTimeout(180_000);
  let prisma: PrismaService;
  let service: BackupService;
  let companyId: string;
  let adminId: string;
  const adminPassword = 'Restore@2026';

  beforeAll(async () => {
    // The same guard the other restore suites use: a throwaway database and a
    // test run, whichever name the job gave it.
    const database = new URL(process.env.DATABASE_URL ?? '').pathname.slice(1);
    if (!['kayan_restore', 'erp_kayan_acceptance', 'erp_kayan'].includes(database) || process.env.NODE_ENV !== 'test') {
      throw new Error(`refusing to restore into "${database}": this suite needs a throwaway test database`);
    }
    prisma = new PrismaService();
    await prisma.$connect();
    const existing = await prisma.company.findFirst({ where: { deletedAt: null } });
    companyId = existing?.id ?? randomUUID();
    if (!existing) {
      await prisma.company.create({
        data: { id: companyId, code: '111', nameEn: 'Abo Kamel', nameAr: 'الحاج أبو كامل' },
      });
    }
    service = new BackupService(
      prisma,
      new AuditService(prisma),
      new AuditPurgeService(),
      { reconcile: async () => {} } as never,
      new MaintenanceService(),
    );
    const role = await prisma.role.findFirst({ where: { companyId, code: 'ADMIN' } });
    if (!role) {
      await prisma.role.create({
        data: { companyId, code: 'ADMIN', nameEn: 'Administrator', nameAr: 'مدير' },
      });
    }
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  async function makeAdmin(username: string) {
    const hash = await argon2.hash(adminPassword);
    const admin = await prisma.user.create({
      data: {
        id: randomUUID(), companyId, username, email: `${username}@farm.test`,
        fullNameEn: 'Installation admin', fullNameAr: 'مدير الجهاز',
        passwordHash: hash, isActive: true, isSuperAdmin: true,
      },
    });
    const role = await prisma.role.findFirstOrThrow({ where: { companyId, code: 'ADMIN' } });
    await prisma.userRole.create({ data: { companyId, userId: admin.id, roleId: role.id } });
    return admin;
  }

  it('keeps the super administrator when the file does not carry them at all', async () => {
    const admin = await makeAdmin(`owner-${randomUUID().slice(0, 8)}`);
    adminId = admin.id;
    const file = JSON.parse(JSON.stringify(await service.create(companyId))) as BackupFile;
    // the file now belongs to a company whose users are somebody else's
    file.tables.user = file.tables.user.filter((row) => row.id !== admin.id);
    file.tables.userRole = (file.tables.userRole ?? []).filter((row) => row.userId !== admin.id);
    file.tables.userBranch = (file.tables.userBranch ?? []).filter((row) => row.userId !== admin.id);
    file.counts = {
      ...(file.counts ?? {}),
      user: file.tables.user.length,
      userRole: (file.tables.userRole ?? []).length,
      userBranch: (file.tables.userBranch ?? []).length,
    };

    const result = await service.restore(file, companyId, { replace: true, actorUserId: admin.id });

    const kept = await prisma.user.findFirst({ where: { companyId, username: admin.username } });
    expect(kept).not.toBeNull();
    expect(kept?.isSuperAdmin).toBe(true);
    expect(await argon2.verify(String(kept?.passwordHash), adminPassword)).toBe(true);
    expect(result.warnings.join(' ')).toContain(admin.username);
    const again = await prisma.user.count({
      where: { companyId, isSuperAdmin: true, isActive: true, deletedAt: null },
    });
    expect(again).toBeGreaterThanOrEqual(1);
  });

  it('keeps the super administrator when the file reuses their username with another password', async () => {
    const username = `owner-${randomUUID().slice(0, 8)}`;
    const admin = await makeAdmin(username);
    const file = JSON.parse(JSON.stringify(await service.create(companyId))) as BackupFile;
    // the file brings a row with the same username, a different id and a
    // password nobody on this machine knows; the actor's own row is not in it
    const own = file.tables.user.find((row) => row.id === admin.id)!;
    const impostor = {
      ...own,
      id: randomUUID(),
      passwordHash: await argon2.hash('SomebodyElsesPassword1'),
      isSuperAdmin: false,
    };
    file.tables.user = file.tables.user.filter((row) => row.id !== admin.id).concat([impostor]);
    file.tables.userRole = (file.tables.userRole ?? []).filter((row) => row.userId !== admin.id);
    file.tables.userBranch = (file.tables.userBranch ?? []).filter((row) => row.userId !== admin.id);
    file.counts = {
      ...(file.counts ?? {}),
      user: file.tables.user.length,
      userRole: (file.tables.userRole ?? []).length,
      userBranch: (file.tables.userBranch ?? []).length,
    };

    const result = await service.restore(file, companyId, { replace: true, actorUserId: admin.id });

    const kept = await prisma.user.findFirst({ where: { companyId, username } });
    expect(kept?.isSuperAdmin).toBe(true);
    expect(await argon2.verify(String(kept?.passwordHash), adminPassword)).toBe(true);
    expect(result.warnings.join(' ')).toContain(username);
  });
});
