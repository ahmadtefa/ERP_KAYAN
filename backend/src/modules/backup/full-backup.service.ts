import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { execFile } from 'child_process';
import { randomUUID } from 'crypto';
import { existsSync, readdirSync } from 'fs';
import { homedir } from 'os';
import {
  link,
  mkdir,
  open,
  readFile,
  readdir,
  stat,
  unlink,
  writeFile,
} from 'fs/promises';
import { join, resolve, sep } from 'path';

import { AuditService } from '../../common/audit/audit.service';
import { LicensingService } from '../licensing/licensing.service';
import { MaintenanceService } from '../../common/maintenance/maintenance';
import { PrismaService } from '../../common/prisma/prisma.service';
import { reconcileRestoredAccess } from './restore-access';
import { pgBackupConnectionEnv } from './pg-backup-connection';
import {
  backupDirectory,
  createScratchDatabase,
  dropDatabaseIfExists,
  scratchToolEnv,
  verifyRestoredShape,
} from './system/pg-support';
import { scratchDatabaseActor } from './system/restore-admin';
import { isUnfinished, RestoreJournalStore, type RestoreJournal } from './system/restore-journal';
import { acquireRestoreLock } from './system/restore-lock';
import { runRestoreTool } from './system/restore-tool';
import { assertRestoreAuthority } from './system/restore-authority';
import { databaseFingerprint } from './system/database-identity';
import { PersistentRestoreState, RESTORE_CONTROL_SCHEMA } from './system/restore-state';
import type { AuthUser } from '../../common/decorators/current-user.decorator';

/**
 * Full-database backup and restore, on the server that hosts PostgreSQL.
 *
 * The company-level JSON backup (see backup.service.ts) moves one company's
 * books between installations. This one is different in kind: it takes the
 * whole database — every company, every user, every role, every index — the
 * way `pg_dump` does it. It does not include external licence state or
 * legacy files and is not by itself a complete machine disaster backup.
 *
 * The tools are the ones PostgreSQL itself ships: `pg_dump` writes a Custom
 * archive (-Fc), `pg_restore` puts one back. Neither is assumed to exist —
 * the screen asks what this machine can do and only offers the buttons that
 * work. Where the tools are missing the reason is shown, not hidden.
 *
 * Cooperating API processes share a PostgreSQL business barrier and one
 * recovery journal directory. DUMP replacement and rollback are supervised.
 * Installed-platform acceptance remains required before production use.
 * Its present checks include:
 *
 *  1. the header and table of contents are checked, then pg_restore reads the
 *     archive into the system null device without connecting to a database;
 *     this detects unreadable blocks, but is not a complete restore proof;
 *  2. it is restored into a scratch database first — a restore that cannot
 *     complete never touches production;
 *  3. the current database is dumped to a safety file; if that fails, the
 *     restore stops right there;
 *  4. shared maintenance drains business work before the live restore runs;
 *  5. afterwards limited checks and a safety restore are attempted on failure.
 *     a durable journal keeps admission closed until recovery is verified.
 */

/// `PGDMP` — the first five bytes of every Custom-format archive.
const CUSTOM_MAGIC = Buffer.from('PGDMP', 'latin1');

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*\.dump$/;
const MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB

/// How long a "the tools are not here" answer is remembered. Tools can be
/// installed or provisioned while the program is running, so a negative
/// answer is re-checked after this long instead of sticking for the lifetime
/// of the process.
const TOOL_CACHE_TTL_MS = 60_000;

export interface FullBackupFile {
  name: string;
  sizeBytes: number;
  createdAt: string;
  kind: 'full' | 'safety';
}

export interface RestoreOptions {
  /// The uploaded file, when the user picked one from their machine.
  uploaded?: { buffer: Buffer; originalName: string };
  /// Or a file already sitting in the backup folder on the server.
  fileName?: string;
  confirm: boolean;
}

export interface BackupVerification {
  name: string;
  sizeBytes: number;
  /// How many objects `pg_restore --list` found inside the archive. Zero
  /// means the archive is empty, which is never a usable backup.
  entries: number;
  /// The shape the archive promises, used as rehearsal evidence.
  tables?: number;
  constraints?: number;
  /// Reading archive content is not a restore rehearsal or a machine backup.
  archiveContentReadable: true;
  fullRestoreRehearsed: false;
  includesExternalFiles: false;
  includesLicence: false;
  fullBackup: false;
  verifiedAt: string;
  tool: string;
}

@Injectable()
export class FullBackupService {
  private readonly logger = new Logger(FullBackupService.name);

  /// Tool paths are found once and remembered: the search walks the disk.
  private toolsCache:
    | { pgDump: string | null; pgRestore: string | null; at: number }
    | null = null;

  /// Whether this installation may open a scratch database to rehearse a
  /// restore in. Learned the first time a restore runs, and reported by
  /// `capabilities()` so the screen can say which protection is in place.
  private canCreateDatabase = true;
  private lastCreateDatabaseFailure: string | null = null;
  private restoreInProgress = false;
  private activeBackups = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly maintenance: MaintenanceService,
    private readonly licensing: LicensingService,
    @Optional() private readonly state?: PersistentRestoreState,
  ) {}

  /// ────────────────────────────────────────────────────────────── tools

  /**
   * What this machine can actually do, so the screen only offers buttons that
   * work and can explain the ones it hides.
   */
  async capabilities() {
    const tools = this.findTools();
    const available = Boolean(tools.pgDump && tools.pgRestore);

    let version: string | null = null;
    if (tools.pgDump) {
      version = await runCapture(tools.pgDump, ['--version'], 10_000).catch(
        () => null,
      );
    }

    // A pg_dump older than the server cannot dump it reliably. The numbers
    // are compared so the screen can say so before a backup is attempted,
    // instead of failing halfway through one.
    const serverVersion = await this.serverVersion();
    const toolMajor = majorOf(version);
    const serverMajor = majorOf(serverVersion);
    const warning =
      toolMajor !== null && serverMajor !== null && toolMajor < serverMajor
        ? `pg_dump is version ${toolMajor} but the database server is ` +
          `version ${serverMajor}. Backups need pg_dump from PostgreSQL ` +
          `${serverMajor} or newer.`
        : null;

    return {
      available,
      pgDump: tools.pgDump,
      pgRestore: tools.pgRestore,
      version: version?.trim() ?? null,
      serverVersion,
      warning,
      backupDirectory: this.backupDir(),
      // Deletion is available: the server enforces the real rules per file
      // (never the last copy, never the protective copy an interrupted
      // restore needs, never while a restore runs).
      deletionProtected: false,
      // A PostgreSQL dump alone cannot restore the installation, attached
      // files, and device-bound licence as one verified recovery point.
      fullBackupSupported: false,
      fullRestoreSupported: false,
      // A scratch restore is mandatory before the primary can be touched.
      canRehearseRestore: this.canCreateDatabase,
      rehearsalNote: this.canCreateDatabase
        ? null
        : `A restore could not be rehearsed in a scratch database (${
            this.lastCreateDatabaseFailure ?? 'the server refused'
          }). Restore is blocked until rehearsal is available.`,
      reason: available
        ? null
        : 'PostgreSQL command-line tools (pg_dump / pg_restore) were not found ' +
          'on this machine. The program folder carries its own copy under ' +
          'backend\\pg; reinstall the program, or set KAYAN_PG_DUMP and ' +
          'KAYAN_PG_RESTORE to the tools of the PostgreSQL this database uses.',
    };
  }

  private async serverVersion(): Promise<string | null> {
    try {
      const rows = await this.prisma.$queryRaw<
        Array<{ v: string }>
      >`SELECT current_setting('server_version') AS v`;
      return rows[0]?.v ?? null;
    } catch {
      return null;
    }
  }

  private findTools(): { pgDump: string | null; pgRestore: string | null } {
    const now = Date.now();
    // Remembered for a minute, not for the life of the process: on a machine
    // where the tools are installed or provisioned while the program is open,
    // the buttons start working by themselves.
    if (this.toolsCache && now - this.toolsCache.at < TOOL_CACHE_TTL_MS) {
      return this.toolsCache;
    }

    const lookup = (name: string, envVar: string): string | null => {
      // An explicit choice wins over any guess.
      const chosen = process.env[envVar]?.trim();
      if (chosen && existsSync(chosen)) return chosen;

      // The program's own copy, shipped inside the package under backend\pg
      // (the build script puts it there), then the portable PostgreSQL the
      // project's installer provisions, then anything on PATH, then a system
      // PostgreSQL install. Newest candidates come first on purpose: pg_dump
      // from a newer PostgreSQL reads older servers, the reverse is not true.
      for (const folder of this.bundledToolDirs()) {
        const candidate = join(
          folder,
          name + (process.platform === 'win32' ? '.exe' : ''),
        );
        if (existsSync(candidate)) return candidate;
      }

      const onPath = which(name);
      if (onPath) return onPath;

      // Where a Windows or macOS PostgreSQL installer puts them. The version
      // folders are read from the disk rather than guessed.
      for (const folder of this.platformToolDirs()) {
        const candidate = join(
          folder,
          name + (process.platform === 'win32' ? '.exe' : ''),
        );
        if (existsSync(candidate)) return candidate;
      }
      return null;
    };

    this.toolsCache = {
      pgDump: lookup('pg_dump', 'KAYAN_PG_DUMP'),
      pgRestore: lookup('pg_restore', 'KAYAN_PG_RESTORE'),
      at: now,
    };
    return this.toolsCache;
  }

  /// Forgets what was found, so the next question looks at the disk again.
  /// Used after the program provisions its own copy of the tools.
  forgetTools(): void {
    this.toolsCache = null;
  }

  /// Folders the program itself owns: the copy that travels inside the
  /// package, and the portable PostgreSQL that scripts/
  /// install-postgres-portable.bat provisions beside it.
  private bundledToolDirs(): string[] {
    const dirs: string[] = [];
    // Current Windows installer layout (backend/postgres/bin) must win
    // over legacy portable locations and unrelated PostgreSQL on PATH.
    dirs.push(join(process.cwd(), 'postgres', 'bin'));
    dirs.push(join(process.cwd(), 'backend', 'postgres', 'bin'));
    dirs.push(join(__dirname, '..', '..', '..', '..', 'postgres', 'bin'));
    // backend\pg — next to the running server, however it was started.
    dirs.push(join(process.cwd(), 'pg', 'bin'));
    dirs.push(join(process.cwd(), 'pg'));
    dirs.push(join(process.cwd(), 'backend', 'pg', 'bin'));
    dirs.push(join(process.cwd(), 'backend', 'pg'));
    // From dist/src/modules/backup (packaged) and src/modules/backup (source):
    // both resolve to the backend root, which is where pg\ lives.
    dirs.push(join(__dirname, '..', '..', '..', '..', 'pg', 'bin'));
    dirs.push(join(__dirname, '..', '..', '..', '..', 'pg'));
    dirs.push(join(__dirname, '..', '..', '..', 'pg'));
    if (process.platform === 'win32') {
      const localAppData =
        process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local');
      dirs.push(join(localAppData, 'kayan-tools', 'pgsql', 'bin'));
      // Production PostgreSQL lives under ProgramData so standard Windows
      // users can run the backup/restore screens without a separate install.
      const programData = process.env.ProgramData ?? process.env.PROGRAMDATA;
      if (programData) {
        dirs.push(join(programData, 'KAYAN-ERP', 'pgsql', 'bin'));
      }
    }
    return dirs;
  }

  private platformToolDirs(): string[] {
    const dirs: string[] = [];
    if (process.platform === 'win32') {
      for (const root of [
        'C:\\Program Files\\PostgreSQL',
        'C:\\Program Files (x86)\\PostgreSQL',
      ]) {
        if (!existsSync(root)) continue;
        try {
          for (const entry of readdirSync(root)) {
            dirs.push(join(root, entry, 'bin'));
          }
        } catch {
          /* unreadable folder: simply not a candidate */
        }
      }
    } else if (process.platform === 'darwin') {
      dirs.push(
        '/Applications/Postgres.app/Contents/Versions/latest/bin',
        '/Library/PostgreSQL/16/bin',
        '/Library/PostgreSQL/15/bin',
        '/opt/homebrew/opt/postgresql@16/bin',
        '/usr/local/opt/postgresql@16/bin',
      );
    } else {
      dirs.push(
        '/usr/lib/postgresql/16/bin',
        '/usr/lib/postgresql/15/bin',
        '/usr/lib/postgresql/14/bin',
        '/usr/bin',
      );
    }
    return dirs;
  }

  /// ──────────────────────────────────────────────────────────── backups

  /**
   * Takes a full backup. The file is written to the backup directory and
   * checked before anyone is told it worked: a truncated dump that "succeeded"
   * is worse than no dump at all.
   */
  async createFull(
    userId: string | null,
    // The reset begins maintenance mode itself, then takes this safety copy.
    // Without this flag the copy was always refused ("maintenance mode") and
    // the reset silently fell back to the weaker company JSON backup.
    options: { duringMaintenance?: boolean } = {},
  ): Promise<{ file: FullBackupFile; durationMs: number }> {
    if (this.restoreInProgress || (this.maintenance.isActive && !options.duringMaintenance)) {
      throw new ServiceUnavailableException({ code: 'FULL_BACKUP_CREATE_FULL_E048', message: 'A restore is running or the database is in maintenance mode. The backup was not started.' });
    }
    // Claim before the first await so a restore in this service instance cannot begin
    // while pg_dump is reading the database. Multiple backups may coexist.
    this.activeBackups++;
    try {
      return await this.dump('full', userId);
    } finally {
      this.activeBackups--;
    }
  }

  /** Reject a requested complete backup without reporting a database dump as
   * success. Preserve prior archives and record the failed request when the
   * database is reachable. This never produces or purges an archive. */
  async rejectFullBackup(userId: string, companyId: string | null): Promise<never> {
    const detail = 'هذا المسار ينشئ نسخة قاعدة البيانات وحدها ولا يحمل الملفات ولا الترخيص، فلم تُنشأ نسخة كاملة. بياناتك لم تتأثر. للحفظ الكامل استخدم «إنشاء نسخة كاملة للنظام»، ولقاعدة البيانات وحدها استخدم «إنشاء أرشيف على الخادم».';
    try {
      await this.prisma.backupRun.create({ data: {
        companyId,
        createdBy: userId,
        kind: 'FULL',
        fileName: '-',
        sizeBytes: BigInt(0),
        status: 'FAILED',
        message: detail,
      } });
    } catch {
      // Do not claim a persisted failure record if the database is unavailable.
      this.logger.error('Could not record the rejected complete-backup request.');
      throw new ServiceUnavailableException({
        code: 'FULL_BACKUP_FAILURE_NOT_RECORDED',
        detail: 'لم تُنشأ نسخة كاملة، وتعذّر تسجيل المحاولة. بياناتك لم تتأثر. للحفظ الكامل استخدم «إنشاء نسخة كاملة للنظام»، وتواصل مع الدعم إن تكرر الخطأ.',
      });
    }
    throw new ServiceUnavailableException({ code: 'FULL_BACKUP_INCOMPLETE', detail });
  }

  /// The automatic safety copy taken just before a restore replaces anything.
  async createSafety(): Promise<FullBackupFile> {
    return (await this.dump('safety', null)).file;
  }

  private async dump(
    kind: 'full' | 'safety',
    userId: string | null,
  ): Promise<{ file: FullBackupFile; durationMs: number }> {
    const tools = this.requireTools();
    const dir = await this.ensureBackupDir();
    this.requireDatabase();
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
    const name = `kayan-${kind}-${stamp}-${randomUUID()}.dump`;
    const path = join(dir, name);
    const partial = `${path}.partial`;

    const started = Date.now();
    let reserved = false;
    let file: FullBackupFile;
    try {
      // The private staging name cannot collide with a backup already in
      // progress. Incomplete archives do not appear in the backup list.
      const handle = await open(partial, 'wx', 0o600);
      reserved = true;
      await handle.close();
      await run(tools.pgDump as string, [
        '--format=custom',
        `--exclude-schema=${RESTORE_CONTROL_SCHEMA}`,
        '--no-owner',
        '--no-privileges',
        // Never prompt: a service has no console to answer on, and a tool
        // waiting for a password looks exactly like a backup that hangs
        // forever. Failing fast with the real reason beats both.
        '--no-password',
        `--file=${partial}`,
        // The database itself comes from the environment, never from a
        // parameter a caller could point at someone else's books.
        ...this.connectionArgs(),
      ]);
      file = await this.validateAndDescribe(partial, name, kind);
      // Read both the table of contents and the archive data before publishing.
      // This is not a complete restore rehearsal or a backup of external files.
      await this.verifyUploaded(name, tools.pgRestore as string, partial);
      // Flush archive bytes before publication. This narrows, but does not
      // eliminate, crash risk: the directory entry and external files are not
      // covered by this sync, and hardware/filesystem guarantees vary.
      await this.syncArchive(partial);
      // Hard-linking within the same directory is atomic and fails if a
      // completed backup already occupies the destination. Never replace it.
      await link(partial, path);
    } catch (error) {
      // Only remove the staging file if this operation created it; in
      // particular, a collision must not delete another process's file.
      if (reserved) await unlink(partial).catch(() => {});
      // Tool stderr and exception messages may contain connection data or
      // customer values. Keep only a bounded diagnostic category.
      this.logger.error(`pg_dump failed (${safeBackupFailure(error)}).`);
      throw new ServiceUnavailableException({ code: 'FULL_BACKUP_DUMP_E049', message: 'The backup could not be created. The database tools on this machine ' +
          'reported a problem; the details are in the server log. ' +
          'Nothing was changed.' });
    }

    // The completed name now points to the validated archive. A cleanup
    // failure leaves only an unlisted staging link, not a partial backup.
    await unlink(partial).catch(() => {
      this.logger.warn('A completed backup has an unremoved staging link.');
    });

    if (userId) {
      await this.audit.record({
        action: 'BACKUP',
        entity: 'backup_database_archive',
        entityId: name,
        after: { name, sizeBytes: file.sizeBytes, kind, fullBackup: false, includesExternalFiles: false, includesLicence: false },
        userId,
      });
    }

    return { file, durationMs: Date.now() - started };
  }

  private async syncArchive(path: string): Promise<void> {
    const handle = await open(path, 'r+');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  }

  async list(): Promise<FullBackupFile[]> {
    const files: FullBackupFile[] = [];
    const seen = new Set<string>();
    for (const dir of this.backupDirs()) {
      if (!existsSync(dir)) continue;

      let entries: string[];
      try {
        entries = await readdir(dir);
      } catch (error) {
        // A folder the program cannot read is a machine problem with a name.
        throw new ServiceUnavailableException({ code: 'FULL_BACKUP_LIST_E050', message: `The backup folder "${dir}" could not be read ` +
            `(${safeBackupFailure(error)}).`, params: { reason: safeBackupFailure(error) } });
      }

      for (const name of entries) {
        if (!name.endsWith('.dump') || seen.has(name)) continue;
        seen.add(name);
        const path = join(dir, name);
        try {
          const info = await stat(path);
          if (!info.isFile()) continue;
          files.push({
            name,
            sizeBytes: info.size,
            createdAt: info.mtime.toISOString(),
            kind: name.includes('-safety-') ? 'safety' : 'full',
          });
        } catch {
          /* vanished between listing and stat: skip */
        }
      }
    }
    return files.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  }

  async read(name: string): Promise<{ data: Buffer; name: string }> {
    const path = this.safePath(name);
    if (!existsSync(path)) {
      throw new NotFoundException({ code: 'FULL_BACKUP_FILE_MISSING', message: `No backup file named "${name}" on this server` });
    }
    try {
      return { data: await readFile(path), name };
    } catch (error) {
      throw new ServiceUnavailableException({ code: 'FULL_BACKUP_READ_E051', message: `The backup file "${name}" could not be read ` +
          `(${safeBackupFailure(error)}). The database was not changed.`, params: { name: name, reason: safeBackupFailure(error) } });
    }
  }

  /**
   * Checks the header, table of contents, and reads archive content through
   * pg_restore without connecting to PostgreSQL or writing SQL to disk.
   * This is not a full restore or a backup of external files and licence state.
   */
  async verify(name: string): Promise<BackupVerification> {
    const tools = this.requireTools();
    const path = this.safePath(name);
    const info = await stat(path).catch(() => null);
    if (!info || !info.isFile() || info.size === 0) {
      throw new NotFoundException({ code: 'FULL_BACKUP_FILE_MISSING', message: `The backup file "${name}" is not on this server, or it is empty.` });
    }

    const head = Buffer.alloc(5);
    let handle;
    try {
      handle = await open(path, 'r');
      await handle.read(head, 0, 5, 0);
    } catch (error) {
      throw new ServiceUnavailableException({ code: 'FULL_BACKUP_VERIFY_E052', message: `The backup file "${name}" could not be read back for checking ` +
          `(${safeBackupFailure(error)}). Nothing was changed.`, params: { name: name, reason: safeBackupFailure(error) } });
    } finally {
      await handle?.close();
    }
    if (!head.equals(CUSTOM_MAGIC)) {
      throw new ServiceUnavailableException({ code: 'FULL_BACKUP_VERIFY_E053', message: `The backup file "${name}" is not a PostgreSQL archive. ` +
          'Nothing was changed.', params: { name: name } });
    }

    let listing: string;
    try {
      listing = await runCapture(
        tools.pgRestore as string,
        ['--list', path],
        120_000,
      );
    } catch (error) {
      throw new ServiceUnavailableException({ code: 'FULL_BACKUP_VERIFY_E054', message: `The backup file "${name}" could not be read by pg_restore ` +
          `(${safeBackupFailure(error)}). It may be damaged, or written by a ` +
          'newer PostgreSQL than this machine has. Nothing was changed.', params: { name: name } });
    }

    // One line per object in the archive, plus a handful of comment lines a
    // reader can skip. Comments are counted out so an empty archive cannot
    // pass as a real one. Tables and constraints are read too: they are the
    // promise the restore rehearsal is checked against.
    const toc = tocCounts(listing);

    if (toc.entries === 0) {
      throw new ServiceUnavailableException({ code: 'FULL_BACKUP_VERIFY_E055', message: `The backup file "${name}" holds no database objects. ` +
          'Nothing was changed.', params: { name: name } });
    }

    try {
      await this.readArchiveContent(tools.pgRestore as string, path);
    } catch {
      throw new ServiceUnavailableException({ code: 'FULL_BACKUP_VERIFY_E056', message: `The backup file "${name}" contains data that pg_restore could not read. Nothing was changed.`, params: { name: name } });
    }

    return {
      name,
      sizeBytes: info.size,
      entries: toc.entries,
      tables: toc.tables,
      constraints: toc.constraints,
      archiveContentReadable: true,
      fullRestoreRehearsed: false,
      includesExternalFiles: false,
      includesLicence: false,
      fullBackup: false,
      verifiedAt: new Date().toISOString(),
      tool: tools.pgRestore as string,
    };
  }

  /// The same check, for bytes that were uploaded rather than read from disk.
  private async verifyUploaded(
    label: string,
    pgRestore: string,
    stagingPath: string,
  ): Promise<{ entries: number; tables: number; constraints: number }> {
    let listing: string;
    try {
      listing = await runCapture(pgRestore, ['--list', stagingPath], 120_000);
    } catch (error) {
      throw new BadRequestException({ code: 'FULL_BACKUP_UNREADABLE', message: `The file "${label}" is not a PostgreSQL archive pg_restore can read ` +
          `(${safeBackupFailure(error)}). It may be damaged, or made by a ` +
          'different PostgreSQL version. The current data was not touched.' });
    }
    const toc = tocCounts(listing);
    if (toc.entries === 0) {
      throw new BadRequestException({ code: 'FULL_BACKUP_UNREADABLE', message: `The file "${label}" holds no database objects, so it cannot be ` +
          'restored. The current data was not touched.' });
    }
    try {
      await this.readArchiveContent(pgRestore, stagingPath);
    } catch {
      throw new BadRequestException({ code: 'FULL_BACKUP_UNREADABLE', message: 'The backup archive contains data that pg_restore could not read. The current database was not changed.' });
    }
    return toc;
  }

  /** Discard SQL at the OS null device: never persist or log customer rows. */
  private async readArchiveContent(pgRestore: string, archive: string): Promise<void> {
    const nullDevice = process.platform === 'win32' ? 'NUL' : '/dev/null';
    await runCapture(pgRestore, ['--file', nullDevice, archive], 600_000);
  }

  /**
   * Deletion is allowed only when it cannot destroy the last way back.
   *
   * The blanket "deletion is paused" refusal this replaced existed because no
   * verified restore path existed yet. Restores are now rehearsed in an
   * isolated database and recovered from a protective copy on failure, so the
   * protection becomes the real rules instead of a wall:
   *   1. never while a restore is running (the file may be in use);
   *   2. never the safety copy an unresolved interrupted restore still needs;
   *   3. never the very last backup on the server — there must always be a
   *      way back. Deleting old backups while newer ones remain is the point
   *      of the feature.
   */
  async assertDeletionSafe(name: string): Promise<void> {
    await this.assertNoRestoreRunning(name);
    const files = await this.list();
    const remaining = files.filter((file) => file.name !== name);
    if (remaining.length === 0) {
      throw new ConflictException({
        code: 'BACKUP_DELETE_LAST',
        detail:
          'This is the last backup on the server. Deleting it would leave no ' +
          'way back, so it stays until another backup exists.',
      });
    }
  }

  /** The in-use half of the deletion rules, for retention that keeps copies. */
  async assertNoRestoreRunning(name?: string): Promise<void> {
    if (this.restoreInProgress || this.maintenance.isActive) {
      throw new ConflictException({
        code: 'BACKUP_DELETE_IN_USE',
        detail: 'A restore is running, so no backup may be deleted right now.',
      });
    }
    const journal = await new RestoreJournalStore(backupDirectory()).read();
    if (name && journal?.safetyBackup && journal.safetyBackup === name) {
      throw new ConflictException({
        code: 'BACKUP_DELETE_IN_USE',
        detail:
          'This file is the protective copy an interrupted restore still ' +
          'needs. Resolve the recovery first (see the recovery status).',
      });
    }
  }

  async remove(name: string, userId: string | null): Promise<void> {
    const path = this.safePath(name);
    if (!existsSync(path)) {
      throw new NotFoundException({ code: 'FULL_BACKUP_FILE_MISSING', message: `No backup file named "${name}" on this server` });
    }
    await this.assertDeletionSafe(name);
    try {
      await unlink(path);
    } catch (error) {
      throw new ServiceUnavailableException({ code: 'FULL_BACKUP_REMOVE_E057', message: `The backup file "${name}" could not be deleted ` +
          `(${safeBackupFailure(error)}). Nothing else was changed.`, params: { name: name, reason: safeBackupFailure(error) } });
    }
    await this.audit.record({
      action: 'DELETE',
      entity: 'backup_full',
      entityId: name,
      before: { name },
      userId,
    });
  }

  /// ───────────────────────────────────────────────────────────── restore

  /**
   * Puts a full backup back. Read the class comment for the dance this does
   * before production data is touched — every step of it is deliberate.
   */
  async restore(options: RestoreOptions, userId: string, authority?: AuthUser) {
    if (!options.confirm) {
      throw new BadRequestException({ code: 'FULL_RESTORE_CONFIRM', message: 'A full restore replaces the whole database. Send confirm=true to say you understand that.' });
    }
    if (this.maintenance.isActive || this.restoreInProgress) {
      throw new ServiceUnavailableException({ code: 'FULL_BACKUP_RESTORE_E058', message: 'A restore is already running or the database is in maintenance mode.' });
    }
    if (this.activeBackups > 0) {
      throw new ServiceUnavailableException({ code: 'FULL_BACKUP_RESTORE_E059', message: 'A backup is running. The restore was not started.' });
    }
    if (!options.uploaded?.buffer?.length && !options.fileName) {
      throw new BadRequestException({ code: 'FULL_RESTORE_CHOOSE_FILE', message: 'Choose a backup file to restore: either upload one or name one on this server.' });
    }
    // Claim synchronously, before the first await: another request in this
    // process must not clear this restore's maintenance flag or staging file.
    this.restoreInProgress = true;
    let lock: Awaited<ReturnType<typeof acquireRestoreLock>> | null = null;
    try {
      lock = await this.holdAdvisoryLock();
      if (authority) await assertRestoreAuthority(this.prisma, authority, true);
      let journal;
      try {
        journal = await new RestoreJournalStore(backupDirectory()).read();
      } catch {
        this.maintenance.begin('The system restore journal cannot be verified. Maintenance remains active.');
        throw new ServiceUnavailableException({ code: 'FULL_BACKUP_RESTORE_E060', message: 'The restore journal cannot be verified. Investigate before restoring.' });
      }
      if (isUnfinished(journal)) {
        this.maintenance.begin('A system restore requires recovery. Maintenance remains active.');
        throw new ServiceUnavailableException({ code: 'FULL_BACKUP_RESTORE_E061', message: 'An interrupted system restore must be recovered before restoring a database archive.' });
      }
      return await this.performRestore(options, userId);
    } finally {
      await lock?.end().catch(() => {});
      this.restoreInProgress = false;
    }
  }

  private async holdAdvisoryLock() {
    return acquireRestoreLock();
  }

  private async performRestore(options: RestoreOptions, userId: string) {
    // 1. The file itself, before anything else happens.
    let buffer: Buffer;
    let label: string;
    if (options.uploaded?.buffer?.length) {
      buffer = options.uploaded.buffer;
      label = options.uploaded.originalName || 'uploaded file';
    } else if (options.fileName) {
      const read = await this.read(options.fileName);
      buffer = read.data;
      label = read.name;
    } else {
      throw new BadRequestException({ code: 'FULL_RESTORE_CHOOSE_FILE', message: 'Choose a backup file to restore: either upload one or name one on this server.' });
    }
    this.assertCustomDump(buffer, label);

    // Validate the tool connection before creating a scratch database or
    // touching the primary. This rejects libpq-only target overrides.
    this.requireDatabase();
    try {
      pgBackupConnectionEnv(process.env.DATABASE_URL as string);
    } catch {
      throw new ServiceUnavailableException({ code: 'FULL_BACKUP_PERFORM_RESTORE_E062', message: 'The backup tool connection settings cannot be verified. The current database was not changed.' });
    }

    // Only now are the tools needed — a bad request is a bad request even on
    // a machine without PostgreSQL tools.
    const tools = this.requireTools();

    const dir = await this.ensureBackupDir();
    const staging = join(dir, `.restore-staging-${randomUUID()}.dump`);
    try {
      await writeFile(staging, buffer, { flag: 'wx', mode: 0o600 });
    } catch (error) {
      throw new ServiceUnavailableException({ code: 'FULL_BACKUP_PERFORM_RESTORE_E063', message: `The upload could not be written to "${dir}" ` +
          `(${safeBackupFailure(error)}). Set KAYAN_BACKUP_DIR to a folder ` +
          'this program may write to, then try again.', params: { reason: safeBackupFailure(error) } });
    }

    // Once production is touched, never release maintenance until either the
    // restore and licence reconciliation, or verified recovery, completes.
    let maintenanceOwned = false;
    let safeToReleaseMaintenance = false;
    const journals = new RestoreJournalStore(backupDirectory());
    let dumpJournal: RestoreJournal | null = null;
    try {
      // 1b. Read the archive's table of contents. This is what catches a
      //     truncated download or a file from a foreign database before any
      //     database is involved at all.
      const toc = await this.verifyUploaded(
        label,
        tools.pgRestore as string,
        staging,
      );
      this.logger.log(`Uploaded backup lists ${toc.entries} objects`);

      // 2. Rehearse in a new database. If CREATE fails, never continue to the
      // primary: an archive listing alone cannot establish a usable restore.
      const scratchName = `kayan_restore_check_${randomUUID().replace(/-/g, '')}`;
      let rehearsed = false;
      try {
        await this.scratchCreate(scratchName);
        this.canCreateDatabase = true;
      } catch (error) {
        this.canCreateDatabase = false;
        this.lastCreateDatabaseFailure = safeBackupFailure(error);
        this.logger.warn('A restore could not be rehearsed in a scratch database.');
        throw new ServiceUnavailableException({ code: 'FULL_BACKUP_PERFORM_RESTORE_E064', message: 'The restore rehearsal database could not be created. The current database was not changed.' });
      }

      if (this.canCreateDatabase) {
        this.logger.log(`Restoring into scratch database ${scratchName} first`);
        let rehearsalFailure: unknown;
        let rehearsalFailed = false;
        try {
          await run(
            tools.pgRestore as string,
            [
              '--exit-on-error',
              '--no-owner',
              '--no-privileges',
              '--no-password',
              `--dbname=${scratchName}`,
              staging,
            ],
            600_000,
            await this.rehearsalEnv(),
          );
          // The rehearsal database must actually hold the shape the archive
          // promised — the tables and the constraints. An archive that
          // "restored" into an empty database is not a restore.
          const shape = await this.rehearsalShape(scratchName, {
            tables: toc.tables ?? 0,
            constraints: toc.constraints ?? 0,
          });
          this.logger.log(`Rehearsal shape: ${shape.detail}`);
          if (!shape.ok) {
            throw new BackupToolFailure(shape.detail);
          }
          rehearsed = true;
        } catch (error) {
          rehearsalFailed = true;
          rehearsalFailure = error;
        }
        try {
          await this.scratchDrop(scratchName);
        } catch {
          // An unremoved rehearsal database means isolation and cleanup have
          // not been verified. Never proceed to the live database in that
          // state, even when pg_restore itself appeared to succeed.
          this.logger.error('Restore rehearsal cleanup failed; the current database was not changed.');
          throw new ServiceUnavailableException({ code: 'FULL_BACKUP_PERFORM_RESTORE_E065', message: 'The restore rehearsal database could not be removed. The current database was not changed.' });
        }
        if (rehearsalFailed) {
          throw new BadRequestException({ code: 'FULL_BACKUP_UNREADABLE', message: 'This file did not restore cleanly into a test database, so the ' +
              'current data was not touched. It may be damaged, or made by a ' +
              `different PostgreSQL version. Diagnostic: ${safeBackupFailure(rehearsalFailure)}.` });
        }
      }

      // Another operation may have entered maintenance while this archive was
      // being rehearsed. Never replace its maintenance ownership or database.
      if (this.maintenance.isActive) {
        throw new ConflictException({ code: 'FULL_RESTORE_BUSY', message: 'Another maintenance operation started during restore rehearsal. The database was not changed.' });
      }
      // Block new HTTP requests and drain admitted handlers before the safety snapshot.
      this.maintenance.begin(
        `Restoring database from ${label}. The system will be back shortly.`,
      );
      maintenanceOwned = true;
      safeToReleaseMaintenance = true; // production has not yet been changed
      await this.maintenance.waitForBusinessRequests();
      const safety = await this.createSafety();
      this.logger.log(`Safety backup taken: ${safety.name}`);

      // Persist BEFORE touching the live schema. All other API processes read
      // this journal while admitting business work, including after a crash.
      dumpJournal = await journals.write({
        kind: 'dump', id: randomUUID(), phase: 'safety-taken', source: label,
        databaseFingerprint: databaseFingerprint(),
        startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
        sourceManifest: { createdAt: null, appVersion: null, companies: null, files: null },
        safetyBackup: safety.name, previousUploads: null, stagingDir: null,
        detail: null, checks: [],
      });

      // Once destruction starts, only a verified restore or recovery may
      // release the maintenance switch.
      safeToReleaseMaintenance = false;
      await this.state?.start(dumpJournal);
      dumpJournal = await journals.advance(dumpJournal, 'db-replacing');
      let restored = false;
      try {
        await this.cleanDatabaseSchema();
        await runLiveRestore(tools.pgRestore as string, [
          '--exit-on-error',
          '--no-owner',
          '--no-privileges',
          '--no-password',
          ...this.connectionArgs(),
          staging,
        ]);
        restored = true;
        dumpJournal = await journals.advance(dumpJournal, 'db-restored');
      } catch (error) {
        this.logger.error(`pg_restore failed (${safeBackupFailure(error)}).`);
        // The database may be half-replaced. Put the safety copy back.
        dumpJournal = await journals.advance(dumpJournal, 'rolling-back');
        await this.recoverFrom(safety.name, tools.pgRestore as string);
        dumpJournal = await journals.advance(dumpJournal, 'rolled-back');
        await this.state?.finish(dumpJournal.id);
        await journals.clear();
        safeToReleaseMaintenance = true;
        throw new ServiceUnavailableException({ code: 'FULL_BACKUP_PERFORM_RESTORE_E066', message: 'The restore failed part way through. The safety backup taken just ' +
            `before (${safety.name}) was restored back automatically. ` +
            `Diagnostic: ${safeBackupFailure(error)}.`, params: { safety: safety.name } });
      }

      // 5. Does the database answer like a database?
      if (restored) {
        const check = await this.postRestoreCheck();
        if (!check.ok) {
          this.logger.error('Post-restore validation failed.');
          dumpJournal = await journals.advance(dumpJournal, 'rolling-back');
          await this.recoverFrom(safety.name, tools.pgRestore as string);
          dumpJournal = await journals.advance(dumpJournal, 'rolled-back');
          await this.state?.finish(dumpJournal.id);
          await journals.clear();
          safeToReleaseMaintenance = true;
          throw new ServiceUnavailableException({ code: 'FULL_BACKUP_PERFORM_RESTORE_E067', message: 'The restore finished but the data did not pass the checks that ' +
              'follow one. The safety backup was restored back automatically.' });
        }
      }

      // 6. Access repair can commit per company and fail part-way through.
      // Never report success or reopen business requests with an unknown mix
      // of access policies. The durable journal and shared restore ownership
      // also keep other processes closed until repair or recovery succeeds.
      let accessRepair: unknown;
      try {
        // A full archive includes old refresh-token rows. Remove them before
        // reopening: otherwise an old access/refresh credential can revive.
        await this.execSql('DELETE FROM refresh_tokens');
        accessRepair = await this.reconcileRestoredCompanies();
      } catch (repairError) {
        this.logger.error(`Post-restore access repair failed (${safeBackupFailure(repairError)}).`);
        this.maintenance.begin(
          'ATTENTION: post-restore access repair failed. Do not enter data; check the safety backup and repair access.',
        );
        // Best-effort only: the restored database may not accept an audit row.
        // Failure to audit must never release maintenance or mask the error.
        try {
          await this.audit.record({
            action: 'RESTORE_ACCESS_REPAIR_FAILED',
            entity: 'backup_full',
            after: { safetyBackup: safety.name },
            userId,
          });
        } catch {
          this.logger.error('Could not record post-restore access repair failure.');
        }
        throw new ServiceUnavailableException({ code: 'FULL_BACKUP_PERFORM_RESTORE_E068', message: 'تعذر إصلاح الصلاحيات بعد الاستعادة. يبقى النظام في وضع الصيانة. / Access repair failed after restore; maintenance remains active.' });
      }

      // The archive is a snapshot: its licence rows are as old as the file.
      // The protected watermarks remember the latest term and seat limit, so
      // a restore is repaired after it lands instead of quietly shrinking the
      // licence the customer paid for (or handing seats back).
      try {
        await this.licensing.reconcile();
      } catch {
        this.logger.error('The licence could not be reconciled after the restore. Maintenance remains active.');
        throw new ServiceUnavailableException({ code: 'FULL_BACKUP_PERFORM_RESTORE_E069', message: 'Licence reconciliation after restore failed. Maintenance remains active; do not enter data.' });
      }
      // A successful DB-only restoration must not be recorded as complete
      // before licence reconciliation, or silently succeed if audit fails.
      // Required audit is not a cross-resource transaction; the durable journal
      // keeps all cooperating API processes closed if that audit fails.
      try {
        const actorExists = userId
          ? (await this.prisma.user.count({ where: { id: userId } })) > 0
          : false;
        await this.audit.recordRequired({
          action: 'RESTORE_DATABASE_ARCHIVE',
          entity: 'backup_database_archive',
          entityId: label,
          after: {
            source: label,
            safetyBackup: safety.name,
            rehearsedInScratchDatabase: rehearsed,
            postRestoreCheck: 'passed',
            accessReconciled: accessRepair,
            fullRestore: false,
            actorId: userId,
          },
          userId: actorExists ? userId : null,
        }, this.prisma);
      } catch {
        this.logger.error('Database archive restore audit failed. Maintenance remains active.');
        throw new ServiceUnavailableException({ code: 'FULL_BACKUP_PERFORM_RESTORE_E070', message: 'تعذر تسجيل تدقيق الاستعادة؛ يبقى النظام في وضع الصيانة. / Restore audit failed; maintenance remains active.' });
      }
      await journals.advance(dumpJournal, 'committed');
      await this.state?.finish(dumpJournal.id);
      await journals.clear();
      safeToReleaseMaintenance = true;

      return {
        restored: true,
        source: label,
        safetyBackup: safety.name,
        checked: true,
        rehearsed,
        // This endpoint restores PostgreSQL only. External files are not
        // included, and the machine-bound licence state is reconciled rather
        // than restored from the archive.
        fullRestore: false,
        includesExternalFiles: false,
        includesLicence: false,
        licenceReconciled: true,
      };
    } finally {
      await unlink(staging).catch(() => {});
      if (maintenanceOwned && safeToReleaseMaintenance) this.maintenance.end();
    }
  }

  /** Called only while the shared restore ownership/barrier is held. */
  async recoverDumpJournal(journal: RestoreJournal): Promise<void> {
    if (journal.databaseFingerprint && journal.databaseFingerprint !== databaseFingerprint()) {
      throw new ServiceUnavailableException({ code: 'FULL_BACKUP_RECOVER_DUMP_JOURNAL_E071', message: 'The recovery journal belongs to a different database. No data was changed.' });
    }
    if (journal.kind !== 'dump' || !journal.safetyBackup) {
      throw new ServiceUnavailableException({ code: 'FULL_BACKUP_RECOVER_DUMP_JOURNAL_E072', message: 'The DUMP recovery journal has no safety backup.' });
    }
    const tools = this.requireTools();
    const journals = new RestoreJournalStore(backupDirectory());
    this.maintenance.begin('Recovering an interrupted database archive restore.');
    await this.maintenance.waitForBusinessRequests();
    // Verify the safety file before the first destructive statement.
    await this.verify(journal.safetyBackup);
    await journals.advance(journal, 'rolling-back');
    await this.state?.start(journal);
    await this.recoverFrom(journal.safetyBackup, tools.pgRestore as string);
    // A restarted API deliberately deferred database-writing initialization
    // while this journal was pending. Initialize through the normal licence
    // API now that the safety database is back, before declaring recovery safe.
    await this.reconcileAfterRecovery();
    await this.audit.recordRequired({
      action: 'RECOVER_DATABASE_ARCHIVE', entity: 'backup_database_archive',
      entityId: journal.id, after: { safetyBackup: journal.safetyBackup, checked: true }, userId: null,
    }, this.prisma);
    await journals.advance(journal, 'rolled-back');
    await this.state?.finish(journal.id);
    await journals.clear();
    this.maintenance.end();
  }

  async reconcileAfterRecovery(): Promise<void> {
    await this.licensing.status();
    await this.licensing.reconcile();
  }

  /**
   * Runs the shared post-restore access repair for every company the
   * archive brought back (a full archive can hold more than one).
   */
  private async reconcileRestoredCompanies(): Promise<{
    companies: number;
    grantsAdded: number;
    superAdminPromoted: string[];
  }> {
    const companies = await this.prisma.company.findMany({
      where: { deletedAt: null },
      select: { id: true },
    });
    let grantsAdded = 0;
    const superAdminPromoted: string[] = [];
    for (const company of companies) {
      const repaired = await this.prisma.$transaction((tx) =>
        reconcileRestoredAccess(tx, company.id),
      );
      grantsAdded += repaired.grantsAdded;
      if (repaired.superAdminPromoted) {
        superAdminPromoted.push(repaired.superAdminPromoted);
      }
    }
    return { companies: companies.length, grantsAdded, superAdminPromoted };
  }

  /**
   * Puts the safety copy back after a failed restore. If this also fails, the
   * program stays in maintenance mode — a database nobody can trust must not
   * pretend to be open for business.
   */
  private async recoverFrom(name: string, pgRestore: string): Promise<void> {
    this.logger.warn(`Recovering from safety backup ${name}`);
    try {
      const path = this.safePath(name);
      await this.cleanDatabaseSchema();
      await runLiveRestore(pgRestore, [
        '--exit-on-error',
        '--no-owner',
        '--no-privileges',
        '--no-password',
        ...this.connectionArgs(),
        path,
      ]);
      const check = await this.postRestoreCheck();
      if (!check.ok) throw new Error('Recovery validation failed');
      // The safety archive also contains session rows. Do not revive them
      // when recovery returns the database to service.
      await this.execSql('DELETE FROM refresh_tokens');
      await this.licensing.reconcile();
    } catch (error) {
      this.maintenance.begin(
        'ATTENTION: a database restore failed and the automatic recovery ' +
          `from ${name} also failed. Do not enter data. ` +
          'Restore manually from the backup files in the backup folder.',
      );
      this.logger.error(`Recovery from safety backup failed (${safeBackupFailure(error)}).`);
      throw new ServiceUnavailableException({ code: 'FULL_BACKUP_RECOVER_FROM_E073', message: `The restore and automatic recovery both failed. Maintenance remains active. Restore manually from ${name}.`, params: { name: name } });
    }
  }

  /**
   * The checks that decide whether a restored database is a working one:
   * the core tables exist, the company rows are readable, and the journal
   * still balances the way double-entry requires.
   */
  private async postRestoreCheck(): Promise<{ ok: boolean; detail: string }> {
    try {
      // The restore swapped table contents under the connection; reconnect so
      // nothing stale is carried into the checks.
      await this.prisma.$disconnect();
      await this.prisma.$connect();

      const companies = await this.prisma.company.count();
      const accounts = await this.prisma.account.count();
      const users = await this.prisma.user.count();

      const imbalance = await this.prisma.$queryRaw<
        Array<{ entry_id: string }>
      >`
        SELECT e.id AS entry_id
        FROM journal_entries e
        JOIN journal_lines l ON l."journalEntryId" = e.id
        GROUP BY e.id, e."totalDebit", e."totalCredit"
        HAVING ROUND(SUM(l.debit), 4) <> ROUND(e."totalDebit", 4)
           OR ROUND(SUM(l.credit), 4) <> ROUND(e."totalCredit", 4)
        LIMIT 5`;

      if (imbalance.length > 0) {
        return {
          ok: false,
          detail: `${imbalance.length} journal entries do not match their line totals`,
        };
      }

      return {
        ok: true,
        detail: `${companies} companies, ${accounts} accounts, ${users} users`,
      };
    } catch (error) {
      return {
        ok: false,
        detail: `the database did not answer the checks (${safeBackupFailure(error)})`,
      };
    }
  }

  /// ───────────────────────────────────────────────────────────── helpers

  private requireTools(): { pgDump: string | null; pgRestore: string | null } {
    const tools = this.findTools();
    if (!tools.pgDump || !tools.pgRestore) {
      throw new ServiceUnavailableException({ code: 'FULL_BACKUP_REQUIRE_TOOLS_E074', message: 'This machine has no PostgreSQL backup tools (pg_dump / pg_restore), ' +
          'so full backups cannot be taken or restored here. ' +
          'Install the PostgreSQL client tools and try again.' });
    }
    return tools;
  }

  /**
   * The database address, read once and checked.
   *
   * A missing or unreadable `DATABASE_URL` used to surface as a `TypeError`
   * from `new URL(...)`, which the error filter could only report as
   * "Unexpected server error" — the single least helpful thing a backup
   * button can say. It is asked here, where the answer can name the problem.
   */
  private requireDatabase(): string {
    const raw = process.env.DATABASE_URL?.trim();
    if (!raw) {
      throw new ServiceUnavailableException({ code: 'FULL_BACKUP_REQUIRE_DATABASE_E075', message: 'This server has no DATABASE_URL, so it does not know which database ' +
          'to back up. Set DATABASE_URL and restart the server.' });
    }
    let name: string;
    try {
      const url = new URL(raw);
      name = decodeURI(url.pathname.replace(/^\//, ''));
    } catch {
      throw new ServiceUnavailableException({ code: 'FULL_BACKUP_REQUIRE_DATABASE_E076', message: 'The DATABASE_URL this server was started with cannot be read. Fix it and restart the server. Nothing was changed.' });
    }
    if (!name) {
      throw new ServiceUnavailableException({ code: 'FULL_BACKUP_REQUIRE_DATABASE_E077', message: 'The database address names no database. Nothing was changed.' });
    }
    // libpq interprets these as connection strings rather than database names.
    if (name.includes('=') || /^postgres(?:ql)?:\/\//i.test(name)) {
      throw new ServiceUnavailableException({ code: 'FULL_BACKUP_REQUIRE_DATABASE_E078', message: 'The database name is ambiguous for backup tools. Nothing was changed.' });
    }
    return name;
  }

  public backupDir(): string {
    const chosen = process.env.KAYAN_BACKUP_DIR?.trim();
    if (chosen) return chosen;
    // On Windows the working directory of the installed backend is either
    // the service's System32 or the program folder under Program Files —
    // neither is a place a backup can reliably be written or found again.
    // The installer's own data root under ProgramData (the same root that
    // holds the bundled PostgreSQL) is writable by the service account and
    // survives reinstalling the program.
    if (process.platform === 'win32') {
      const programData = process.env.ProgramData ?? process.env.PROGRAMDATA;
      if (programData) return join(programData, 'KAYAN-ERP', 'backups');
    }
    return join(process.cwd(), 'backups');
  }

  /// Every folder a backup may legitimately sit in: the current one first,
  /// then the legacy working-directory folder older builds wrote to, so a
  /// backup taken before this change stays listed, downloadable and
  /// restorable instead of vanishing from the screen.
  private backupDirs(): string[] {
    const dirs = [this.backupDir()];
    const legacy = join(process.cwd(), 'backups');
    if (resolve(legacy) !== resolve(dirs[0])) dirs.push(legacy);
    return dirs;
  }

  public async ensureBackupDir(): Promise<string> {
    const dir = this.backupDir();
    try {
      await mkdir(dir, { recursive: true });
    } catch (error) {
      // A folder the program cannot create (a read-only install directory,
      // a missing drive, a permission) is a machine problem with an obvious
      // fix worth naming - not a mystery "unexpected server error".
      this.logger.error(`Could not create the backup folder (${safeBackupFailure(error)}).`);
      throw new ServiceUnavailableException({ code: 'FULL_BACKUP_ENSURE_BACKUP_DIR_E079', message: `Backups cannot be written to "${dir}" on this machine ` +
          `(${safeBackupFailure(error)}). Set KAYAN_BACKUP_DIR to a folder ` +
          'this program may write to, then try again.', params: { reason: safeBackupFailure(error) } });
    }
    return dir;
  }

  /// A backup name can only be a simple file name inside a backup folder.
  /// Anything with a path separator in it is refused before it is joined.
  /// The first folder that actually holds the file wins, so backups written
  /// by older builds into the working directory remain reachable.
  private safePath(name: string): string {
    if (!NAME_PATTERN.test(name)) {
      throw new BadRequestException({ code: 'FULL_BACKUP_NAME_INVALID', message: 'That is not a backup file name. Choose one from the list.' });
    }
    for (const folder of this.backupDirs()) {
      const dir = resolve(folder);
      const path = resolve(dir, name);
      if (!path.startsWith(dir + sep)) {
        throw new BadRequestException({ code: 'FULL_BACKUP_NAME_INVALID', message: 'That file is outside the backup folder.' });
      }
      if (existsSync(path)) return path;
    }
    // Nothing found: answer with the primary folder so callers report the
    // file as missing from the place new backups are written to.
    return resolve(this.backupDir(), name);
  }

  private async validateAndDescribe(
    path: string,
    name: string,
    kind: 'full' | 'safety',
  ): Promise<FullBackupFile> {
    const info = await stat(path).catch(() => null);
    if (!info || info.size === 0) {
      throw new ServiceUnavailableException({ code: 'FULL_BACKUP_VALIDATE_AND_DESCRIBE_E080', message: 'The backup tool produced no file. The database was not changed.' });
    }
    const head = Buffer.alloc(5);
    let handle;
    try {
      handle = await open(path, 'r');
      await handle.read(head, 0, 5, 0);
    } catch (error) {
      throw new ServiceUnavailableException({ code: 'FULL_BACKUP_VERIFY_E052', message: `The backup file "${name}" could not be read back for checking ` +
          `(${safeBackupFailure(error)}). The database was not changed.`, params: { name: name, reason: safeBackupFailure(error) } });
    } finally {
      await handle?.close();
    }
    if (!head.equals(CUSTOM_MAGIC)) {
      await unlink(path).catch(() => {});
      throw new ServiceUnavailableException({ code: 'FULL_BACKUP_VALIDATE_AND_DESCRIBE_E082', message: 'The backup tool produced a file that is not a PostgreSQL archive. ' +
          'The file was discarded; the database was not changed.' });
    }
    return {
      name,
      sizeBytes: info.size,
      createdAt: info.mtime.toISOString(),
      kind,
    };
  }

  private assertCustomDump(buffer: Buffer, label: string): void {
    if (buffer.length === 0) {
      throw new BadRequestException({ code: 'FULL_BACKUP_EMPTY', message: 'The backup file is empty.' });
    }
    if (buffer.length > MAX_UPLOAD_BYTES) {
      throw new BadRequestException({ code: 'BACKUP_TOO_LARGE', message: 'The backup file is larger than 2 GB.' });
    }
    const isJson = buffer[0] === 0x7b /* '{' */ || label.toLowerCase().endsWith('.json');
    if (isJson) {
      throw new BadRequestException({ code: 'FULL_BACKUP_ASSERT_CUSTOM_DUMP_E083', message: `الملف "${label}" هو ملف نسخة احتياطية لبيانات الشركة بصيغة JSON، وليس ملف أرشيف PostgreSQL (.dump). ` +
          'لاستعادة ملف JSON، يرجى استخدام قسم "استعادة بيانات الشركة" (/api/v1/backup/restore).', params: { label: label } });
    }
    if (!buffer.subarray(0, 5).equals(CUSTOM_MAGIC)) {
      throw new BadRequestException({ code: 'FULL_BACKUP_ASSERT_CUSTOM_DUMP_E084', message: `الملف "${label}" ليس ملف أرشيف PostgreSQL صالحاً بصيغة Custom Format (.dump). ` +
          'يرجى اختيار ملف .dump صالح تم إنشاؤه عبر pg_dump.', params: { label: label } });
    }
  }

  /**
   * The connection for the command-line tools, as environment variables.
   * The password travels in the child's environment, never in its command
   * line where every user of the machine could read it.
   */
  private connectionArgs(): string[] {
    return [`--dbname=${this.requireDatabase()}`];
  }

  private async execSql(sql: string): Promise<void> {
    await this.prisma.$executeRawUnsafe(sql);
  }

  /// Scratch-database work: the limited-privilege restore-admin account when
  /// one is configured (see system/restore-admin.ts), otherwise the runtime
  /// account on development machines. Split into spy-able steps on purpose.
  private async scratchCreate(name: string): Promise<void> {
    if (scratchDatabaseActor()) {
      await createScratchDatabase(name);
      return;
    }
    await this.execSql(`CREATE DATABASE "${name}"`);
  }

  private async scratchDrop(name: string): Promise<void> {
    if (scratchDatabaseActor()) {
      await dropDatabaseIfExists(name);
      return;
    }
    await this.execSql(`DROP DATABASE IF EXISTS "${name}"`);
  }

  private async rehearsalEnv(): Promise<NodeJS.ProcessEnv> {
    return scratchToolEnv();
  }

  private async rehearsalShape(
    name: string,
    expected: { tables: number; constraints: number },
  ): Promise<{ tables: number; constraints: number; ok: boolean; detail: string }> {
    return verifyRestoredShape(name, expected);
  }

  private async cleanDatabaseSchema(): Promise<void> {
    try {
      await this.execSql('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;');
    } catch (error) {
      this.logger.error(`Could not drop public schema (${safeBackupFailure(error)}).`);
      throw error;
    }
  }
}


/// Environment for a child process that speaks to the same PostgreSQL the
/// program uses. Kept out of the command line on purpose.
function connectionEnv(): NodeJS.ProcessEnv {
  const raw = process.env.DATABASE_URL;
  return raw ? pgBackupConnectionEnv(raw) : {};
}

class BackupToolFailure extends Error {
  constructor(readonly diagnostic: string) {
    super(`database tool failed (${diagnostic})`);
  }
}

/// What the archive promises: one entry per object, plus the tables and the
/// constraints the restore rehearsal is checked against.
function tocCounts(listing: string): { entries: number; tables: number; constraints: number } {
  const lines = listing
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith(';'));
  return {
    entries: lines.length,
    tables: lines.filter(
      (line) => /\sTABLE\s/.test(line) && !/\sTABLE DATA\s/.test(line),
    ).length,
    constraints: lines.filter((line) => /\sCONSTRAINT\s/.test(line)).length,
  };
}

/** Keep diagnostics useful without exposing paths, connection values or data. */
function safeBackupFailure(error: unknown): string {
  if (error instanceof BackupToolFailure) return error.diagnostic;
  if (typeof error !== 'object' || error === null) return 'unclassified failure';
  const code = 'code' in error ? (error as {code?: unknown}).code : undefined;
  if (typeof code === 'number' && Number.isInteger(code) && code >= 0 && code <= 255) {
    return `tool exit ${code}`;
  }
  if (typeof code === 'string' && ['EACCES','EPERM','ENOENT','ENOSPC','ETIMEDOUT','ECONNREFUSED'].includes(code)) {
    return code;
  }
  return 'unclassified failure';
}

/// Runs a command without copying its stderr or arguments into exceptions.
function run(command: string, args: string[], timeout = 600_000, env?: NodeJS.ProcessEnv): Promise<string> {
  return runCapture(command, args, timeout, env);
}

function runLiveRestore(command: string, args: string[]): Promise<void> {
  return runRestoreTool({ command, args, timeout: 600_000, env: { ...process.env, ...connectionEnv() } });
}

function runCapture(
  command: string,
  args: string[],
  timeout: number,
  envOverride?: NodeJS.ProcessEnv,
): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    execFile(
      command,
      args,
      {
        timeout,
        maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, ...connectionEnv(), ...(envOverride ?? {}) },
      },
      (error, stdout) => {
        if (error) {
          const killed = (error as { killed?: boolean }).killed;
          const diagnostic = killed ? 'timeout' : safeBackupFailure(error);
          reject(new BackupToolFailure(diagnostic));
          return;
        }
        resolvePromise(String(stdout ?? ''));
      },
    );
  });
}

/// The leading version number of a "pg_dump (PostgreSQL) 17.7" line or of a
/// "17.7" server version string.
function majorOf(text: string | null | undefined): number | null {
  if (!text) return null;
  const match = /(\d{1,2})\.?\d*/.exec(text);
  return match ? Number(match[1]) : null;
}

/// The PATH lookup, without pulling in a dependency for one function.
function which(name: string): string | null {
  const paths = (process.env.PATH ?? '').split(
    process.platform === 'win32' ? ';' : ':',
  );
  const extensions = process.platform === 'win32' ? ['.exe', '.cmd', ''] : [''];
  for (const folder of paths) {
    if (!folder) continue;
    for (const extension of extensions) {
      const candidate = join(folder, name + extension);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}
