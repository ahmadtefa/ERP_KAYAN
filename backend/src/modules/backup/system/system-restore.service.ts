import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  OnModuleInit,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Client } from 'pg';
import { existsSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { AuditService } from '../../../common/audit/audit.service';
import { MaintenanceService } from '../../../common/maintenance/maintenance';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { reconcileRestoredAccess } from '../restore-access';
import { CompleteBackupService } from './complete-backup.service';
import { FullBackupService } from '../full-backup.service';
import { assertRestoreAuthority } from './restore-authority';
import type { AuthUser } from '../../../common/decorators/current-user.decorator';
import {
  DESTRUCTIVE_PHASES,
  RestoreJournalStore,
  describeJournal,
  isUnfinished,
  type RestoreJournal,
} from './restore-journal';
import { RestoreGateService } from './restore-gate.service';
import { acquireRestoreLock } from './restore-lock';
import { moveRestoreDirectory } from './move-restore-directory';
import { databaseFingerprint } from './database-identity';
import { PersistentRestoreState } from './restore-state';
import { ARCHIVE_PATHS, type SystemBackupManifest } from './manifest';
import {
  MAX_UPLOAD_BYTES,
  backupDirectory,
  createScratchDatabase,
  databaseNameFrom,
  dropDatabaseIfExists,
  dropSchemasBeforeRestore,
  dumpSchemas,
  ensureDirectory,
  executeSql,
  findLicenceSnapshot,
  hasCustomMagic,
  listUserFiles,
  pgRestoreInto,
  removeIfExists,
  scratchConnectionStringFor,
  uploadsDirectory,
  withPgClient,
} from './pg-support';
import { extractTar } from './tar';

/**
 * Restoring a complete backup — carefully, and in an order that always leaves
 * a way back.
 *
 * The rule this file is built around: at every instant, either the old data or
 * the new data is intact, and the machine knows which. That is why nothing
 * destructive happens before a safety backup exists, why the archive is
 * rehearsed on a scratch database first, why every step is written to a
 * journal before it is taken, and why a failure half way automatically puts
 * the safety copy back instead of asking the person to try again.
 *
 *   1. the gate must say this machine can do it at all
 *   2. `RESTORE` must be typed — a restore is never one click
 *   3. the archive is verified against its own manifest and SHA-256
 *   4. it is restored into a scratch database, which catches a damaged file
 *      while the real database is still untouched
 *   5. business requests are blocked and drained, then a safety backup is written
 *   6. the journal says "db-replacing" before the live database is changed
 *   7. the schema is replaced under the live database
 *   8. the data is checked against the manifest's own counts
 *   9. the uploads folder is swapped, keeping the old one reachable
 *  10. access is repaired (role grants, a super administrator), the licence is
 *      proved untouched, and the journal is closed
 *
 * A failure at any point after step 6 rolls the safety backup back in place.
 * A power cut leaves the journal, and the next start refuses to pretend the
 * installation is healthy: it stays in maintenance mode and offers recovery.
 */

/// The advisory lock that makes "one restore at a time" true across processes,
/// not just inside this one.

export interface RestoreInput {
  uploaded?: { buffer: Buffer; originalName: string };
  fileName?: string;
  confirm: boolean;
  /// The word the person typed. Required for a complete restore.
  confirmPhrase?: string;
}

export interface RestoreCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export interface RestoreResult {
  restored: true;
  source: string;
  safetyBackup: string;
  rehearsed: boolean;
  filesRestored: number;
  licencePreserved: boolean;
  checks: RestoreCheck[];
  durationMs: number;
  manifest: {
    createdAt: string;
    appVersion: string;
    companies: number;
    users: number;
    files: number;
  };
}

@Injectable()
export class SystemRestoreService implements OnModuleInit {
  private readonly logger = new Logger(SystemRestoreService.name);
  /// The in-process half of "one restore at a time". The advisory lock is the
  /// other half, for a second process.
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly maintenance: MaintenanceService,
    private readonly gate: RestoreGateService,
    private readonly backups: CompleteBackupService,
    private readonly journals: RestoreJournalStore,
    @Optional() private readonly dumps?: FullBackupService,
    @Optional() private readonly state?: PersistentRestoreState,
  ) {}

  /**
   * The startup check. If the journal says a restore was interrupted, the
   * program must not behave as if everything is fine: it enters maintenance
   * mode and says what happened and what to do.
   */
  async onModuleInit(): Promise<void> {
    try {
      const journal = await this.journals.read();
      if (!journal || !isUnfinished(journal)) return;
      if (journal.phase === 'started' || journal.phase === 'validated' || journal.phase === 'rehearsed' || journal.phase === 'safety-taken') {
        // Another backend may be in the middle of a live restore. A second
        // process starting up must never erase that process's recovery journal.
        let lock: Client | null = null;
        try {
          lock = await this.holdAdvisoryLock(true);
        } catch (error) {
          if (error instanceof ConflictException) {
            this.logger.warn('Another process owns the restore journal; it was left untouched.');
            return;
          }
          throw error;
        }
        try {
          const current = await this.journals.read();
          if (!current) return;
          if (current.id === journal.id &&
              ['started', 'validated', 'rehearsed', 'safety-taken'].includes(current.phase)) {
            this.logger.warn(`Discarding an abandoned pre-destructive restore journal (phase "${current.phase}").`);
            await this.state?.finish(current.id);
            await this.journals.clear();
            return;
          }
          // The journal changed before we acquired the lock; never assume the
          // newly observed state is safe to clear.
        } finally {
          await lock?.end().catch(() => {});
        }
      }
      this.logger.error(
        `An interrupted restore was found (phase "${journal.phase}"). The system stays in maintenance mode until it is recovered.`,
      );
      this.maintenance.begin(
        'تم إيقاف النظام لأن عملية استعادة سابقة لم تكتمل. لم تُغيَّر أي بيانات إضافية. ' +
          'افتح شاشة النسخ الاحتياطي ونفّذ «استكمال التعافي» للعودة إلى نسخة الأمان. / ' +
          'The system is stopped because an earlier restore did not finish. No further ' +
          'changes are being accepted. Open the backup screen and run "resume recovery" ' +
          'to return to the safety backup.',
      );
    } catch {
      this.logger.error('Could not verify the restore journal. Maintenance remains active.');
      this.maintenance.begin(
        'تعذر التحقق من سجل الاستعادة. النظام في وضع الصيانة حتى يفحص المسؤول النسخة والسجل. / ' +
          'The restore journal cannot be verified. Maintenance remains active until it is investigated.',
      );
    }
  }

  /// What the restore screen polls while it waits.
  async status() {
    const journal = await this.journals.read().catch(() => {
      throw new ServiceUnavailableException({ code: 'SYSTEM_RESTORE_STATUS_E099', message: 'The restore journal cannot be read. Investigate before resuming operations.' });
    });
    return {
      ...this.maintenance.status,
      running: this.running,
      journal: describeJournal(journal),
      recoveryAvailable: Boolean(journal && DESTRUCTIVE_PHASES.includes(journal.phase)),
      recoveryAction: journal
        ? 'POST /backup/complete/recovery/resume restores the safety backup taken before the interrupted restore.'
        : null,
    };
  }

  /// ───────────────────────────────────────────────────────────── restoring

  async restore(input: RestoreInput, userId: string, authority?: AuthUser): Promise<RestoreResult> {
    const started = Date.now();
    // 1. Can this machine do it at all?
    await this.gate.assertAllowed();

    // 2. The typed confirmation.
    if (!input.confirm) {
      throw new BadRequestException({ code: 'FULL_RESTORE_CONFIRM', message: 'A complete restore replaces the whole database. Send confirm=true once you have read the warning.' });
    }
    if ((input.confirmPhrase ?? '').trim().toUpperCase() !== 'RESTORE') {
      throw new BadRequestException({ code: 'SYSTEM_RESTORE_RESTORE_E100', message: 'اكتب كلمة RESTORE لتأكيد الاستعادة. / Type RESTORE to confirm that you want to replace everything.' });
    }

    if (this.running || this.maintenance.isActive) {
      throw new ConflictException({ code: 'SYSTEM_RESTORE_RUNNING', message: 'A restore is already running. Wait for it to finish before starting another one.' });
    }

    const existing = await this.journals.read();
    if (existing && isUnfinished(existing)) {
      throw new ServiceUnavailableException({ code: 'SYSTEM_RESTORE_RESTORE_E101', message: `An earlier restore stopped at "${existing.phase}" and has not been resolved. ` +
          'Run "resume recovery" first so the safety backup is put back before anything else ' +
          'is attempted. Nothing was changed.', params: { phase: existing.phase } });
    }

    const dir = await ensureDirectory(backupDirectory());
    let sourcePath: string;
    let label: string;
    let uploadedTemporary: string | null = null;

    if (input.uploaded?.buffer?.length) {
      if (input.uploaded.buffer.length > MAX_UPLOAD_BYTES) {
        throw new BadRequestException({ code: 'BACKUP_TOO_LARGE', message: 'The backup file is larger than 2 GB.' });
      }
      label = input.uploaded.originalName || 'uploaded backup';
      uploadedTemporary = join(dir, `.restore-upload-${Date.now()}-${process.pid}.kayanbackup`);
      await writeFile(uploadedTemporary, input.uploaded.buffer);
      sourcePath = uploadedTemporary;
    } else if (input.fileName) {
      label = input.fileName;
      sourcePath = this.backups.pathOf(input.fileName);
      if (!existsSync(sourcePath)) {
        throw new BadRequestException({ code: 'FULL_BACKUP_FILE_MISSING', message: `There is no backup named "${input.fileName}" on this server.` });
      }
    } else {
      throw new BadRequestException({ code: 'FULL_RESTORE_CHOOSE_FILE', message: 'Choose a backup to restore: upload one or name one already on this server.' });
    }

    if (input.uploaded?.buffer?.length && input.uploaded.buffer.subarray(0, 5).toString('latin1') === 'PGDMP') {
      throw new BadRequestException({ code: 'SYSTEM_RESTORE_RESTORE_E102', message: 'هذا أرشيف قاعدة بيانات (.dump) وليس نسخة نظام كاملة. استخدم قسم أرشيف قاعدة البيانات. / ' +
          'This is a database-only .dump archive, not a complete system backup. Use the ' +
          'database-archive restore instead.' });
    }

    // One restore at a time, across processes as well as inside this one.
    // Recheck the journal *after* locking: a different restore could have
    // started and crashed after the earlier preflight read.
    let lock: Client | null = null;
    try {
      lock = await this.holdAdvisoryLock();
      if (authority) await assertRestoreAuthority(this.prisma, authority, true);
      if (this.running) throw new ConflictException({ code: 'SYSTEM_RESTORE_RUNNING', message: 'A restore or recovery is already running.' });
      const current = await this.journals.read();
      if (isUnfinished(current)) {
        throw new ServiceUnavailableException({ code: 'SYSTEM_RESTORE_RESTORE_E103', message: 'An interrupted restore must be recovered before starting another.' });
      }
    } catch (error) {
      await lock?.end().catch(() => {});
      await removeIfExistsLater(uploadedTemporary);
      throw error;
    }
    this.running = true;
    let maintenanceOwned = false;
    let destructiveStarted = false;
    try {
      // 3. Verify the archive before anything is believed about it.
      const report = await this.backups.verifyPath(sourcePath, label, Boolean(uploadedTemporary));
      if (!report.ok || !report.manifest) {
        throw new BadRequestException({
          code: 'RESTORE_ARCHIVE_NOT_VERIFIED',
          message: report.failure ?? 'The archive did not pass verification; nothing was changed.',
        });
      }
      const manifest = await this.backups.readManifest(sourcePath);

      const preLicence = await findLicenceSnapshot();
      const databaseName = databaseNameFrom();
      const stagingId = `${Date.now()}-${process.pid}`;
      const stagingDir = this.journals.stagingFolder(stagingId);
      await mkdir(stagingDir, { recursive: true });

      let journal: RestoreJournal = await this.journals.write({
        kind: 'complete', databaseFingerprint: databaseFingerprint(),
        id: stagingId,
        startedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        phase: 'started',
        source: label,
        sourceManifest: {
          createdAt: manifest.createdAt,
          appVersion: manifest.appVersion,
          companies: manifest.counts.companies,
          files: manifest.files.count,
        },
        safetyBackup: null,
        previousUploads: null,
        stagingDir,
        detail: null,
        checks: [],
      });

      // 4. Unpack, hashing every byte against the manifest as it lands.
      const extracted = await extractTar(sourcePath, stagingDir, {
        expected: this.backups.expectedFrom(manifest),
      });
      const dumpPath = join(stagingDir, ARCHIVE_PATHS.databaseDump);
      if (!(await hasCustomMagic(dumpPath))) {
        throw new BadRequestException({ code: 'FULL_BACKUP_UNREADABLE', message: 'The database dump inside this archive is not a PostgreSQL archive. Nothing was changed.' });
      }
      journal = await this.journals.advance(journal, 'validated', {
        checks: [
          {
            name: 'archive',
            ok: true,
            detail: `${extracted.length} files read and matched to the manifest`,
          },
        ],
      });

      // 5. Rehearse on a scratch database. This is where a truncated or
      //    foreign archive is caught while the real database is untouched.
      const scratchName = `kayan_restore_check_${Date.now()}`;
      let rehearsed = false;
      try {
        await createScratchDatabase(scratchName);
      } catch (error) {
        throw new ServiceUnavailableException({
          code: 'RESTORE_SCRATCH_DB_FAILED',
          message:
            'A restore cannot be rehearsed on this database server because it cannot create a ' +
            `scratch database (${(error as Error).message}). The safety gate above should have ` +
            'caught this; nothing was changed.',
        });
      }
      try {
        await pgRestoreInto(scratchName, dumpPath);
        const tables = await this.scratchTables(scratchName);
        if (tables < 10) {
          throw new Error(
            `the archive restored only ${tables} tables into the scratch database, which is not a ` +
              'KAYAN database',
          );
        }
        rehearsed = true;
      } catch (error) {
        throw new BadRequestException({ code: 'FULL_BACKUP_UNREADABLE', message: 'This backup did not restore cleanly into a test database, so the current data was ' +
            `not touched. It may be damaged, or made by a different PostgreSQL version. Details: ${String(
              (error as Error).message ?? error,
            ).slice(0, 400)}` });
      } finally {
        await dropDatabaseIfExists(scratchName).catch(() => {});
      }
      journal = await this.journals.advance(journal, 'rehearsed', {
        checks: [
          ...journal.checks,
          { name: 'rehearsal', ok: rehearsed, detail: 'restored cleanly into a scratch database' },
        ],
      });

      // Stop and drain admitted requests before taking the safety snapshot.
      // Otherwise a successful write between the snapshot and replacement could
      // be lost on either restore or rollback.
      if (this.maintenance.isActive) {
        throw new ConflictException({ code: 'FULL_RESTORE_BUSY', message: 'Another maintenance operation started during restore rehearsal. The database was not changed.' });
      }
      this.maintenance.begin(
        `Restoring the system from ${label}. The program will be back shortly.`,
      );
      maintenanceOwned = true;
      await this.maintenance.waitForBusinessRequests();

      // 6. The safety copy. No safety copy, no restore.
      let safety;
      try {
        safety = await this.backups.createSafety(userId);
      } catch (error) {
        throw new ServiceUnavailableException({
          code: 'RESTORE_SAFETY_BACKUP_FAILED',
          message:
            'The restore was stopped before anything was replaced because a safety backup could ' +
            `not be written (${(error as Error).message}). The current data is untouched.`,
        });
      }
      journal = await this.journals.advance(journal, 'safety-taken', { safetyBackup: safety.name });
      await this.state?.start(journal);

      // 7. Replace the database, with business requests still blocked.
      // Mark this conservatively before writing the phase: if writing the
      // journal fails, never assume the system is safe to reopen.
      destructiveStarted = true;
      journal = await this.journals.advance(journal, 'db-replacing');

      try {
        const dropped = await dropSchemasBeforeRestore(await dumpSchemas(dumpPath));
        this.logger.log(`Removed ${dropped.length} schema(s) the archive will recreate: ${dropped.join(', ') || 'none'}`);
      } catch (error) {
        this.logger.warn(`Could not clear the schemas the archive recreates: ${(error as Error).message}`);
      }
      this.injectFailure('after-schema');
      await pgRestoreInto(databaseName, dumpPath);
      await this.reconnectPrisma();
      this.injectFailure('after-db');

      // 8. Does what came back match what the archive promised?
      const dataChecks = await this.checkRestoredData(manifest);
      journal = await this.journals.advance(journal, 'db-restored', {
        checks: [...journal.checks, ...dataChecks],
      });
      const failed = dataChecks.filter((check) => !check.ok);
      if (failed.length > 0) {
        throw new Error(
          `the restored data did not pass its checks: ${failed
            .map((check) => `${check.name} — ${check.detail}`)
            .join('; ')}`,
        );
      }

      // The database archive includes historical refresh-token rows. Delete
      // them before reopening so archived access and refresh tokens cannot
      // come back to life. A failure enters the normal safety rollback path.
      await executeSql('DELETE FROM refresh_tokens');

      // 9. Repair access: the archive was written by some version of the
      //    program, and this one may expect more. Additive only.
      const access = await this.reconcileAccess();

      // 10. The files the database refers to.
      journal = await this.journals.advance(journal, 'files-replacing');
      const filesRestored = await this.swapUploadsFolder(stagingDir, journal, (patch) => {
        journal = { ...journal, ...patch };
        return this.journals.write(journal);
      });
      journal = await this.journals.advance(journal, 'files-swapped');
      this.injectFailure('after-files');

      // 11. The licence: never restored, and proved untouched.
      const postLicence = await findLicenceSnapshot();
      const licencePreserved =
        preLicence.present === postLicence.present &&
        preLicence.sha256 === postLicence.sha256;
      const accessChecks: RestoreCheck[] = [
        { name: 'access', ok: true, detail: access },
        {
          name: 'licence',
          ok: licencePreserved,
          detail: licencePreserved
            ? preLicence.present
              ? 'the licence file was not touched'
              : 'no licence file exists on this machine, and none was written'
            : 'the licence file changed during the restore',
        },
      ];
      const finalChecks = await this.checkRestoredData(manifest);
      await this.dumps?.reconcileAfterRecovery();
      const allChecks = [...journal.checks, ...accessChecks, ...finalChecks];
      const failures = allChecks.filter((check) => !check.ok);
      if (failures.length > 0) {
        throw new Error(
          `the restored system did not pass its final checks: ${failures
            .map((check) => `${check.name} — ${check.detail}`)
            .join('; ')}`,
        );
      }

      journal = await this.journals.advance(journal, 'committed', { checks: allChecks });
      await this.state?.finish(journal.id);
      // Never admit business work until the recovery journal is durably
      // cleared: otherwise a crash can replay an obsolete safety backup over
      // writes that were accepted after this restore.
      await this.clearJournalBeforeReopening();
      await this.gate.forget();
      await rm(stagingDir, { recursive: true, force: true }).catch(() => {});

      await this.audit.record({
        action: 'RESTORE',
        entity: 'backup_system',
        entityId: label,
        after: {
          source: label,
          safetyBackup: safety.name,
          rehearsed,
          filesRestored,
          licencePreserved,
          companies: manifest.counts.companies,
          users: manifest.counts.users,
          checks: allChecks,
        },
        userId,
      });

      return {
        restored: true,
        source: label,
        safetyBackup: safety.name,
        rehearsed,
        filesRestored,
        licencePreserved,
        checks: allChecks,
        durationMs: Date.now() - started,
        manifest: {
          createdAt: manifest.createdAt,
          appVersion: manifest.appVersion,
          companies: manifest.counts.companies,
          users: manifest.counts.users,
          files: manifest.files.count,
        },
      };
    } catch (error) {
      // Anything that failed after the database was being replaced must be
      // rolled back here — the person is told what happened and what is now
      // on disk, never left to find out.
      let journal: RestoreJournal | null;
      try {
        journal = await this.journals.read();
      } catch {
        this.maintenance.begin('The restore journal is unreadable. Maintenance remains active; investigate the safety backup before reopening.');
        throw new ServiceUnavailableException({ code: 'SYSTEM_RESTORE_RESTORE_E107', message: 'The restore journal cannot be verified. Maintenance remains active.' });
      }
      if ((destructiveStarted && !journal) ||
          (journal && DESTRUCTIVE_PHASES.includes(journal.phase) && !journal.safetyBackup)) {
        this.maintenance.begin('The restore may have changed data but its safety journal is missing or incomplete. Maintenance remains active.');
        throw new ServiceUnavailableException({ code: 'SYSTEM_RESTORE_RESTORE_E108', message: 'The restore safety journal is missing or incomplete. Maintenance remains active.' });
      }
      if (journal && DESTRUCTIVE_PHASES.includes(journal.phase) && journal.safetyBackup) {
        const rollback = await this.rollback(journal, userId).catch((rollbackError) => ({
          recovered: false,
          detail: `the automatic recovery itself failed: ${(rollbackError as Error).message}`,
        }));
        if (rollback.recovered) {
          throw new ServiceUnavailableException({ code: 'SYSTEM_RESTORE_RESTORE_E109', message: 'لم تكتمل الاستعادة، وتم إرجاع البيانات السابقة تلقائياً من نسخة الأمان ' +
              `(${journal.safetyBackup}). لم تُفقد أي بيانات. / The restore did not finish and ` +
              `the previous data was put back automatically from the safety backup ` +
              `(${journal.safetyBackup}). No data was lost. Details: ${this.messageOf(error).slice(0, 400)}`, params: { backup: journal.safetyBackup } });
        }
        this.maintenance.begin(
          'فشلت الاستعادة وفشل التعافي التلقائي أيضاً. النظام في وضع الصيانة ولا يقبل أي تعديل. ' +
            `استعد يدوياً من نسخة الأمان ${journal.safetyBackup}. / The restore failed and the ` +
            `automatic recovery also failed. The system stays in maintenance mode; restore ` +
            `manually from the safety backup ${journal.safetyBackup}.`,
        );
        await this.gate.forget();
        throw new ServiceUnavailableException({
          code: 'RESTORE_FAILED_RECOVERY_FAILED',
          message: 'The restore failed and the automatic recovery also failed.',
          detail:
            'Restore manually from the safety backup ' +
            `${journal.safetyBackup} in ${backupDirectory()}. ` +
            `Original error: ${this.messageOf(error).slice(0, 300)}`,
        });
      }

      // Nothing destructive happened. Do not release a different restore's
      // maintenance switch if it began while this archive was rehearsing.
      if (journal) await this.state?.finish(journal.id);
      await this.journals.clear();
      if (maintenanceOwned) this.maintenance.end();
      throw error;
    } finally {
      this.running = false;
      await lock?.end().catch(() => {});
      // Whatever happened, the gate must look at the machine again: a restore
      // that just finished changed the backup folder, the journal and (after
      // a failure) the maintenance switch.
      await this.gate.forget();
      await removeIfExistsLater(uploadedTemporary);
    }
  }

  /// ───────────────────────────────────────────────────────────── recovery

  /**
   * Puts the safety backup back after an interrupted or failed restore, from
   * a journal left on disk. This is the action the operator is told to take,
   * and the only one that is safe after a crash mid-replacement.
   */
  async resumeRecovery(userId: string | null): Promise<{
    recovered: boolean;
    phase: string | null;
    safetyBackup: string | null;
    detail: string;
  }> {
    if (this.running) {
      throw new ConflictException({ code: 'SYSTEM_RESTORE_RUNNING', message: 'A restore or recovery is already running.' });
    }
    this.running = true;
    let lock: Client | null = null;
    try {
      lock = await this.holdAdvisoryLock(true);
      const journal = await this.journals.read();
      if (!journal) {
        return {
          recovered: false,
          phase: null,
          safetyBackup: null,
          detail: 'There is no interrupted restore to recover from.',
        };
      }
      if (journal.databaseFingerprint && journal.databaseFingerprint !== databaseFingerprint()) {
        throw new ServiceUnavailableException({ code: 'SYSTEM_RESTORE_RESUME_RECOVERY_E110', message: 'The recovery journal belongs to a different database. No data was changed.' });
      }
      // A crash can leave a completed rollback journal after its verified
      // safety copy has already been applied. Business work may have resumed
      // since then: applying that old copy a second time would erase it.
      if (journal.phase === 'rolled-back' || journal.phase === 'committed') {
        await this.state?.finish(journal.id);
        await this.journals.clear();
        return {
          recovered: false,
          phase: journal.phase,
          safetyBackup: journal.safetyBackup,
          detail: 'The earlier recovery was already completed; its safety backup was not replayed.',
        };
      }
      if (!journal.safetyBackup) {
        if (DESTRUCTIVE_PHASES.includes(journal.phase)) {
          throw new ServiceUnavailableException({ code: 'SYSTEM_RESTORE_RESUME_RECOVERY_E111', message: 'The interrupted restore may have changed data but no safety backup is recorded. Maintenance remains active.' });
        }
        // Nothing was replaced, so there is nothing to put back.
        await this.state?.finish(journal.id);
        await this.journals.clear();
        this.maintenance.end();
        return {
          recovered: false,
          phase: journal.phase,
          safetyBackup: null,
          detail:
            'The interrupted restore stopped before any data was replaced, so there was nothing ' +
            'to recover. The journal was cleared.',
        };
      }
      if (journal.kind === 'dump') {
        if (!this.dumps) throw new ServiceUnavailableException({ code: 'SYSTEM_RESTORE_RESUME_RECOVERY_E112', message: 'DUMP recovery is unavailable. Maintenance remains active.' });
        await this.dumps.recoverDumpJournal(journal);
        this.gate.forget();
        return { recovered: true, phase: journal.phase, safetyBackup: journal.safetyBackup,
          detail: 'The interrupted DUMP restore was recovered from its verified safety backup.' };
      }
      const result = await this.rollback(journal, userId);
      await this.gate.forget();
      return {
        recovered: result.recovered,
        phase: journal.phase,
        safetyBackup: journal.safetyBackup,
        detail: result.detail,
      };
    } finally {
      this.running = false;
      await lock?.end().catch(() => {});
    }
  }

  /**
   * The one recovery path, used by both an automatic failure and a manual
   * resume: put the safety archive's database back, put the previous uploads
   * folder back, and prove both before saying so.
   */
  private async rollback(
    journal: RestoreJournal,
    userId: string | null,
  ): Promise<{ recovered: boolean; detail: string }> {
    const safetyName = journal.safetyBackup;
    if (!safetyName) return { recovered: false, detail: 'no safety backup was recorded' };
    this.logger.warn(`Rolling back to safety backup ${safetyName}`);
    this.maintenance.begin(
      `Recovering from the safety backup ${safetyName}. Do not enter data yet.`,
    );
    const workDir = join(backupDirectory(), '.recovery', `${Date.now()}-${process.pid}`);
    try {
      await this.maintenance.waitForBusinessRequests();
      await this.journals.advance(journal, 'rolling-back');
      await this.state?.start(journal);
      await mkdir(workDir, { recursive: true });
      const safetyPath = this.backups.pathOf(safetyName);
      if (!existsSync(safetyPath)) {
        throw new Error(`the safety backup ${safetyName} is not in the backup folder`);
      }
      const report = await this.backups.verifyPath(safetyPath, safetyName);
      if (!report.ok) {
        throw new Error(`the safety backup itself did not verify: ${report.failure}`);
      }
      const manifest = await this.backups.readManifest(safetyPath);
      await extractTar(safetyPath, workDir, {
        expected: this.backups.expectedFrom(manifest),
      });
      const dumpPath = join(workDir, ARCHIVE_PATHS.databaseDump);

      // The database first: without it nothing else matters.
      await dropSchemasBeforeRestore(await dumpSchemas(dumpPath));
      await pgRestoreInto(databaseNameFrom(), dumpPath);
      await this.reconnectPrisma();

      const checks = await this.checkRestoredData(manifest);
      const failed = checks.filter((check) => !check.ok);
      if (failed.length > 0) {
        throw new Error(
          `the safety backup restored but did not pass its checks: ${failed
            .map((check) => `${check.name} — ${check.detail}`)
            .join('; ')}`,
        );
      }

      // A safety archive also carries old sessions. Recovery must not reopen
      // with those credentials revived, even after an interrupted restore.
      await executeSql('DELETE FROM refresh_tokens');

      // Then the files that belong to the database that is now in place.
      // If power failed between renaming uploads and journaling that rename,
      // the verified safety archive is still a complete source of the files.
      await this.restoreUploadsFromSafety(workDir, journal);
      await this.dumps?.reconcileAfterRecovery();

      if (journal.stagingDir) {
        await rm(journal.stagingDir, { recursive: true, force: true }).catch(() => {});
      }
      await this.journals.advance(journal, 'rolled-back', {
        checks,
        detail: 'the safety backup was put back',
      });
      await this.state?.finish(journal.id);
      await this.clearJournalBeforeReopening();
      await this.gate.forget();
      this.logger.log(`Rolled back to ${safetyName} and the data passed its checks`);

      await this.audit.record({
        action: 'RESTORE_ROLLBACK',
        entity: 'backup_system',
        entityId: safetyName,
        after: { safetyBackup: safetyName, checks },
        userId,
      });

      return {
        recovered: true,
        detail:
          `تم إرجاع البيانات من نسخة الأمان ${safetyName} والتحقق منها. / ` +
          `The data was put back from the safety backup ${safetyName} and passed its checks.`,
      };
    } catch (error) {
      await this.journals.advance(journal, 'failed', {
        detail: this.messageOf(error).slice(0, 1000),
      });
      this.maintenance.begin(
        'فشل التعافي التلقائي. النظام في وضع الصيانة. ' +
          `استعد يدوياً من نسخة الأمان ${safetyName}. / Automatic recovery failed. The system ` +
          `stays in maintenance mode; restore manually from ${safetyName}.`,
      );
      this.logger.error(`Rollback to ${safetyName} failed: ${this.messageOf(error)}`);
      return { recovered: false, detail: this.messageOf(error) };
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  /// ─────────────────────────────────────────────────────────────── helpers

  private async clearJournalBeforeReopening(): Promise<void> {
    await this.journals.clear();
    this.maintenance.end();
  }

  /**
   * The checks that decide whether a restored database is the database the
   * archive described: the same counts, a balanced journal, users who can sign
   * in, roles that still grant permissions, and stock that points at real
   * items.
   */
  private async checkRestoredData(manifest: SystemBackupManifest): Promise<RestoreCheck[]> {
    const checks: RestoreCheck[] = [];
    const record = (name: string, ok: boolean, detail: string): void => {
      checks.push({ name, ok, detail });
    };

    try {
      await withPgClient({}, async (client) => {
        const tables = await client.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM information_schema.tables WHERE table_schema = 'public'`,
        );
        const tableCount = Number(tables.rows[0]?.count ?? 0);
        record(
          'schema',
          tableCount > 10,
          `${tableCount} tables in the public schema`,
        );

        const counts = await client.query<Record<string, string>>(`
          SELECT
            (SELECT count(*) FROM companies) AS companies,
            (SELECT count(*) FROM users) AS users,
            (SELECT count(*) FROM accounts) AS accounts,
            (SELECT count(*) FROM journal_entries) AS journal_entries,
            (SELECT count(*) FROM items) AS items,
            (SELECT count(*) FROM customers) AS customers,
            (SELECT count(*) FROM suppliers) AS suppliers,
            (SELECT count(*) FROM stock_balances) AS stock_balances
        `);
        const row = counts.rows[0] ?? {};
        const actual = {
          companies: Number(row.companies ?? 0),
          users: Number(row.users ?? 0),
          accounts: Number(row.accounts ?? 0),
          journalEntries: Number(row.journal_entries ?? 0),
          items: Number(row.items ?? 0),
          customers: Number(row.customers ?? 0),
          suppliers: Number(row.suppliers ?? 0),
          stockBalances: Number(row.stock_balances ?? 0),
        };
        const mismatches = Object.entries(actual)
          .filter(([key, value]) => (manifest.counts as Record<string, number>)[key] !== value)
          .map(
            ([key, value]) =>
              `${key}: archive ${(manifest.counts as Record<string, number>)[key]}, database ${value}`,
          );
        record(
          'counts',
          mismatches.length === 0,
          mismatches.length === 0
            ? `${actual.companies} companies, ${actual.users} users, ${actual.accounts} accounts`
            : `the database does not match the archive (${mismatches.join('; ')})`,
        );

        const imbalance = await client.query<{ count: string }>(`
          SELECT count(*)::text AS count FROM (
            SELECT e.id
            FROM journal_entries e
            JOIN journal_lines l ON l."journalEntryId" = e.id
            GROUP BY e.id, e."totalDebit", e."totalCredit"
            HAVING ROUND(SUM(l.debit), 4) <> ROUND(e."totalDebit", 4)
               OR ROUND(SUM(l.credit), 4) <> ROUND(e."totalCredit", 4)
            LIMIT 50
          ) AS broken
        `);
        const broken = Number(imbalance.rows[0]?.count ?? 0);
        record(
          'journal-balance',
          broken === 0,
          broken === 0 ? 'every journal entry matches its lines' : `${broken} journal entries do not balance`,
        );

        const unpaired = await client.query<{ count: string }>(`
          SELECT count(*)::text AS count FROM journal_entries e
          WHERE NOT EXISTS (SELECT 1 FROM journal_lines l WHERE l."journalEntryId" = e.id)
        `);
        const empty = Number(unpaired.rows[0]?.count ?? 0);
        record(
          'journal-lines',
          empty === 0,
          empty === 0 ? 'every journal entry has lines' : `${empty} journal entries have no lines`,
        );

        const orphans = await client.query<{ count: string }>(`
          SELECT count(*)::text AS count FROM stock_balances b
          LEFT JOIN items i ON i.id = b."itemId"
          LEFT JOIN branches br ON br.id = b."branchId"
          WHERE i.id IS NULL OR br.id IS NULL
        `);
        const orphanStock = Number(orphans.rows[0]?.count ?? 0);
        record(
          'stock-integrity',
          orphanStock === 0,
          orphanStock === 0
            ? 'every stock balance points at a real item and branch'
            : `${orphanStock} stock balances point at something that is not there`,
        );

        const permissions = await client.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM permissions`,
        );
        const permissionCount = Number(permissions.rows[0]?.count ?? 0);
        record(
          'permissions',
          actual.users === 0 || permissionCount > 0,
          actual.users === 0
            ? 'the archive holds no users, so no permissions are needed'
            : `${permissionCount} permissions are in place for ${actual.users} users`,
        );

        const superAdmins = await client.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM users WHERE "isSuperAdmin" = true AND "deletedAt" IS NULL AND "isActive" = true`,
        );
        const admins = Number(superAdmins.rows[0]?.count ?? 0);
        record(
          'super-admin',
          actual.users === 0 || admins > 0,
          actual.users === 0
            ? 'the archive holds no users'
            : admins > 0
              ? `${admins} active super administrator(s) can reach the installation screens`
              : 'no active super administrator exists, so the installation screens would be unreachable',
        );
      });
    } catch (error) {
      record('database', false, `the restored database did not answer the checks: ${(error as Error).message}`);
    }
    return checks;
  }

  private async reconcileAccess(): Promise<string> {
    try {
      const companies = await this.prisma.company.findMany({
        where: { deletedAt: null },
        select: { id: true },
      });
      let grantsAdded = 0;
      const promoted: string[] = [];
      for (const company of companies) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const repaired = await this.prisma.$transaction((tx: any) =>
          reconcileRestoredAccess(tx, company.id),
        );
        grantsAdded += repaired.grantsAdded;
        if (repaired.superAdminPromoted) promoted.push(repaired.superAdminPromoted);
      }
      return (
        `${companies.length} companies repaired: ${grantsAdded} role grants added` +
        (promoted.length > 0 ? `, ${promoted.length} administrator(s) promoted` : '')
      );
    } catch (error) {
      // A repair failure must not un-report a restore whose data already
      // passed its checks; it is reported instead.
      return `access repair could not complete: ${(error as Error).message}`;
    }
  }

  /**
   * Replaces the uploads folder with the one inside the archive, moving the
   * current one aside rather than deleting it: the safety backup can put the
   * database back, and this folder is what makes that a complete recovery.
   */
  private async restoreUploadsFromSafety(workDir: string, journal: RestoreJournal): Promise<void> {
    const uploads = uploadsDirectory();
    const previous = journal.previousUploads;
    const safetyFiles = join(workDir, ARCHIVE_PATHS.filesRoot);
    // A backup with no uploaded files need not contain a directory entry.
    if (!previous || !existsSync(previous)) await mkdir(safetyFiles, { recursive: true });
    const source = previous && existsSync(previous) ? previous : safetyFiles;
    if (existsSync(uploads)) {
      // Never swallow a failed rename: claiming recovery while keeping the
      // wrong uploads would leave the database and its files inconsistent.
      await moveRestoreDirectory(uploads, `${uploads}.failed-restore-${Date.now()}`);
    }
    await mkdir(join(uploads, '..'), { recursive: true });
    await moveRestoreDirectory(source, uploads);
  }

  private async swapUploadsFolder(
    stagingDir: string,
    journal: RestoreJournal,
    persist: (patch: Partial<RestoreJournal>) => Promise<RestoreJournal>,
  ): Promise<number> {
    const uploads = uploadsDirectory();
    const staged = join(stagingDir, ARCHIVE_PATHS.filesRoot);
    const previous = join(stagingDir, 'previous-uploads');

    let filesRestored = 0;
    if (existsSync(staged)) {
      filesRestored = (await listUserFiles(staged)).length;
    }

    // Record the recovery location before the first destructive filesystem
    // operation, so an interruption cannot orphan the original uploads.
    await persist({ previousUploads: previous });
    if (existsSync(uploads)) {
      await moveRestoreDirectory(uploads, previous);
    }

    if (existsSync(staged)) {
      await mkdir(join(uploads, '..'), { recursive: true });
      await moveRestoreDirectory(staged, uploads);
    } else {
      await mkdir(uploads, { recursive: true });
    }
    return filesRestored;
  }

  private async scratchTables(database: string): Promise<number> {
    // The rehearsal database belongs to the restore-rehearsal account, so it is
    // read back through that same account: the runtime login owns nothing there
    // and would count zero tables in a database it cannot see.
    const connectionString = await scratchConnectionStringFor(database);
    return withPgClient({ connectionString }, async (client) => {
      const result = await client.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM information_schema.tables WHERE table_schema = 'public'`,
      );
      return Number(result.rows[0]?.count ?? 0);
    });
  }

  /// The connection pool holds handles to the schema that has just been
  /// replaced. Dropping them is not optional: every check after this point
  /// would otherwise read whatever the old connections had cached.
  private async reconnectPrisma(): Promise<void> {
    const client = this.prisma as unknown as {
      $disconnect?: () => Promise<void>;
      $connect?: () => Promise<void>;
    };
    try {
      await client.$disconnect?.();
    } catch {
      /* a pool that is already gone is not a problem */
    }
    await client.$connect?.();
  }

  /// The advisory lock that stops a second process from starting a restore
  /// while this one holds it. Returns the client that holds it, so it is only
  /// released when that client is closed.
  private async holdAdvisoryLock(recovery = false): Promise<Client | null> {
    return acquireRestoreLock({ recovery });
  }

  /// A deliberate failure, used only by the test harness to prove that a
  /// restore which dies half way puts the previous data back. It cannot run in
  /// production: the check is on NODE_ENV, not on a request parameter.
  private injectFailure(point: string): void {
    if (process.env.NODE_ENV === 'production') return;
    if (process.env.KAYAN_RESTORE_TEST_FAILURE !== point) return;
    this.logger.warn(`Test failure injected at "${point}"`);
    throw new Error(`injected test failure at ${point}`);
  }

  private messageOf(error: unknown): string {
    return String((error as Error)?.message ?? error);
  }
}

/// Removes a temporary upload after the response has been decided; failures
/// are irrelevant to the outcome and are swallowed.
async function removeIfExistsLater(path: string | null): Promise<void> {
  if (!path) return;
  await removeIfExists(path);
}
