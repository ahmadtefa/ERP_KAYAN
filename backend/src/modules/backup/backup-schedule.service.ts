import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';

import { PrismaService } from '../../common/prisma/prisma.service';
import { MaintenanceService } from '../../common/maintenance/maintenance';
import { CompanySettingsService } from '../../common/settings/company-settings.module';
import { FullBackupService } from './full-backup.service';
import { BackupDestinationService, copyArchiveVerified } from './backup-destination';
import { CompleteBackupService } from './system/complete-backup.service';

/// How often the timer wakes up to ask whether a backup is due. The interval
/// itself is a per-company setting; this is only how promptly the setting is
/// noticed, and it is deliberately much shorter than any sane interval so a
/// company that asks for a backup every hour does not wait six.
const TICK_MINUTES = 15;

/**
 * Scheduled backups.
 *
 * Two things make this safe to leave running on a real installation:
 *
 *   * nothing is deleted until a newer backup has been written and verified,
 *     so a failed run can never take the previous copy with it;
 *   * the retention count is a setting, and pruning only ever removes the
 *     oldest files of the same kind - an operator who copied a backup out for
 *     safekeeping is never surprised by a missing file they were told exists.
 *
 * The schedule lives in the database (company_settings), not in this process,
 * because the process is restarted by upgrades and the schedule is not.
 */
@Injectable()
export class BackupScheduleService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BackupScheduleService.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly full: FullBackupService,
    private readonly settings: CompanySettingsService,
    private readonly maintenance: MaintenanceService,
    private readonly complete: CompleteBackupService,
    private readonly destinations: BackupDestinationService,
  ) {}

  onModuleInit(): void {
    // Tests and one-off commands should not leave a timer behind.
    if (process.env.KAYAN_DISABLE_BACKUP_SCHEDULE === 'on') {
      this.logger.log('Scheduled backups are switched off by configuration.');
      return;
    }

    // A first tick soon after start-up rather than immediately: a program that
    // is still booting should not be dumping the database.
    this.timer = setInterval(() => void this.tick(), TICK_MINUTES * 60 * 1000);
    if (typeof this.timer.unref === 'function') this.timer.unref();
    this.logger.log(`Scheduled backups are checked every ${TICK_MINUTES} minutes.`);
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** What the schedule would do next, for the settings screen. */
  async status(companyId?: string): Promise<{
    enabled: boolean;
    intervalHours: number;
    retentionCount: number;
    lastRun: { createdAt: string; status: string; fileName: string } | null;
    nextDueAt: string | null;
  }> {
    const companies = await this.prisma.company.findMany({
      where: { deletedAt: null, ...(companyId ? { id: companyId } : {}) },
      select: { id: true },
    });
    const first = companies[0];
    if (!first) {
      return {
        enabled: false,
        intervalHours: 0,
        retentionCount: 0,
        lastRun: null,
        nextDueAt: null,
      };
    }

    const settings = await this.settings.get(first.id);
    const lastRun = await this.prisma.backupRun.findFirst({
      where: { kind: 'SCHEDULED', status: { in: ['SUCCESS', 'VERIFIED', 'FAILED'] }, companyId: first.id },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true, status: true, fileName: true },
    });

    const enabled = settings.backupIntervalHours > 0;
    const dest = await this.destinations.get(first.id);
    let nextDue = lastRun
      ? new Date(lastRun.createdAt.getTime() + settings.backupIntervalHours * 3600 * 1000)
      : null;
    // A daily-or-longer schedule waits for the chosen hour of the day, as the timer does.
    if (nextDue && settings.backupIntervalHours >= 24 && nextDue.getHours() < dest.startHour) {
      nextDue = new Date(nextDue);
      nextDue.setHours(dest.startHour, 0, 0, 0);
    }
    const nextDueAt =
      enabled && nextDue
        ? nextDue.toISOString()
        : enabled
          ? new Date().toISOString()
          : null;

    return {
      enabled,
      intervalHours: settings.backupIntervalHours,
      retentionCount: settings.backupRetentionCount,
      lastRun: lastRun
        ? {
            createdAt: lastRun.createdAt.toISOString(),
            status: lastRun.status,
            fileName: lastRun.fileName,
          }
        : null,
      nextDueAt,
    };
  }

  /** The recorded history, newest first. */
  async history(take = 50, companyId?: string) {
    const rows = await this.prisma.backupRun.findMany({
      where: companyId ? { companyId } : undefined,
      orderBy: { createdAt: 'desc' },
      take,
    });
    return rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      fileName: row.fileName,
      sizeBytes: Number(row.sizeBytes),
      status: row.status,
      message: row.message,
      createdAt: row.createdAt.toISOString(),
      verifiedAt: row.verifiedAt?.toISOString() ?? null,
    }));
  }

  /// One pass: is any company due for a backup, and has retention been
  /// reached? Errors are recorded and swallowed - a backup failure must never
  /// bring down the API the rest of the company is using.
  private async tick(): Promise<void> {
    if (this.running || this.maintenance.isActive) return;
    this.running = true;
    const release = this.maintenance.coordinatesProcesses
      ? await this.maintenance.admitBusinessRequest().catch(() => null)
      : this.maintenance.trackBusinessRequest();
    if (!release) { this.running = false; return; }
    try {
      const companies = await this.prisma.company.findMany({
        where: { deletedAt: null },
        select: { id: true, code: true, nameEn: true },
      });

      for (const company of companies) {
        try {
          await this.runForCompany(company);
        } catch {
          this.logger.error('A scheduled backup failed.');
        }
      }
    } finally {
      this.running = false;
      release();
    }
  }

  /**
   * Take a scheduled backup now, whatever the clock says. Used by the
   * "back up now" button and by the tests; it goes through exactly the same
   * code as the timer, so pressing the button proves the schedule works.
   */
  async runNow(companyId?: string): Promise<
    Array<{ companyId: string; fileName: string; status: string; message: string | null }>
  > {
    const companies = await this.prisma.company.findMany({
      where: { deletedAt: null, ...(companyId ? { id: companyId } : {}) },
      select: { id: true, code: true, nameEn: true },
    });
    const results: Array<{
      companyId: string;
      fileName: string;
      status: string;
      message: string | null;
    }> = [];
    for (const company of companies) {
      const result = await this.runForCompany(company, true);
      if (result) results.push({ companyId: company.id, ...result });
    }
    return results;
  }

  private async runForCompany(
    company: { id: string; code: string; nameEn: string },
    force = false,
  ): Promise<{ fileName: string; status: string; message: string | null } | null> {
    const settings = await this.settings.get(company.id);
    const intervalHours = settings.backupIntervalHours;
    if (intervalHours <= 0 && !force) return null;

    const lastRun = await this.prisma.backupRun.findFirst({
      where: { kind: 'SCHEDULED', status: { in: ['SUCCESS', 'VERIFIED', 'FAILED'] }, companyId: company.id },
      orderBy: { createdAt: 'desc' },
    });
    const dest = await this.destinations.get(company.id);
    // A failed run is tried again within the hour, not after a whole day. A run is due up to half a
    // check interval early, so the time of day does not creep later by one check every cycle.
    const waitHours = lastRun?.status === 'FAILED' ? Math.min(intervalHours, 1) : intervalHours;
    const dueAt = lastRun
      ? new Date(lastRun.createdAt.getTime() + waitHours * 3600 * 1000 - (TICK_MINUTES * 60 * 1000) / 2)
      : new Date(0);
    if (!force) {
      const now = new Date();
      if (dueAt > now) return null;
      // A daily-or-longer schedule starts from the chosen hour of the day, so
      // it does not dump the database in the middle of the working day.
      if (lastRun && intervalHours >= 24 && now.getHours() < dest.startHour) return null;
    }

    let toolsAvailable = false;
    try {
      toolsAvailable = (await this.complete.capabilities()).available;
    } catch {
      // An inaccessible tool or directory must be recorded as a failure too.
    }
    if (!toolsAvailable) {
      const message = 'فشل النسخ: أدوات قاعدة البيانات غير متاحة. لم تُحذف أي نسخة سابقة.';
      await this.record({ kind: 'SCHEDULED', fileName: '-', status: 'FAILED', message, companyId: company.id });
      return { fileName: '-', status: 'FAILED', message };
    }

    let fileName = '-';
    let message: string;
    let status = 'FAILED';
    let sizeBytes = 0;
    try {
      const result = await this.complete.createFull(null);
      fileName = result.file.name;
      sizeBytes = result.file.sizeBytes;
      // A copy counts as good only after the archive has been read back and
      // every checksum has matched.
      const report = await this.complete.verify(fileName);
      if (!report.ok) {
        message = 'فشل التحقق من النسخة: أُنشئت النسخة لكنها لم تجتز الفحص. احتُفظ بالنسخ السابقة.';
      } else if (dest.path) {
        try {
          await copyArchiveVerified(this.complete.pathOf(fileName), dest.path, fileName);
          status = 'SUCCESS';
          message = 'نجحت النسخة الاحتياطية الكاملة وتم التحقق منها ونسخها إلى المجلد المختار.';
        } catch {
          message = 'تمت النسخة وتم التحقق منها في مجلد البرنامج، لكن تعذّر نسخها إلى المجلد المختار. تحقق من وصول الجهاز أو القرص إلى المجلد.';
        }
      } else {
        status = 'SUCCESS';
        message = 'نجحت النسخة الاحتياطية الكاملة وتم التحقق منها.';
      }
    } catch {
      // Never disclose tool stderr, paths or database contents to clients.
      message = 'فشل إنشاء النسخة الاحتياطية أو التحقق منها. احتُفظ بالنسخ السابقة.';
    }

    const saved = await this.record({
      kind: 'SCHEDULED',
      fileName,
      status,
      message,
      companyId: company.id,
      sizeBytes,
    });

    if (status === 'SUCCESS') {
      try {
        await this.pruneRetention(settings.backupRetentionCount, saved.id, dest.path, company.id);
      } catch {
        this.logger.warn('Retention could not be applied after a successful backup.');
      }
    }
    return { fileName, status, message };
  }

  /**
   * Keep the newest `count` files and remove the rest.
   *
   * Only files this installation wrote are ever candidates: the file list
   * comes from `full.list()`, and the successful run that produced the file
   * has to be on record. A file an operator dropped into the folder by hand
   * is left alone, because deleting somebody else's copy is not retention.
   */
  async pruneRetention(count: number, keepRunId?: string, destinationDir?: string | null, companyId?: string): Promise<string[]> {
    if (count <= 0) return [];
    await this.full.assertNoRestoreRunning();

    let files = (await this.complete.list()).filter((f) => f.kind === 'full');
    if (companyId) {
      // Retention is per company: only copies recorded for THIS company count
      // toward its limit and only they can be removed. Another company's
      // newest copy is never a candidate.
      const mine: typeof files = [];
      for (const file of files) {
        const own = await this.prisma.backupRun.findFirst({ where: { fileName: file.name, companyId }, select: { id: true } });
        if (own) mine.push(file);
      }
      files = mine;
    }
    const ordered = [...files].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    );
    const doomed = ordered.slice(Math.max(count, 1));
    const removed: string[] = [];

    const newestName = ordered[0]?.name;
    for (const file of doomed) {
      if (file.name === newestName) continue;
      const run = await this.prisma.backupRun.findFirst({
        where: { fileName: file.name, status: { in: ['SUCCESS', 'VERIFIED'] } },
      });
      if (!run || run.id === keepRunId) continue;
      await this.complete.remove(file.name, null);
      if (destinationDir) {
        // The copy this program wrote into the chosen folder goes with it.
        await rm(join(destinationDir, file.name), { force: true }).catch(() => undefined);
      }
      removed.push(file.name);
    }
    return removed;
  }

  private async record(data: {
    kind: string;
    fileName: string;
    status: string;
    message: string | null;
    companyId?: string;
    sizeBytes?: number;
  }) {
    return this.prisma.backupRun.create({
      data: {
        companyId: data.companyId ?? null,
        kind: data.kind,
        fileName: data.fileName,
        sizeBytes: BigInt(data.sizeBytes ?? 0),
        status: data.status,
        message: data.message,
      },
    });
  }
}

export type { Prisma };
