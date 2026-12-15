/**
 * A real scheduled run: the timer fires by itself, nothing is called by hand.
 *
 * Boots the backup scheduler exactly as the program does, leaves the process
 * alone, and waits for the fifteen-minute timer to come round. When the run
 * appears it takes the archive the schedule wrote, restores it into a separate
 * database with pg_restore and compares the row counts.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from 'pg';

import { MaintenanceService } from '../src/common/maintenance/maintenance';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { BackupScheduleService } from '../src/modules/backup/backup-schedule.service';
import { CompleteBackupService } from '../src/modules/backup/system/complete-backup.service';
import { extractTar } from '../src/modules/backup/system/tar';

const resultPath = process.env.RESULT_PATH ?? '/tmp/real-sched-result.json';
const startedAt = new Date();
const log = (line: string) => console.log(`[${new Date().toISOString()}] ${line}`);

const client = (url: string) => new Client({ connectionString: url });

async function countRows(url: string): Promise<Record<string, number>> {
  const c = client(url);
  await c.connect();
  try {
    const tables = ['companies', 'customers', 'items', 'sales_invoices', 'stock_balances', 'journal_entries'];
    const out: Record<string, number> = {};
    for (const table of tables) {
      const r = await c.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${table}`);
      out[table] = Number(r.rows[0]?.n ?? 0);
    }
    return out;
  } finally {
    await c.end();
  }
}

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL ?? '';
  const pgbin = process.env.PGBIN ?? '';
  const backupDir = process.env.KAYAN_BACKUP_DIR ?? mkdtempSync(join(tmpdir(), 'kayan-real-schedule-'));

  const prisma = new PrismaService();
  await prisma.$connect();
  await prisma.$executeRawUnsafe(
    `INSERT INTO installation_flags (key, enabled) VALUES ('multi_company', true) ON CONFLICT (key) DO UPDATE SET enabled = true`,
  );
  const company = await prisma.company.create({
    data: { code: 'SCHED', nameEn: 'Scheduled proof', nameAr: 'إثبات الجدولة' },
  });
  for (const [code, name] of [['SC-1', 'أحمد'], ['SC-2', 'سارة'], ['SC-3', 'محمود']]) {
    await prisma.$executeRawUnsafe(
      `INSERT INTO customers (id, "companyId", code, "nameEn", "nameAr", "creditLimit", "isActive", "createdAt", "updatedAt")
       VALUES (gen_random_uuid(), $1::uuid, $2, $3, $3, 0, true, now(), now())`,
      company.id,
      code,
      name,
    );
  }
  const before = await countRows(url);
  log(`seeded: ${JSON.stringify(before)}`);

  const complete = new CompleteBackupService(prisma, { record: async () => {} } as never);
  const schedule = new BackupScheduleService(
    prisma as never,
    { assertNoRestoreRunning: async () => {} } as never,
    { get: async () => ({ backupIntervalHours: 1, backupRetentionCount: 2 }) } as never,
    new MaintenanceService(),
    complete,
    { get: async () => ({ path: null, startHour: 2 }) } as never,
  );

  // The program's own start-up path: it registers the fifteen-minute timer.
  schedule.onModuleInit();
  log('scheduler started; waiting for the timer to fire on its own');

  const deadline = Date.now() + 20 * 60 * 1000;
  let run: { status: string; fileName: string; sizeBytes: bigint; createdAt: Date } | null = null;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 15_000));
    run = await prisma.backupRun.findFirst({
      where: { kind: 'SCHEDULED' },
      orderBy: { createdAt: 'desc' },
      select: { status: true, fileName: true, sizeBytes: true, createdAt: true },
    });
    if (run) break;
    log('still waiting');
  }
  schedule.onModuleDestroy();
  if (!run) {
    writeFileSync(resultPath, JSON.stringify({ ok: false, reason: 'the timer did not produce a run in 20 minutes' }, null, 2));
    await prisma.$disconnect();
    log('FAILED: no scheduled run');
    process.exitCode = 1;
    return;
  }
  const minutesWaited = Math.round((run.createdAt.getTime() - startedAt.getTime()) / 60000);
  log(`the timer fired after ${minutesWaited} min: ${run.status} ${run.fileName} (${run.sizeBytes} bytes)`);

  const archive = join(backupDir, run.fileName);
  const report: Record<string, unknown> = {
    ok: false,
    minutesWaited,
    run: { status: run.status, fileName: run.fileName, sizeBytes: Number(run.sizeBytes) },
    archiveExists: existsSync(archive),
  };
  if (existsSync(archive)) {
    const unpacked = mkdtempSync(join(tmpdir(), 'kayan-real-schedule-unpack-'));
    await extractTar(archive, unpacked);
    const dump = join(unpacked, 'database', 'database.dump');
    report.dumpExists = existsSync(dump);
    const restoredDb = 'kayan_sched_restored';
    const admin = client(url);
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${restoredDb}`);
    await admin.query(`CREATE DATABASE ${restoredDb}`);
    await admin.end();
    const restoredUrl = new URL(url);
    restoredUrl.pathname = `/${restoredDb}`;
    execFileSync(join(pgbin, 'pg_restore'), [
      '-h', '127.0.0.1', '-p', restoredUrl.port, '-U', restoredUrl.username,
      '-d', restoredDb, '--no-owner', '--no-privileges', dump,
    ], { stdio: 'inherit', env: process.env });
    const after = await countRows(restoredUrl.toString());
    report.restoredCounts = after;
    report.sameCounts = JSON.stringify(after) === JSON.stringify(before);
    report.ok = report.dumpExists === true && report.sameCounts === true;
  }
  writeFileSync(resultPath, JSON.stringify(report, null, 2));
  log(`result: ${JSON.stringify(report)}`);
  await prisma.$disconnect();
  if (report.ok !== true) process.exitCode = 1;
}

void main().catch((error) => {
  log(`the check itself failed: ${String((error as Error).message ?? error)}`);
  writeFileSync(resultPath, JSON.stringify({ ok: false, reason: String((error as Error).message ?? error) }, null, 2));
  process.exitCode = 1;
});
