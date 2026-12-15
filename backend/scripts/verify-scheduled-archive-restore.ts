/**
 * The customer's own path for the file the schedule wrote.
 *
 * Takes the archive a real scheduled run produced, damages the database, and
 * puts it back through the product's restore service - the same code the
 * restore screen calls, with the gate probe, maintenance mode, the journal and
 * the safety backup - not through pg_restore by hand.
 */
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { Client } from 'pg';

import { MaintenanceService } from '../src/common/maintenance/maintenance';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { CompleteBackupService } from '../src/modules/backup/system/complete-backup.service';
import { RestoreGateService } from '../src/modules/backup/system/restore-gate.service';
import { RestoreJournalStore } from '../src/modules/backup/system/restore-journal';
import { SystemRestoreService } from '../src/modules/backup/system/system-restore.service';

const archiveName = process.env.ARCHIVE_NAME ?? '';
const backupDir = process.env.KAYAN_BACKUP_DIR ?? '';
const resultPath = process.env.RESULT_PATH ?? '/tmp/sched-archive-restore.json';

async function counts(url: string): Promise<Record<string, number>> {
  const c = new Client({ connectionString: url });
  await c.connect();
  try {
    const out: Record<string, number> = {};
    for (const table of ['companies', 'customers', 'items', 'journal_entries']) {
      const r = await c.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${table}`);
      out[table] = Number(r.rows[0]?.n ?? 0);
    }
    const marker = await c.query<{ n: string }>(`SELECT count(*)::text AS n FROM customers WHERE code = 'MARKER-X'`);
    out.markerRows = Number(marker.rows[0]?.n ?? 0);
    return out;
  } finally {
    await c.end();
  }
}

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL ?? '';
  const archive = join(backupDir, archiveName);
  const report: Record<string, unknown> = { archive: archiveName, archiveExists: existsSync(archive) };
  if (!existsSync(archive)) {
    writeFileSync(resultPath, JSON.stringify({ ...report, ok: false, reason: 'archive not found' }, null, 2));
    process.exitCode = 1;
    return;
  }
  const before = await counts(url);
  report.before = before;

  // Damage the database the way a real accident would: the customer rows are
  // gone and a row the backup never had is in their place.
  const c = new Client({ connectionString: url });
  await c.connect();
  await c.query(`DELETE FROM customers`);
  await c.query(
    `INSERT INTO customers (id, "companyId", code, "nameEn", "nameAr", "creditLimit", "isActive", "createdAt", "updatedAt")
     SELECT gen_random_uuid(), id, 'MARKER-X', 'after the damage', 'بعد التخريب', 0, true, now(), now() FROM companies LIMIT 1`,
  );
  await c.end();
  report.damaged = await counts(url);

  const prisma = new PrismaService();
  await prisma.$connect();
  const audit = { record: async () => {} } as never;
  const maintenance = new MaintenanceService();
  const journals = new RestoreJournalStore(backupDir);
  const gate = new RestoreGateService(maintenance, journals);
  const backups = new CompleteBackupService(prisma, audit);
  const restore = new SystemRestoreService(prisma, audit, maintenance, gate, backups, journals);

  const gateReport = await gate.probe(true);
  report.gate = { supported: gateReport.fullRestoreSupported, reasons: gateReport.reasons.slice(0, 3) };
  try {
    const done = await restore.restore(
      { fileName: archiveName, confirm: true, confirmPhrase: 'RESTORE' },
      'user-1',
    );
    report.restored = { safetyBackup: done.safetyBackup, licencePreserved: done.licencePreserved };
  } catch (error) {
    report.error = String((error as Error).message ?? error).slice(0, 300);
  }
  const after = await counts(url);
  report.after = after;
  report.ok =
    after.customers === before.customers &&
    after.markerRows === 0 &&
    maintenance.isActive === false &&
    (await journals.read()) === null;
  report.maintenanceOff = maintenance.isActive === false;
  report.journalCleared = (await journals.read()) === null;
  await prisma.$disconnect();
  writeFileSync(resultPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  if (report.ok !== true) process.exitCode = 1;
}

void main().catch((error) => {
  writeFileSync(resultPath, JSON.stringify({ ok: false, reason: String((error as Error).message ?? error) }, null, 2));
  console.error(error);
  process.exitCode = 1;
});
