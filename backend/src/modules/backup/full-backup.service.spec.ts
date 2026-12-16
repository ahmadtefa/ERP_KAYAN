import {
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import * as childProcess from 'child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';

import { FullBackupService } from './full-backup.service';

// Licensing is asked to re-assert its watermarks after a restore; that
// behaviour lives in licensing.service.spec.ts.
const licensingStub = {
  reconcile: jest.fn().mockResolvedValue(undefined),
  reserveSeat: jest.fn(),
} as any;

jest.mock('child_process', () => ({
  ...jest.requireActual('child_process'),
  execFile: jest.fn(),
}));

/// What protects the backup folder from a crafted file name, and what
/// protects the database from a file that is not a backup at all.
describe('FullBackupService guards', () => {
  const originalBackupDir = process.env.KAYAN_BACKUP_DIR;
  const originalPgDump = process.env.KAYAN_PG_DUMP;
  const originalPgRestore = process.env.KAYAN_PG_RESTORE;
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const temporaryDirs: string[] = [];

  function mockPgDumpVersion(version: string): void {
    jest.mocked(childProcess.execFile).mockImplementation(
      ((_, __, ___, callback) => {
        const complete = callback as (
          error: Error | null,
          stdout: string,
          stderr: string,
        ) => void;
        complete(null, version, '');
        return {} as childProcess.ChildProcess;
      }) as typeof childProcess.execFile,
    );
  }

  afterEach(() => {
    if (originalBackupDir === undefined) {
      delete process.env.KAYAN_BACKUP_DIR;
    } else {
      process.env.KAYAN_BACKUP_DIR = originalBackupDir;
    }
    if (originalPgDump === undefined) {
      delete process.env.KAYAN_PG_DUMP;
    } else {
      process.env.KAYAN_PG_DUMP = originalPgDump;
    }
    if (originalPgRestore === undefined) {
      delete process.env.KAYAN_PG_RESTORE;
    } else {
      process.env.KAYAN_PG_RESTORE = originalPgRestore;
    }
    jest.mocked(childProcess.execFile).mockReset();
    if (originalDatabaseUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = originalDatabaseUrl;
    }
    for (const dir of temporaryDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function temporaryDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    temporaryDirs.push(dir);
    return dir;
  }

  function serviceWithEnv(dir: string) {
    process.env.KAYAN_BACKUP_DIR = dir;
    const service = new FullBackupService(
      {} as any,
      { record: async () => {} } as any,
      { begin() {}, end() {}, isActive: false, status: {} } as any,
      licensingStub,
    );
    return service;
  }

  it('looks in the actual installer PostgreSQL directory before legacy tools', () => {
    const service = serviceWithEnv(temporaryDir('kayan-tools-'));
    const folders = (service as any).bundledToolDirs() as string[];
    expect(folders[0]).toBe(join(process.cwd(), 'postgres', 'bin'));
    expect(folders).toContain(join(process.cwd(), 'backend', 'postgres', 'bin'));
  });

  describe('safePath', () => {
    it('accepts a plain backup file name', () => {
      const dir = temporaryDir('kayan-backups-');
      const service = serviceWithEnv(dir);
      const path = (service as any).safePath('kayan-full-2026-01-01.dump');
      expect(path).toBe(resolve(dir, 'kayan-full-2026-01-01.dump'));
    });

    it('refuses path traversal and separators', () => {
      const dir = temporaryDir('kayan-backups-');
      const service = serviceWithEnv(dir);
      for (const name of [
        '../secrets.dump',
        'a/b.dump',
        '..\\x.dump',
        resolve(dir, 'passwd.dump'),
        'kayan-full.dump/../../x',
      ]) {
        expect(() => (service as any).safePath(name)).toThrow(
          BadRequestException,
        );
      }
    });

    it('refuses names that are not .dump files', () => {
      const service = serviceWithEnv(temporaryDir('kayan-backups-'));
      expect(() => (service as any).safePath('notes.txt')).toThrow(
        BadRequestException,
      );
    });
  });

  describe('database tool target', () => {
    it('preserves encoded separators and rejects libpq connection-string database names', () => {
      const service = serviceWithEnv(temporaryDir('kayan-backups-'));
      process.env.DATABASE_URL = 'postgresql://u:p@localhost/books%2Farchive';
      expect((service as unknown as { requireDatabase(): string }).requireDatabase()).toBe('books%2Farchive');
      process.env.DATABASE_URL = 'postgresql://u:p@localhost/db%3Dother';
      // node-postgres preserves %3D as part of the database name; it cannot
      // become a libpq key/value connection string.
      expect((service as unknown as { requireDatabase(): string }).requireDatabase()).toBe('db%3Dother');
      process.env.DATABASE_URL = 'postgresql://u:p@localhost/db=other';
      expect(() => (service as unknown as { requireDatabase(): string }).requireDatabase()).toThrow(/ambiguous/);
    });
  });

  describe('complete backup honesty', () => {
    it('records a failed full backup attempt without creating or deleting an archive', async () => {
      const dir = temporaryDir('kayan-full-refusal-');
      writeFileSync(join(dir, 'previous.dump'), 'previous copy');
      const create = jest.fn().mockResolvedValue({});
      const service = new FullBackupService({ backupRun: { create } } as any,
        {} as any, { isActive: false } as any, licensingStub);
      const error = await service.rejectFullBackup('operator', 'company').catch((e) => e);
      expect(error.getStatus()).toBe(503);
      expect(error.getResponse()).toMatchObject({ code: 'FULL_BACKUP_INCOMPLETE' });
      // The operator reads this sentence: Arabic only, and it names the button that does take a complete backup.
      const detail = String((error.getResponse() as { detail?: string }).detail ?? '');
      expect(detail).toContain('إنشاء نسخة كاملة للنظام');
      expect(detail).not.toMatch(/[A-Za-z]/);
      expect(create).toHaveBeenCalledWith({ data: expect.objectContaining({
        companyId: 'company', createdBy: 'operator', kind: 'FULL',
        status: 'FAILED', fileName: '-', sizeBytes: BigInt(0),
      }) });
      expect(readdirSync(dir)).toEqual(['previous.dump']);
      expect(jest.mocked(childProcess.execFile)).not.toHaveBeenCalled();
    });

    it('does not claim a failure record was saved when the database rejects it', async () => {
      const marker = 'synthetic-private-marker';
      const service = new FullBackupService({backupRun: {create: jest.fn().mockRejectedValue(new Error(marker))}} as any,
        {} as any, {isActive: false} as any, licensingStub);
      const error = await service.rejectFullBackup('operator', null).catch((e) => e);
      expect(error.getStatus()).toBe(503);
      expect(error.getResponse()).toMatchObject({ code: 'FULL_BACKUP_FAILURE_NOT_RECORDED' });
      const detail = String((error.getResponse() as { detail?: string }).detail ?? '');
      expect(detail).toContain('إنشاء نسخة كاملة للنظام');
      expect(detail).not.toMatch(/[A-Za-z]/);
      expect(JSON.stringify(error.getResponse())).not.toContain(marker);
    });
  });

  describe('creating a backup', () => {
    function serviceWithTools(dir: string, audit = { record: jest.fn(async () => {}) }) {
      const toolsDir = temporaryDir('kayan-tools-');
      const pgDump = join(toolsDir, 'pg_dump');
      const pgRestore = join(toolsDir, 'pg_restore');
      writeFileSync(pgDump, '');
      writeFileSync(pgRestore, '');
      process.env.KAYAN_PG_DUMP = pgDump;
      process.env.KAYAN_PG_RESTORE = pgRestore;
      process.env.KAYAN_BACKUP_DIR = dir;
      process.env.DATABASE_URL =
        'postgresql://erp_app:secret@127.0.0.1:5432/erp_kayan?schema=public';
      return new FullBackupService(
        {} as any,
        audit as any,
        { begin() {}, end() {}, isActive: false, status: {} } as any,
      licensingStub,
    );
    }

    it('runs pg_dump with --no-password and reports the file only after validating it', async () => {
      const dir = temporaryDir('kayan-backups-');
      const audit = { record: jest.fn(async () => {}) };
      const service = serviceWithTools(dir, audit);
      const seenArgs: string[][] = [];
      jest.mocked(childProcess.execFile).mockImplementation(
        ((_, args, ___, callback) => {
          const argv = args as string[];
          seenArgs.push(argv);
          const fileArg = argv.find((a) => a.startsWith('--file='));
          if (fileArg) {
            writeFileSync(fileArg.slice('--file='.length), Buffer.from('PGDMP-fake-archive'));
          }
          (callback as (e: Error | null, o: string, s: string) => void)(null, fileArg ? '' : '1; 0 0 TABLE synthetic', '');
          return {} as childProcess.ChildProcess;
        }) as typeof childProcess.execFile,
      );

      const flush = jest.spyOn(service as any, 'syncArchive');
      const result = await service.createFull('user-1');

      expect(flush).toHaveBeenCalledTimes(1);
      expect(seenArgs).toHaveLength(3);
      expect(seenArgs[1]).toContain('--list');
      expect(seenArgs[2]).toContain('--file');
      expect(seenArgs[2]).toContain(process.platform === 'win32' ? 'NUL' : '/dev/null');
      expect(seenArgs[0]).toContain('--no-password');
      expect(seenArgs[0]).toContain('--format=custom');
      expect(result.file.name).toMatch(/^kayan-full-.*\.dump$/);
      expect(result.file.sizeBytes).toBeGreaterThan(0);
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'BACKUP', entity: 'backup_database_archive', userId: 'user-1',
          after: expect.objectContaining({fullBackup: false, includesExternalFiles: false, includesLicence: false}) }),
      );
      const listed = await service.list();
      expect(listed.map((f) => f.name)).toContain(result.file.name);
    });

    it('does not publish or audit a new archive when flushing its bytes fails', async () => {
      const dir = temporaryDir('kayan-backups-');
      const existing = join(dir, 'kayan-full-existing.dump');
      writeFileSync(existing, 'PGDMP-previous-synthetic');
      const audit = { record: jest.fn(async () => {}) };
      const service = serviceWithTools(dir, audit);
      jest.mocked(childProcess.execFile).mockImplementation(((_, args, ___, callback) => {
        const argv = args as string[];
        const fileArg = argv.find((a) => a.startsWith('--file='));
        if (fileArg) writeFileSync(fileArg.slice(7), Buffer.from('PGDMP-synthetic'));
        (callback as (e: Error | null, o: string, s: string) => void)(null, fileArg ? '' : '1; 0 0 TABLE synthetic', '');
        return {} as childProcess.ChildProcess;
      }) as typeof childProcess.execFile);
      const flush = jest.spyOn(service as any, 'syncArchive').mockRejectedValue(new Error('synthetic fsync failure'));
      await expect(service.createFull('user-1')).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(flush).toHaveBeenCalledTimes(1);
      expect(readdirSync(dir)).toEqual(['kayan-full-existing.dump']);
      expect((await service.read('kayan-full-existing.dump')).data.toString()).toBe('PGDMP-previous-synthetic');
      expect(audit.record).not.toHaveBeenCalled();
    });

    it('fails with a clear error and leaves no partial file when pg_dump fails', async () => {
      const dir = temporaryDir('kayan-backups-');
      const service = serviceWithTools(dir);
      jest.mocked(childProcess.execFile).mockImplementation(
        ((_, __, ___, callback) => {
          (callback as (e: Error | null, o: string, s: string) => void)(
            new Error('exit 1'),
            '',
            'pg_dump: error: connection refused',
          );
          return {} as childProcess.ChildProcess;
        }) as typeof childProcess.execFile,
      );

      await expect(service.createFull('user-1')).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      expect(readdirSync(dir)).toEqual([]);
    });

    it.each(['unreadable', 'empty'] as const)(
      'does not publish a %s archive even when pg_dump exits successfully',
      async (failure) => {
        const dir = temporaryDir('kayan-backups-');
        const audit = { record: jest.fn(async () => {}) };
        const service = serviceWithTools(dir, audit);
        const before = await service.list();
        jest.mocked(childProcess.execFile).mockImplementation(((_, args, ___, callback) => {
          const argv = args as string[];
          const fileArg = argv.find((a) => a.startsWith('--file='));
          if (fileArg) writeFileSync(fileArg.slice(7), Buffer.from('PGDMP-truncated'));
          const error = !fileArg && failure === 'unreadable' ? new Error('bad archive') : null;
          (callback as (e: Error | null, o: string, s: string) => void)(error, '; header only', error ? 'bad archive' : '');
          return {} as childProcess.ChildProcess;
        }) as typeof childProcess.execFile);
        await expect(service.createFull('u1')).rejects.toBeInstanceOf(ServiceUnavailableException);
        expect(readdirSync(dir)).toEqual([]);
        expect(await service.list()).toEqual(before);
        expect(audit.record).not.toHaveBeenCalled();
      },
    );

    it('does not publish an archive when its table of contents reads but data does not', async () => {
      const dir = temporaryDir('kayan-backups-');
      const service = serviceWithTools(dir);
      jest.mocked(childProcess.execFile).mockImplementation(((_, args, ___, callback) => {
        const argv = args as string[];
        const fileArg = argv.find((a) => a.startsWith('--file='));
        if (fileArg) writeFileSync(fileArg.slice(7), Buffer.from('PGDMP-synthetic'));
        const dataRead = argv.includes('--file');
        (callback as (e: Error | null, o: string, s: string) => void)(
          dataRead ? new Error('synthetic data corruption') : null,
          argv.includes('--list') ? '1; 0 0 TABLE DATA synthetic' : '', '',
        );
        return {} as childProcess.ChildProcess;
      }) as typeof childProcess.execFile);
      await expect(service.createFull('u1')).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(readdirSync(dir)).toEqual([]);
    });

    it('creates distinct completed files for concurrent backups in the same second', async () => {
      const dir = temporaryDir('kayan-backups-');
      const service = serviceWithTools(dir);
      jest.mocked(childProcess.execFile).mockImplementation(((_, args, ___, callback) => {
        const fileArg = (args as string[]).find((a) => a.startsWith('--file='));
        if (fileArg) writeFileSync(fileArg.slice(7), Buffer.from('PGDMP-fake-archive'));
        setImmediate(() => (callback as (e: Error | null, o: string, s: string) => void)(null, fileArg ? '' : '1; 0 0 TABLE synthetic', ''));
        return {} as childProcess.ChildProcess;
      }) as typeof childProcess.execFile);
      const [first, second] = await Promise.all([service.createFull('u1'), service.createFull('u2')]);
      expect(first.file.name).not.toBe(second.file.name);
      expect((await service.list()).map((file) => file.name)).toEqual(expect.arrayContaining([first.file.name, second.file.name]));
      expect(readdirSync(dir).filter((file) => file.endsWith('.partial'))).toEqual([]);
    });

    it('never overwrites an existing destination if publication collides', async () => {
      const dir = temporaryDir('kayan-backups-');
      const service = serviceWithTools(dir);
      jest.mocked(childProcess.execFile).mockImplementation(((_, args, ___, callback) => {
        const fileArg = (args as string[]).find((a) => a.startsWith('--file='));
        if (fileArg) writeFileSync(fileArg.slice(7), Buffer.from('PGDMP-fake-archive'));
        (callback as (e: Error | null, o: string, s: string) => void)(null, fileArg ? '' : '1; 0 0 TABLE synthetic', '');
        return {} as childProcess.ChildProcess;
      }) as typeof childProcess.execFile);
      const fsPromises = jest.requireActual<typeof import('fs/promises')>('fs/promises');
      let collisionPath = '';
      const spy = jest.spyOn(fsPromises, 'link').mockImplementationOnce(async (_source, destination) => {
        collisionPath = String(destination);
        writeFileSync(collisionPath, 'existing backup');
        throw Object.assign(new Error('destination exists'), { code: 'EEXIST' });
      });
      try {
        await expect(service.createFull('u1')).rejects.toBeInstanceOf(ServiceUnavailableException);
        expect((await import('fs')).readFileSync(collisionPath, 'utf8')).toBe('existing backup');
        expect(readdirSync(dir).filter((file) => file.endsWith('.partial'))).toEqual([]);
      } finally { spy.mockRestore(); }
    });

    it('does not expose an unfinished or malformed archive as a backup', async () => {
      const dir = temporaryDir('kayan-backups-');
      const service = serviceWithTools(dir);
      let finish!: () => void;
      jest.mocked(childProcess.execFile).mockImplementation(((_, args, ___, callback) => {
        const fileArg = (args as string[]).find((a) => a.startsWith('--file='));
        if (fileArg) writeFileSync(fileArg.slice(7), Buffer.from('not-a-pg-archive'));
        finish = () => (callback as (e: Error | null, o: string, s: string) => void)(null, '', '');
        return {} as childProcess.ChildProcess;
      }) as typeof childProcess.execFile);
      const before = await service.list();
      const pending = service.createFull('u1');
      while (!finish) await new Promise((resolve) => setImmediate(resolve));
      expect(await service.list()).toEqual(before);
      finish();
      await expect(pending).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(await service.list()).toEqual(before);
      expect(readdirSync(dir)).toEqual([]);
    });

    it('still lists backups written by older builds into the working directory', async () => {
      const dir = temporaryDir('kayan-backups-');
      const service = serviceWithTools(dir);
      const legacyDir = join(process.cwd(), 'backups');
      const legacyName = 'kayan-full-2000-01-01-00-00-00.dump';
      const { mkdirSync, rmSync: rm, existsSync } = await import('fs');
      const madeDir = !existsSync(legacyDir);
      mkdirSync(legacyDir, { recursive: true });
      writeFileSync(join(legacyDir, legacyName), Buffer.from('PGDMP-old'));
      try {
        const listed = await service.list();
        expect(listed.map((f) => f.name)).toContain(legacyName);
        const read = await service.read(legacyName);
        expect(read.data.subarray(0, 5).toString('latin1')).toBe('PGDMP');
      } finally {
        rm(join(legacyDir, legacyName), { force: true });
        if (madeDir) rm(legacyDir, { recursive: true, force: true });
      }
    });
  });

  describe('assertCustomDump', () => {
    it('refuses a file without the PGDMP magic', () => {
      const service = serviceWithEnv(temporaryDir('kayan-backups-'));
      expect(() =>
        (service as any).assertCustomDump(
          Buffer.from('this is not a dump'),
          'x.dump',
        ),
      ).toThrow(BadRequestException);
    });

    it('refuses an empty file', () => {
      const service = serviceWithEnv(temporaryDir('kayan-backups-'));
      expect(() =>
        (service as any).assertCustomDump(Buffer.alloc(0), 'x.dump'),
      ).toThrow(BadRequestException);
    });

    it('accepts the Custom-format magic', () => {
      const service = serviceWithEnv(temporaryDir('kayan-backups-'));
      const dump = Buffer.concat([
        Buffer.from('PGDMP', 'latin1'),
        Buffer.alloc(64),
      ]);
      expect(() =>
        (service as any).assertCustomDump(dump, 'x.dump'),
      ).not.toThrow();
    });
  });

  describe('capabilities', () => {
    it('warns when pg_dump is older than the database server', async () => {
      const dir = temporaryDir('kayan-pg-');
      const fakeDump = join(dir, 'pg_dump');
      writeFileSync(fakeDump, '');
      process.env.KAYAN_PG_DUMP = fakeDump;
      process.env.KAYAN_PG_RESTORE = fakeDump;
      mockPgDumpVersion('pg_dump (PostgreSQL) 12.4');

      const prisma = {
        $queryRaw: async () => [{ v: '16.2' }],
      } as any;
      const service = new FullBackupService(
        prisma,
        { record: async () => {} } as any,
        { begin() {}, end() {}, isActive: false, status: {} } as any,
      licensingStub,
    );

      const caps = await service.capabilities();
      expect(caps.available).toBe(true);
      expect(caps.fullBackupSupported).toBe(false);
      expect(caps.fullRestoreSupported).toBe(false);
      expect(caps.serverVersion).toBe('16.2');
      expect(caps.warning).toContain('version 12');
      expect(caps.warning).toContain('16');
    });

    it('stays quiet when the tools match the server', async () => {
      const dir = temporaryDir('kayan-pg-');
      const fakeDump = join(dir, 'pg_dump');
      writeFileSync(fakeDump, '');
      process.env.KAYAN_PG_DUMP = fakeDump;
      process.env.KAYAN_PG_RESTORE = fakeDump;
      mockPgDumpVersion('pg_dump (PostgreSQL) 16.2');

      const service = new FullBackupService(
        { $queryRaw: async () => [{ v: '16.2' }] } as any,
        { record: async () => {} } as any,
        { begin() {}, end() {}, isActive: false, status: {} } as any,
      licensingStub,
    );
      const caps = await service.capabilities();
      expect(caps.warning).toBeNull();
    });
  });

  describe('restore', () => {
    it('refuses to run without an explicit confirmation', async () => {
      const service = serviceWithEnv(temporaryDir('kayan-backups-'));
      await expect(
        service.restore({ confirm: false }, 'u1'),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('refuses to run with no file at all', async () => {
      const service = serviceWithEnv(temporaryDir('kayan-backups-'));
      await expect(service.restore({ confirm: true }, 'u1')).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });
  });

  describe('machine problems are explained, never "unexpected server error"', () => {
    function fakeTools(dir: string): void {
      const tool = join(dir, 'pg_dump');
      writeFileSync(tool, '');
      process.env.KAYAN_PG_DUMP = tool;
      process.env.KAYAN_PG_RESTORE = tool;
      // The command line is built from the connection string; it never
      // leaves the process environment, but it has to exist.
      process.env.DATABASE_URL =
        'postgresql://test:test@127.0.0.1:5432/kayan_test';
      mockPgDumpVersion('pg_dump (PostgreSQL) 16.2');
    }

    it('a backup folder that cannot be created says so and names KAYAN_BACKUP_DIR', async () => {
      // A folder path under a plain file cannot be created on any system -
      // the same failure as a read-only Program Files install on Windows.
      const dir = temporaryDir('kayan-backups-');
      const blocker = join(dir, 'blocker');
      writeFileSync(blocker, 'not a folder');
      process.env.KAYAN_BACKUP_DIR = join(blocker, 'backups');
      fakeTools(dir);

      const service = new FullBackupService(
        {} as any,
        { record: async () => {} } as any,
        { begin() {}, end() {}, isActive: false, status: {} } as any,
      licensingStub,
    );
      await expect(service.createFull('u1')).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      await expect(service.createFull('u1')).rejects.toThrow(/KAYAN_BACKUP_DIR/);
    });

    it('a missing backup file is a 404, not a crash', async () => {
      const service = serviceWithEnv(temporaryDir('kayan-backups-'));
      await expect(service.read('kayan-full-2026-01-01-00-00-00.dump')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      await expect(
        service.remove('kayan-full-2026-01-01-00-00-00.dump', 'u1'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('deletes an old backup but never the last copy on the server', async () => {
      const dir = temporaryDir('kayan-backups-');
      const service = serviceWithEnv(dir);
      const old = join(dir, 'old.dump');
      const newer = join(dir, 'new.dump');
      writeFileSync(old, 'synthetic old backup');
      writeFileSync(newer, 'synthetic new backup');
      // The world the rule sees is this pair of files, whatever else the
      // machine holds in other folders.
      const fs = await import('fs');
      jest.spyOn(service, 'list').mockImplementation(async () =>
        ([['old.dump', old], ['new.dump', newer]] as const)
          .filter(([, path]) => fs.existsSync(path))
          .map(([name]) => ({
            name,
            sizeBytes: 1,
            createdAt: new Date().toISOString(),
            kind: 'full' as const,
          })),
      );
      // Old backups may go once another one exists — that is what retention
      // and the delete tools are for. The last copy always stays.
      await service.remove('old.dump', 'u1');
      expect(fs.existsSync(old)).toBe(false);
      expect(fs.readFileSync(newer, 'utf8')).toBe('synthetic new backup');
      await expect(service.remove('new.dump', 'u1')).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'BACKUP_DELETE_LAST' }),
      });
      expect(fs.readFileSync(newer, 'utf8')).toBe('synthetic new backup');
    });

    it('refuses to delete the protective copy an interrupted restore still needs', async () => {
      const dir = temporaryDir('kayan-backups-');
      const service = serviceWithEnv(dir);
      const keep = join(dir, 'keep-me.dump');
      const spare = join(dir, 'spare.dump');
      writeFileSync(keep, 'protective copy');
      writeFileSync(spare, 'spare copy');
      const { RestoreJournalStore } = await import('./system/restore-journal');
      await new RestoreJournalStore(dir).write({
        id: 'j1',
        startedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        phase: 'safety-taken',
        source: 'fixture.dump',
        sourceManifest: { createdAt: null, appVersion: null, companies: null, files: null },
        safetyBackup: 'keep-me.dump',
        previousUploads: null,
        stagingDir: null,
        detail: null,
        checks: [],
      });
      await expect(service.remove('keep-me.dump', 'u1')).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'BACKUP_DELETE_IN_USE' }),
      });
      const fs = await import('fs');
      expect(fs.readFileSync(keep, 'utf8')).toBe('protective copy');
      // A file the journal does not need is still removable.
      await service.remove('spare.dump', 'u1');
      expect(fs.existsSync(spare)).toBe(false);
    });

    it('a full backup is reported only after the file exists and is a real archive', async () => {
      const dir = temporaryDir('kayan-backups-');
      fakeTools(dir);
      process.env.KAYAN_BACKUP_DIR = dir;
      // The "pg_dump" writes a Custom-format file where it was told to.
      jest.mocked(childProcess.execFile).mockImplementation(
        ((_, args, ___, callback) => {
          const fileArg = (args as string[]).find((a) => a.startsWith('--file='));
          if (fileArg) writeFileSync(
            fileArg.slice('--file='.length),
            Buffer.concat([Buffer.from('PGDMP', 'latin1'), Buffer.alloc(32)]),
          );
          const complete = callback as (
            error: Error | null,
            stdout: string,
            stderr: string,
          ) => void;
          complete(null, fileArg ? '' : '1; 0 0 TABLE synthetic', '');
          return {} as childProcess.ChildProcess;
        }) as typeof childProcess.execFile,
      );

      const audits: unknown[] = [];
      const service = new FullBackupService(
        {} as any,
        { record: async (input: unknown) => audits.push(input) } as any,
        { begin() {}, end() {}, isActive: false, status: {} } as any,
      licensingStub,
    );
      const result = await service.createFull('u1');
      expect(result.file.name).toMatch(/^kayan-full-.*\.dump$/);
      expect(result.file.sizeBytes).toBeGreaterThan(0);
      expect(audits).toHaveLength(1);
    });

    it('a backup that is not a PGDMP archive is discarded and refused', async () => {
      const dir = temporaryDir('kayan-backups-');
      fakeTools(dir);
      jest.mocked(childProcess.execFile).mockImplementation(
        ((_, args, ___, callback) => {
          const fileArg = (args as string[]).find((a) => a.startsWith('--file='));
          writeFileSync(String(fileArg).slice('--file='.length), 'not a dump');
          const complete = callback as (
            error: Error | null,
            stdout: string,
            stderr: string,
          ) => void;
          complete(null, '', '');
          return {} as childProcess.ChildProcess;
        }) as typeof childProcess.execFile,
      );

      const service = new FullBackupService(
        {} as any,
        { record: async () => {} } as any,
        { begin() {}, end() {}, isActive: false, status: {} } as any,
      licensingStub,
    );
      await expect(service.createFull('u1')).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    });

    it('an unreadable DATABASE_URL is a machine problem, not a crashed URL parser', async () => {
      const dir = temporaryDir('kayan-backups-');
      fakeTools(dir);
      // What a shell that lost its quoting, or a half-written .env, hands
      // over: `new URL` used to throw a TypeError here, and the screen got
      // the least helpful message the program can produce.
      process.env.DATABASE_URL = 'not a database url';
      const service = new FullBackupService(
        {} as any,
        { record: async () => {} } as any,
        { begin() {}, end() {}, isActive: false, status: {} } as any,
      licensingStub,
    );
      await expect(service.createFull('u1')).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      await expect(service.createFull('u1')).rejects.toThrow(/DATABASE_URL/);
    });

    it('a missing DATABASE_URL says which setting is missing', async () => {
      const dir = temporaryDir('kayan-backups-');
      fakeTools(dir);
      delete process.env.DATABASE_URL;
      const service = new FullBackupService(
        {} as any,
        { record: async () => {} } as any,
        { begin() {}, end() {}, isActive: false, status: {} } as any,
      licensingStub,
    );
      await expect(service.createFull('u1')).rejects.toThrow(/DATABASE_URL/);
    });
  });

  describe('verify', () => {
    function fakeTools(dir: string): void {
      const tool = join(dir, 'pg_dump');
      writeFileSync(tool, '');
      process.env.KAYAN_PG_DUMP = tool;
      process.env.KAYAN_PG_RESTORE = tool;
      process.env.DATABASE_URL =
        'postgresql://test:test@127.0.0.1:5432/kayan_test';
      mockPgDumpVersion('pg_dump (PostgreSQL) 16.2');
    }

    it('proves an archive can be read back, not merely that it exists', async () => {
      const dir = temporaryDir('kayan-backups-');
      fakeTools(dir);
      process.env.KAYAN_BACKUP_DIR = dir;
      writeFileSync(
        join(dir, 'kayan-full-2026-01-01-00-00-00.dump'),
        Buffer.concat([Buffer.from('PGDMP', 'latin1'), Buffer.alloc(64)]),
      );
      // `pg_restore --list` prints one line per object; the leading ";"
      // lines are comments and must not be counted as objects.
      jest.mocked(childProcess.execFile).mockImplementation(
        ((_, args, ___, callback) => {
          const complete = callback as (
            error: Error | null,
            stdout: string,
            stderr: string,
          ) => void;
          const isList = (args as string[]).includes('--list');
          complete(
            null,
            isList
              ? ';\n; Archive created at 2026-01-01\n; dbname: kayan\n216; 1259 TABLE public companies\n217; 0 TABLE DATA public companies\n'
              : '',
            '',
          );
          return {} as childProcess.ChildProcess;
        }) as typeof childProcess.execFile,
      );

      const service = new FullBackupService(
        {} as any,
        { record: async () => {} } as any,
        { begin() {}, end() {}, isActive: false, status: {} } as any,
      licensingStub,
    );
      const verified = await service.verify(
        'kayan-full-2026-01-01-00-00-00.dump',
      );
      expect(verified.entries).toBe(2);
      expect(verified.sizeBytes).toBe(69);
      expect(verified).toMatchObject({ archiveContentReadable: true, fullRestoreRehearsed: false, includesExternalFiles: false, includesLicence: false, fullBackup: false });
    });

    it('refuses data corruption even when the table of contents is readable', async () => {
      const dir = temporaryDir('kayan-backups-');
      fakeTools(dir);
      process.env.KAYAN_BACKUP_DIR = dir;
      writeFileSync(join(dir, 'corrupt.dump'), Buffer.from('PGDMP-synthetic'));
      jest.mocked(childProcess.execFile).mockImplementation(((_, args, ___, callback) => {
        const isList = (args as string[]).includes('--list');
        (callback as (e: Error | null, o: string, s: string) => void)(
          isList ? null : new Error('synthetic corruption'), isList ? '1; 0 TABLE DATA test' : '', '',
        );
        return {} as childProcess.ChildProcess;
      }) as typeof childProcess.execFile);
      const service = serviceWithEnv(dir);
      await expect(service.verify('corrupt.dump')).rejects.toThrow(/could not read/);
      expect(readdirSync(dir)).toContain('corrupt.dump');
    });

    it('refuses an archive that holds no objects', async () => {
      const dir = temporaryDir('kayan-backups-');
      fakeTools(dir);
      process.env.KAYAN_BACKUP_DIR = dir;
      writeFileSync(
        join(dir, 'kayan-full-empty.dump'),
        Buffer.concat([Buffer.from('PGDMP', 'latin1'), Buffer.alloc(8)]),
      );
      jest.mocked(childProcess.execFile).mockImplementation(
        ((_, __, ___, callback) => {
          const complete = callback as (
            error: Error | null,
            stdout: string,
            stderr: string,
          ) => void;
          complete(null, ';\n; nothing here\n', '');
          return {} as childProcess.ChildProcess;
        }) as typeof childProcess.execFile,
      );

      const service = new FullBackupService(
        {} as any,
        { record: async () => {} } as any,
        { begin() {}, end() {}, isActive: false, status: {} } as any,
      licensingStub,
    );
      await expect(service.verify('kayan-full-empty.dump')).rejects.toThrow(
        /no database objects/,
      );
    });

    it('refuses a file that is not an archive at all', async () => {
      const dir = temporaryDir('kayan-backups-');
      fakeTools(dir);
      process.env.KAYAN_BACKUP_DIR = dir;
      writeFileSync(join(dir, 'kayan-full-text.dump'), 'hello');
      const service = new FullBackupService(
        {} as any,
        { record: async () => {} } as any,
        { begin() {}, end() {}, isActive: false, status: {} } as any,
      licensingStub,
    );
      await expect(service.verify('kayan-full-text.dump')).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    });
  });

  describe('restore guards', () => {
    function fakeTools(dir: string): void {
      const tool = join(dir, 'pg_dump');
      writeFileSync(tool, '');
      process.env.KAYAN_PG_DUMP = tool;
      process.env.KAYAN_PG_RESTORE = tool;
      process.env.DATABASE_URL =
        'postgresql://test:test@127.0.0.1:5432/kayan_test';
      mockPgDumpVersion('pg_dump (PostgreSQL) 16.2');
    }

    it('refuses a second restore while one is already running', async () => {
      const dir = temporaryDir('kayan-backups-');
      fakeTools(dir);
      const service = new FullBackupService(
        {} as any,
        { record: async () => {} } as any,
        { begin() {}, end() {}, isActive: true, status: {} } as any,
      licensingStub,
    );
      await expect(
        service.restore({ confirm: true, fileName: 'x.dump' }, 'u1'),
      ).rejects.toThrow(/already running/);
    });
  });
});
