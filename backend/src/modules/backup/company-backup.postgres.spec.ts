import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import { Client } from 'pg';
import { cleanDatabaseUrl } from './system/pg-support';
import { RESTORE_LOCK_KEY } from './system/restore-lock';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { AuthService } from '../auth/auth.service';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MaintenanceService } from '../../common/maintenance/maintenance';
import { AuditService } from '../../common/audit/audit.service';
import { AuditPurgeService } from '../../common/audit/audit-purge.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { BackupFile, BackupService } from './backup.service';
import { discoverRawPlan } from './backup-raw-tables';

const run = process.env.KAYAN_COMPANY_BACKUP_PG === '1';
(run ? describe : describe.skip)('company JSON backup on isolated PostgreSQL', () => {
  jest.setTimeout(120_000);
  const companyId = randomUUID();
  const otherCompanyId = randomUUID();
  const customerId = randomUUID();
  const otherCustomerId = randomUUID();
  let prisma: PrismaService;
  let service: BackupService;
  const maintenance = new MaintenanceService();
  let backupDir: string;
  const originalBackupDir = process.env.KAYAN_BACKUP_DIR;
  const purge = new AuditPurgeService();

  beforeAll(async () => {
    // This test deletes/replaces only generated fixture rows, but must never
    // run against an installed customer database even if the flag is set.
    const database = new URL(process.env.DATABASE_URL ?? '').pathname.slice(1);
    if (database !== 'erp_kayan_acceptance' || process.env.NODE_ENV !== 'test') {
      throw new Error('Company backup test requires the isolated CI acceptance database');
    }
    backupDir = await mkdtemp(join(tmpdir(), 'kayan-company-pg-'));
    process.env.KAYAN_BACKUP_DIR = backupDir;
    prisma = new PrismaService();
    await prisma.$connect();
    await prisma.company.createMany({ data: [
      { id: companyId, code: `JSON-${companyId.slice(0, 8)}`, nameEn: 'Original company', nameAr: 'الشركة الأصلية' },
      // The installation permits only one non-deleted company. A historical
      // soft-deleted company still exercises isolation of its existing rows.
      { id: otherCompanyId, code: `JSON-${otherCompanyId.slice(0, 8)}`, nameEn: 'Other company', nameAr: 'الشركة الأخرى', isActive: false, deletedAt: new Date() },
    ] });
    await prisma.customer.createMany({ data: [
      { id: customerId, companyId, code: 'C-1', nameEn: 'Original customer', nameAr: 'العميل الأصلي' },
      { id: otherCustomerId, companyId: otherCompanyId, code: 'C-2', nameEn: 'Other customer', nameAr: 'عميل آخر' },
    ] });
    service = new BackupService(prisma, new AuditService(prisma), purge, { reconcile: async () => {} } as never, maintenance);
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.$executeRawUnsafe(`DELETE FROM sales_reps WHERE "companyId" IN ('${companyId}'::uuid, '${otherCompanyId}'::uuid)`);
    await prisma.$transaction(async (tx) => {
      await purge.openGuard(tx);
      try {
        await tx.auditLog.deleteMany({ where: { companyId: { in: [companyId, otherCompanyId] } } });
      } finally {
        await purge.closeGuard(tx);
      }
      await tx.customer.deleteMany({ where: { companyId: { in: [companyId, otherCompanyId] } } });
      await tx.supplier.deleteMany({ where: { companyId: { in: [companyId, otherCompanyId] } } });
      await tx.user.deleteMany({ where: { companyId: { in: [companyId, otherCompanyId] } } });
      await tx.company.deleteMany({ where: { id: { in: [companyId, otherCompanyId] } } });
    });
    await prisma.$disconnect();
    if (originalBackupDir === undefined) delete process.env.KAYAN_BACKUP_DIR;
    else process.env.KAYAN_BACKUP_DIR = originalBackupDir;
    if (backupDir) await rm(backupDir, { recursive: true, force: true });
  });

  it('knows every hand-made table: none is left out unless it is installation level', async () => {
    const { plan, skipped } = await discoverRawPlan(prisma as never);
    const names = plan.map((entry) => entry.table);
    for (const table of ['serial_units', 'serial_events', 'cheques', 'installments', 'hr_employees', 'sales_reps', 'currencies']) {
      expect(names).toContain(table);
    }
    expect(skipped).toEqual([]);
  });

  it('backs up and restores a hand-made table, with its numbers intact', async () => {
    const repId = randomUUID();
    await prisma.$executeRawUnsafe(
      `INSERT INTO sales_reps (id, "companyId", "nameEn", "nameAr", "ratePercent") VALUES ($1::uuid, $2::uuid, 'Rep backup test', 'مندوب', 12.5)`,
      repId, companyId,
    );
    const snapshot = JSON.parse(JSON.stringify(await service.create(companyId))) as BackupFile;
    expect(snapshot.rawTables?.sales_reps?.map((row) => row.id)).toContain(repId);
    await prisma.$executeRawUnsafe(`UPDATE sales_reps SET "ratePercent" = 1 WHERE id = $1::uuid`, repId);
    await service.restore(snapshot, companyId, { replace: true });
    const rows = await prisma.$queryRawUnsafe<Array<{ ratePercent: string }>>(`SELECT "ratePercent"::text AS "ratePercent" FROM sales_reps WHERE id = $1::uuid`, repId);
    expect(rows).toHaveLength(1);
    expect(rows[0].ratePercent).toBe('12.5000');
  });

  it('restores a legacy file that repeats a unique key, keeping one row and reporting the other', async () => {
    const duplicateId = randomUUID();
    await prisma.customer.create({
      data: { id: duplicateId, companyId, code: 'C-DUP', nameEn: 'Legacy twin', nameAr: 'نسخة' },
    });
    const snapshot = JSON.parse(JSON.stringify(await service.create(companyId))) as BackupFile;
    // A file written before customers were unique by code can carry one code
    // twice. Refusing the whole company over it would leave the person with
    // nothing; the restore keeps the first row and names the one it left out.
    const row = snapshot.tables.customer.find((entry) => entry.code === 'C-DUP');
    expect(row).toBeDefined();
    snapshot.tables.customer.push({ ...row, id: randomUUID(), nameEn: 'Legacy twin 2' });
    snapshot.counts = { ...(snapshot.counts ?? {}), customer: snapshot.tables.customer.length };

    try {
      const result = await service.restore(snapshot, companyId, { replace: true });

      expect(result.written.customer).toBe(snapshot.tables.customer.length - 1);
      expect(result.skipped).toEqual([
        expect.objectContaining({ table: 'customer', kind: 'DUPLICATE_KEY', count: 1 }),
      ]);
      expect(result.skipped[0].keys[0]).toContain('C-DUP');
      expect(result.warnings.join(' ')).toContain('C-DUP');
      expect(await prisma.customer.findMany({ where: { companyId, code: 'C-DUP' } })).toHaveLength(1);
    } finally {
      // Leave the company as the rest of this file expects to find it.
      await prisma.customer.deleteMany({ where: { companyId, code: 'C-DUP' } });
    }
  });

  it('restores a file whose barcode appears on two items, and reports the duplicate instead of refusing it', async () => {
    const first = randomUUID();
    const second = randomUUID();
    try {
      await prisma.item.createMany({
        data: [
          { id: first, companyId, code: 'BR-1', nameEn: 'First', nameAr: 'أول', barcode: '62000100000' },
          { id: second, companyId, code: 'BR-2', nameEn: 'Second', nameAr: 'ثاني' },
        ],
      });
      const snapshot = JSON.parse(JSON.stringify(await service.create(companyId))) as BackupFile;
      // The second item carried the same code in the database this file came
      // from. The trigger that refuses a repeated barcode today is switched off
      // for the restore, and the duplicate is reported afterwards.
      const row = snapshot.tables.item.find((entry) => entry.id === second);
      expect(row).toBeDefined();
      row!.barcode = '62000100000';

      const result = await service.restore(snapshot, companyId, { replace: true });

      expect(result.warnings.join(' ')).toContain('62000100000');
      expect(await prisma.item.findMany({ where: { companyId, barcode: '62000100000' } })).toHaveLength(2);
      // The trigger is back on: a new item cannot take the same code again.
      await expect(
        prisma.item.create({
          data: { companyId, code: 'BR-3', nameEn: 'Third', nameAr: 'ثالث', barcode: '62000100000' },
        }),
      ).rejects.toBeDefined();
    } finally {
      await prisma.itemUnit.deleteMany({ where: { item: { companyId } } }).catch(() => {});
      await prisma.item.deleteMany({ where: { companyId } });
    }
  });

  it('refuses a company restore when a previous system restore needs recovery', async () => {
    const snapshot = JSON.parse(JSON.stringify(await service.create(companyId))) as BackupFile;
    const path = join(backupDir, 'restore-journal.json');
    await writeFile(path, JSON.stringify({ id: 'interrupted', phase: 'db-replacing', safetyBackup: 'safe.kayanbackup', checks: [] }));
    try {
      await expect(service.restore(snapshot, companyId, { replace: true })).rejects.toThrow(/interrupted system restore/i);
      expect(maintenance.isActive).toBe(true);
      expect((await prisma.customer.findUniqueOrThrow({ where: { id: customerId } })).nameEn).toBe('Original customer');
      expect(await readFile(path, 'utf8')).toContain('interrupted');
    } finally {
      await rm(path, { force: true });
      maintenance.end();
    }
  });

  it('refuses JSON restore while another process holds the common restore lock', async () => {
    const snapshot = JSON.parse(JSON.stringify(await service.create(companyId))) as BackupFile;
    const holder = new Client({ connectionString: cleanDatabaseUrl(process.env.DATABASE_URL ?? '') });
    await holder.connect();
    try {
      await holder.query('SELECT pg_advisory_lock($1)', [RESTORE_LOCK_KEY]);
      await expect(service.restore(snapshot, companyId, { replace: true })).rejects.toThrow(/another process/i);
      expect((await prisma.customer.findUniqueOrThrow({ where: { id: customerId } })).nameEn).toBe('Original customer');
    } finally {
      await holder.end();
    }
    // Refusal must release the local maintenance claim too.
    await expect(service.restore(snapshot, companyId, { replace: true })).resolves.toMatchObject({ companyId });
  });

  it('invalidates all restored company sessions without changing the other company', async () => {
    const originalSecret = process.env.JWT_ACCESS_SECRET;
    process.env.JWT_ACCESS_SECRET = 'isolated-company-backup-test-secret';
    const userId = randomUUID();
    const otherUserId = randomUUID();
    const password = 'Synthetic password 123!';
    const passwordHash = await argon2.hash(password);
    const username = `backup-${userId}`;
    const otherUsername = `backup-${otherUserId}`;
    await prisma.user.createMany({ data: [
      { id: userId, companyId, username, fullNameEn: 'Restore user', fullNameAr: 'مستخدم', passwordHash },
      { id: otherUserId, companyId: otherCompanyId, username: otherUsername, fullNameEn: 'Other user', fullNameAr: 'آخر', passwordHash },
    ] });
    // More than one live company needs the installation's multi-company switch.
    await prisma.$executeRawUnsafe(`INSERT INTO installation_flags (key, enabled) VALUES ('multi_company', true) ON CONFLICT (key) DO UPDATE SET enabled = true`);
    // Signing in to the other company needs it live, and with two live companies the sign-in
    // names its company by code. It is put back as it was in the finally block.
    await prisma.company.update({ where: { id: otherCompanyId }, data: { isActive: true, deletedAt: null } });
    const companyCode = (await prisma.company.findUniqueOrThrow({ where: { id: companyId } })).code;
    const otherCompanyCode = (await prisma.company.findUniqueOrThrow({ where: { id: otherCompanyId } })).code;
    const jwt = new JwtService();
    const auth = new AuthService(prisma, jwt, { record: async () => {} } as never);
    const guard = new JwtAuthGuard({ getAllAndOverride: () => false } as unknown as Reflector, jwt, prisma);
    const check = (token: string) => guard.canActivate({
      getHandler: () => () => {},
      getClass: () => class {},
      switchToHttp: () => ({ getRequest: () => ({ headers: { authorization: `Bearer ${token}` }, query: {} }) }),
    } as unknown as ExecutionContext);
    try {
      const first = await auth.login(username, password, companyCode);
      const second = await auth.login(username, password, companyCode);
      const other = await auth.login(otherUsername, password, otherCompanyCode);
      const snapshot = JSON.parse(JSON.stringify(await service.create(companyId))) as BackupFile;
      await expect(check(first.accessToken)).resolves.toBe(true);
      await expect(check(second.accessToken)).resolves.toBe(true);
      await expect(check(other.accessToken)).resolves.toBe(true);
      await service.restore(snapshot, companyId, { replace: true });
      await expect(check(first.accessToken)).rejects.toBeInstanceOf(UnauthorizedException);
      await expect(check(second.accessToken)).rejects.toBeInstanceOf(UnauthorizedException);
      await expect(auth.refresh(first.refreshToken)).rejects.toBeInstanceOf(UnauthorizedException);
      await expect(auth.refresh(second.refreshToken)).rejects.toBeInstanceOf(UnauthorizedException);
      await expect(check(other.accessToken)).resolves.toBe(true);
      await expect(auth.refresh(other.refreshToken)).resolves.toHaveProperty('accessToken');
    } finally {
      await prisma.company.update({ where: { id: otherCompanyId }, data: { isActive: false, deletedAt: new Date() } });
      await prisma.$executeRawUnsafe(`DELETE FROM installation_flags WHERE key = 'multi_company'`);
      if (originalSecret === undefined) delete process.env.JWT_ACCESS_SECRET;
      else process.env.JWT_ACCESS_SECRET = originalSecret;
    }
  });

  it('waits for an existing PostgreSQL writer and blocks a new writer through the JSON safety snapshot and transaction', async () => {
    const snapshot = JSON.parse(JSON.stringify(await service.create(companyId))) as BackupFile;
    const writer = new Client({ connectionString: cleanDatabaseUrl(process.env.DATABASE_URL ?? '') });
    await writer.connect();
    let releaseSafety!: () => void;
    let safetyReady!: () => void;
    const continueRestore = new Promise<void>((resolve) => { releaseSafety = resolve; });
    const safetyReached = new Promise<void>((resolve) => { safetyReady = resolve; });
    const internal = service as unknown as {
      writeSafetyBackup(company: string, client: unknown): Promise<string>;
    };
    const original = internal.writeSafetyBackup.bind(service);
    const spy = jest.spyOn(internal, 'writeSafetyBackup').mockImplementation(async (company, client) => {
      const name = await original(company, client);
      safetyReady();
      await continueRestore;
      return name;
    });
    let pending: Promise<unknown> | undefined;
    try {
      await writer.query('BEGIN');
      await writer.query('UPDATE customers SET "nameEn" = $1 WHERE id = $2', ['Before safety', customerId]);
      const restoring = service.restore(snapshot, companyId, { replace: true });
      // The existing transaction holds a conflicting table lock. A snapshot
      // must not be taken until that transaction has committed.
      const failedRestore = restoring.then(() => { throw new Error('Restore finished before the safety checkpoint'); });
      const earlySafety = await Promise.race([safetyReached.then(() => true), failedRestore, new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 250))]);
      expect(earlySafety).toBe(false);
      await writer.query('COMMIT');
      await Promise.race([safetyReached, failedRestore]);
      let secondCompleted = false;
      pending = prisma.customer.update({ where: { id: customerId }, data: { nameEn: 'After restore' } })
        .then(() => { secondCompleted = true; });
      await new Promise((resolve) => setTimeout(resolve, 250));
      expect(secondCompleted).toBe(false);
      releaseSafety();
      const result = await restoring;
      await pending;
      const safety = JSON.parse(await readFile(join(backupDir, result.safetyBackup), 'utf8')) as BackupFile;
      expect(safety.tables.customer.find((row) => row.id === customerId)?.nameEn).toBe('Before safety');
      expect((await prisma.customer.findUniqueOrThrow({ where: { id: customerId } })).nameEn).toBe('After restore');
    } finally {
      releaseSafety();
      await writer.query('ROLLBACK').catch(() => {});
      await writer.end();
      await pending?.catch(() => {});
      spy.mockRestore();
      await prisma.customer.update({ where: { id: customerId }, data: { nameEn: 'Original customer' } });
    }
  });

  it('reads all tables from one snapshot while another transaction commits changes', async () => {
    let signalRead!: () => void;
    let resume!: () => void;
    const customerRead = new Promise<void>((resolve) => { signalRead = resolve; });
    const continueRead = new Promise<void>((resolve) => { resume = resolve; });
    type ReadTable = (client: unknown, spec: { model: string }, company: string) => Promise<Array<Record<string, unknown>>>;
    const internal = service as unknown as { readTable: ReadTable };
    const original = internal.readTable.bind(service);
    const spy = jest.spyOn(internal, 'readTable').mockImplementation(async (client, spec, company) => {
      const rows = await original(client, spec, company);
      if (spec.model === 'customer') {
        signalRead();
        await continueRead;
      }
      return rows;
    });
    const customer = randomUUID();
    const supplier = randomUUID();
    const pending = service.create(companyId);
    try {
      await customerRead;
      await prisma.$transaction(async (tx) => {
        await tx.customer.create({ data: { id: customer, companyId, code: 'CONCURRENT', nameEn: 'Concurrent', nameAr: 'متزامن' } });
        await tx.supplier.create({ data: { id: supplier, companyId, code: 'CONCURRENT', nameEn: 'Concurrent', nameAr: 'متزامن' } });
      });
    } finally {
      resume();
    }
    try {
      const archive = await pending;
      expect(archive.tables.customer.some((row) => row.id === customer)).toBe(false);
      expect(archive.tables.supplier.some((row) => row.id === supplier)).toBe(false);
      expect(await prisma.customer.findUnique({ where: { id: customer } })).not.toBeNull();
      expect(await prisma.supplier.findUnique({ where: { id: supplier } })).not.toBeNull();
    } finally {
      spy.mockRestore();
      await prisma.customer.deleteMany({ where: { id: customer } });
      await prisma.supplier.deleteMany({ where: { id: supplier } });
    }
  });

  it('restores a company file into its own company while others exist, and refuses a demo file whose ids another company holds, readably and before changing anything', async () => {
    // (1) A real backup of this company goes back into this company although another company exists.
    const own = JSON.parse(JSON.stringify(await service.create(companyId))) as BackupFile;
    const result = await service.restore(own, companyId, { replace: true });
    expect(result.replaced).toBe(true);
    expect((await prisma.customer.findUniqueOrThrow({ where: { id: otherCustomerId } })).nameEn).toBe('Other customer');

    // (2) A demo-style file whose ids another company holds is refused readably, before anything is deleted.
    const demo = JSON.parse(JSON.stringify(own)) as BackupFile;
    demo.companyCode = 'DEMO';
    await expect(service.restore(demo, otherCompanyId, { replace: true })).rejects.toMatchObject({
      response: { code: 'BACKUP_RESTORE_DATA_CONFLICT' },
    });
    expect((await prisma.customer.findUniqueOrThrow({ where: { id: otherCustomerId } })).nameEn).toBe('Other customer');
    expect(await prisma.customer.findUnique({ where: { id: customerId } })).not.toBeNull();
  });

  it('refuses a demo file on a company that already holds books, whatever the caller confirms, and leaves it untouched', async () => {
    // The demo file is the one Ahmed is given to try a restore with. Its code is
    // DEMO, so it belongs to no company and the restore lets it into an empty
    // one. On a company that already holds books it must stop, not ask twice.
    const demoFile = JSON.parse(
      await readFile(join(__dirname, 'fixtures', 'company-restore-test-1.json'), 'utf8'),
    ) as BackupFile;
    expect(demoFile.companyCode).toBe('DEMO');
    const before = await prisma.customer.findMany({
      where: { companyId },
      select: { id: true, nameEn: true },
      orderBy: { id: 'asc' },
    });
    expect(before.length).toBeGreaterThan(0);

    await expect(service.restore(demoFile, companyId, { replace: true })).rejects.toMatchObject({
      response: { code: 'BACKUP_DEMO_OVER_REAL_DATA' },
    });

    // Nothing was touched: the same rows are still there after the refusal.
    expect(
      await prisma.customer.findMany({ where: { companyId }, select: { id: true, nameEn: true }, orderBy: { id: 'asc' } }),
    ).toEqual(before);

    // The company's own backup is still allowed over it: that is the case the
    // confirm-and-continue path exists for.
    const own = JSON.parse(JSON.stringify(await service.create(companyId))) as BackupFile;
    await expect(service.restore(own, companyId, { replace: true })).resolves.toMatchObject({ replaced: true });
  });

  it('restores the two delivered multi-company test files into two active companies in sequence', async () => {
    // The exact fixtures Ahmed receives: two disposable DEMO files whose ids
    // share nothing. Restoring file 1 into one active company and then file 2
    // into a second active company in the same database must succeed; file 1
    // into the second company afterwards must be refused readably.
    const firstId = randomUUID();
    const secondId = randomUUID();
    await prisma.$executeRawUnsafe(`INSERT INTO installation_flags (key, enabled) VALUES ('multi_company', true) ON CONFLICT (key) DO UPDATE SET enabled = true`);
    await prisma.company.createMany({ data: [
      { id: firstId, code: `TSTA-${firstId.slice(0, 8)}`, nameEn: 'Restore test first', nameAr: 'شركة اختبار الاستعادة الأولى' },
      { id: secondId, code: `TSTB-${secondId.slice(0, 8)}`, nameEn: 'Restore test second', nameAr: 'شركة اختبار الاستعادة الثانية' },
    ] });
    const fileA = JSON.parse(await readFile(join(__dirname, 'fixtures', 'company-restore-test-1.json'), 'utf8')) as BackupFile;
    const fileB = JSON.parse(await readFile(join(__dirname, 'fixtures', 'company-restore-test-2.json'), 'utf8')) as BackupFile;
    try {
      const first = await service.restore(fileA, firstId, { replace: true });
      // `replaced` only says the target held data before; a new company holds none.
      expect(first.total).toBeGreaterThan(60);
      const second = await service.restore(fileB, secondId, { replace: true });
      expect(second.total).toBeGreaterThan(60);
      const aCustomers = await prisma.customer.findMany({ where: { companyId: firstId } });
      const bCustomers = await prisma.customer.findMany({ where: { companyId: secondId } });
      expect(aCustomers.map((row) => row.id).sort()).toEqual(fileA.tables.customer.map((row) => row.id as string).sort());
      expect(bCustomers.map((row) => row.id).sort()).toEqual(fileB.tables.customer.map((row) => row.id as string).sort());
      expect((await prisma.company.findUniqueOrThrow({ where: { id: firstId } })).nameEn).toBe('Restore Test Company A');
      expect((await prisma.company.findUniqueOrThrow({ where: { id: secondId } })).nameEn).toBe('Restore Test Company B');

      // File 1's ids now belong to the first company: the second company is refused readably, nothing changed.
      await expect(service.restore(fileA, secondId, { replace: true })).rejects.toMatchObject({
        response: { code: 'BACKUP_RESTORE_DATA_CONFLICT' },
      });
      expect((await prisma.customer.findMany({ where: { companyId: secondId } })).map((row) => row.id).sort())
        .toEqual(fileB.tables.customer.map((row) => row.id as string).sort());
    } finally {
      // Purge both companies with an all-empty restore (every table present,
      // no rows), then remove the two companies.
      const emptyTables = Object.fromEntries(Object.keys(fileA.tables).map((name) => [name, []]));
      for (const id of [firstId, secondId]) {
        const emptyFile = {
          format: 'kayan-backup',
          version: 1,
          createdAt: new Date().toISOString(),
          companyId: id,
          companyCode: 'DEMO',
          counts: {},
          tables: emptyTables,
        } as unknown as BackupFile;
        await service.restore(emptyFile, id, { replace: true });
      }
      await prisma.$transaction(async (tx) => {
        await purge.openGuard(tx);
        try {
          await tx.auditLog.deleteMany({ where: { companyId: { in: [firstId, secondId] } } });
        } finally {
          await purge.closeGuard(tx);
        }
        await tx.company.deleteMany({ where: { id: { in: [firstId, secondId] } } });
      });
      await prisma.$executeRawUnsafe(`DELETE FROM installation_flags WHERE key = 'multi_company'`);
    }
  });

  it('restores into an eight-digit company, again and again, and drops a history link to a person who is not in the file', async () => {
    // The failure Ahmed met: every restore into an eight-digit company failed, because the old
    // delete first set every account's parent to nothing and the chart trigger refused that.
    const id = randomUUID();
    const strangerId = randomUUID();
    await prisma.$executeRawUnsafe(`INSERT INTO installation_flags (key, enabled) VALUES ('multi_company', true) ON CONFLICT (key) DO UPDATE SET enabled = true`);
    await prisma.company.create({ data: { id, code: `EIGHT-${id.slice(0, 8)}`, nameEn: 'Eight digit test', nameAr: 'شركة الأرقام الثمانية' } });
    const fileA = JSON.parse(await readFile(join(__dirname, 'fixtures', 'company-restore-test-1.json'), 'utf8')) as BackupFile;
    const emptyTables = Object.fromEntries(Object.keys(fileA.tables).map((name) => [name, [] as Array<Record<string, unknown>>]));
    const now = '2026-12-01T12:00:00.000Z';
    const chart = [['01', null, false], ['0101', '01', false], ['010101', '0101', false], ['01010101', '010101', true]].map(([code, parent, postable], index) => ({
      id: randomUUID(), companyId: id, code, nameEn: `Account ${code}`, nameAr: `حساب ${code}`, type: 'ASSET',
      parentId: parent === null ? null : '', isPostable: postable, isActive: true, currency: 'EGP', createdAt: now, updatedAt: now, _order: index,
    }));
    for (const row of chart) {
      const parentCode = ['', '01', '0101', '010101'][row._order];
      row.parentId = parentCode ? chart.find((r) => r.code === parentCode)!.id : null;
      delete (row as Record<string, unknown>)._order;
    }
    const file = {
      format: 'kayan-backup', version: 1, createdAt: now, companyId: id, companyCode: 'DEMO', counts: { account: 4 },
      companyProfile: { ...fileA.companyProfile, accountCodeScheme: 'EIGHT_DIGIT' },
      tables: {
        ...emptyTables,
        account: chart,
        // Written by a person whose login belongs to another company: not in this file.
        auditLog: [{ id: randomUUID(), companyId: id, userId: strangerId, action: 'CREATE', entity: 'companies', entityId: id, createdAt: now }],
      },
    } as unknown as BackupFile;
    try {
      await service.restore(file, id, { replace: true });
      expect((await prisma.company.findUniqueOrThrow({ where: { id } })).accountCodeScheme).toBe('EIGHT_DIGIT');
      // The company is eight-digit now; a second restore deletes that chart again.
      const second = await service.restore(file, id, { replace: true });
      expect(second.replaced).toBe(true);
      expect(await prisma.account.count({ where: { companyId: id } })).toBe(4);
      const audit = await prisma.auditLog.findMany({ where: { companyId: id, entity: 'companies', action: 'CREATE' } });
      expect(audit).toHaveLength(1);
      expect(audit[0].userId).toBeNull();
    } finally {
      await prisma.$executeRawUnsafe(`UPDATE companies SET "accountCodeScheme" = 'LEGACY' WHERE id = '${id}'::uuid`).catch(() => undefined);
      const emptyFile = { format: 'kayan-backup', version: 1, createdAt: now, companyId: id, companyCode: 'DEMO', counts: {}, tables: emptyTables } as unknown as BackupFile;
      await service.restore(emptyFile, id, { replace: true }).catch(() => undefined);
      await prisma.$transaction(async (tx) => {
        await purge.openGuard(tx);
        try { await tx.auditLog.deleteMany({ where: { companyId: id } }); } finally { await purge.closeGuard(tx); }
        await tx.company.deleteMany({ where: { id } });
      });
      await prisma.$executeRawUnsafe(`DELETE FROM installation_flags WHERE key = 'multi_company'`);
    }
  });

  it('restores the two full eight-digit demo files into two active companies in sequence', async () => {
    // The full files Ahmed tests with: ~33k rows each on a valid eight-digit
    // chart, zero ids shared between them. They are kept gzipped in the repo.
    jest.setTimeout(600_000);
    const load = (name: string) =>
      JSON.parse(gunzipSync(readFileSync(join(__dirname, 'fixtures', name))).toString('utf8')) as BackupFile;
    const fileA = load('company-full-test-1.json.gz');
    const fileB = load('company-full-test-2.json.gz');
    const firstId = randomUUID();
    const secondId = randomUUID();
    await prisma.$executeRawUnsafe(`INSERT INTO installation_flags (key, enabled) VALUES ('multi_company', true) ON CONFLICT (key) DO UPDATE SET enabled = true`);
    await prisma.company.createMany({ data: [
      { id: firstId, code: `FUL1-${firstId.slice(0, 8)}`, nameEn: 'Full test first', nameAr: 'شركة الاختبار الكامل الأولى' },
      { id: secondId, code: `FUL2-${secondId.slice(0, 8)}`, nameEn: 'Full test second', nameAr: 'شركة الاختبار الكامل الثانية' },
    ] });
    try {
      const first = await service.restore(fileA, firstId, { replace: true });
      expect(first.total).toBeGreaterThan(30000);
      // The restore moves the company onto the file's eight-digit scheme...
      expect((await prisma.company.findUniqueOrThrow({ where: { id: firstId } })).accountCodeScheme).toBe('EIGHT_DIGIT');
      // ...and restoring into that eight-digit company again works (the failure Ahmed met).
      expect((await service.restore({ ...fileA, companyId: firstId } as BackupFile, firstId, { replace: true })).replaced).toBe(true);
      const second = await service.restore(fileB, secondId, { replace: true });
      expect(second.total).toBeGreaterThan(30000);
      expect(await prisma.customer.count({ where: { companyId: firstId } })).toBe(fileA.counts.customer);
      expect(await prisma.customer.count({ where: { companyId: secondId } })).toBe(fileB.counts.customer);
      expect(await prisma.journalEntry.count({ where: { companyId: firstId } })).toBe(fileA.counts.journalEntry);
      // File 1's ids now live in the first company: the second refuses readably.
      await expect(service.restore(fileA, secondId, { replace: true })).rejects.toMatchObject({
        response: { code: 'BACKUP_RESTORE_DATA_CONFLICT' },
      });
      expect(await prisma.customer.count({ where: { companyId: secondId } })).toBe(fileB.counts.customer);
    } finally {
      const emptyTables = Object.fromEntries(Object.keys(fileA.tables).map((name) => [name, []]));
      for (const id of [firstId, secondId]) {
        await prisma.$executeRawUnsafe(`UPDATE companies SET "accountCodeScheme" = 'LEGACY' WHERE id = '${id}'::uuid`).catch(() => undefined);
        const emptyFile = { format: 'kayan-backup', version: 1, createdAt: new Date().toISOString(), companyId: id, companyCode: 'DEMO', counts: {}, tables: emptyTables } as unknown as BackupFile;
        await service.restore(emptyFile, id, { replace: true }).catch(() => undefined);
      }
      await prisma.$transaction(async (tx) => {
        await purge.openGuard(tx);
        try {
          await tx.auditLog.deleteMany({ where: { companyId: { in: [firstId, secondId] } } });
        } finally {
          await purge.closeGuard(tx);
        }
        await tx.company.deleteMany({ where: { id: { in: [firstId, secondId] } } });
      });
      await prisma.$executeRawUnsafe(`DELETE FROM installation_flags WHERE key = 'multi_company'`);
    }
  });

  it('restores saved values instead of later changes, isolates other companies and rolls back invalid data', async () => {
    const existingRestoreAudits = await prisma.auditLog.count({ where: { companyId, entity: 'company_json_backup', action: 'RESTORE_REPLACE' } });
    const snapshot = JSON.parse(JSON.stringify(await service.create(companyId))) as BackupFile;
    await prisma.customer.update({ where: { id: customerId }, data: { nameEn: 'Changed after backup', nameAr: 'تغير بعد النسخ' } });
    await prisma.company.update({ where: { id: companyId }, data: { nameEn: 'Changed company' } });
    const changedId = randomUUID();
    await prisma.customer.create({ data: { id: changedId, companyId, code: 'NEW', nameEn: 'Created later', nameAr: 'أضيف لاحقاً' } });

    // A readable directory that cannot accept a file lets the journal check
    // pass but forces an actual safety-copy write failure on the CI runner.
    await chmod(backupDir, 0o555);
    try {
      await expect(service.restore(snapshot, companyId, { replace: true })).rejects.toThrow(/safety backup/i);
      expect((await prisma.customer.findUniqueOrThrow({ where: { id: customerId } })).nameEn).toBe('Changed after backup');
      expect(await prisma.customer.findUnique({ where: { id: changedId } })).not.toBeNull();
    } finally {
      await chmod(backupDir, 0o700);
    }

    const invalid = structuredClone(snapshot);
    invalid.tables.customer.push({ ...invalid.tables.customer[0] });
    invalid.counts.customer = invalid.tables.customer.length;
    await expect(service.restore(invalid, companyId, { replace: true })).rejects.toThrow();
    expect((await prisma.customer.findUniqueOrThrow({ where: { id: customerId } })).nameEn).toBe('Changed after backup');
    expect(await prisma.customer.findUnique({ where: { id: changedId } })).not.toBeNull();

    const result = await service.restore(snapshot, companyId, { replace: true });
    expect(result.replaced).toBe(true);
    expect(result.written.customer).toBe(1);
    expect((await prisma.customer.findUniqueOrThrow({ where: { id: customerId } })).nameEn).toBe('Original customer');
    expect(await prisma.customer.findUnique({ where: { id: changedId } })).toBeNull();
    expect((await prisma.company.findUniqueOrThrow({ where: { id: companyId } })).nameEn).toBe('Original company');
    expect((await prisma.customer.findUniqueOrThrow({ where: { id: otherCustomerId } })).nameEn).toBe('Other customer');
    expect(await prisma.auditLog.count({ where: { companyId, entity: 'company_json_backup', action: 'RESTORE_REPLACE' } })).toBe(existingRestoreAudits + 1);

    // Recover the changed data from the automatically retained safety copy,
    // not the original input archive, and check both tenants again.
    const safety = JSON.parse(await readFile(join(backupDir, result.safetyBackup), 'utf8')) as BackupFile;
    expect(safety.tables.customer.some((row) => row.id === changedId)).toBe(true);
    await service.restore(safety, companyId, { replace: true });
    expect((await prisma.customer.findUniqueOrThrow({ where: { id: customerId } })).nameEn).toBe('Changed after backup');
    expect(await prisma.customer.findUnique({ where: { id: changedId } })).not.toBeNull();
    expect((await prisma.company.findUniqueOrThrow({ where: { id: companyId } })).nameEn).toBe('Changed company');
    expect((await prisma.customer.findUniqueOrThrow({ where: { id: otherCustomerId } })).nameEn).toBe('Other customer');
  });
});
