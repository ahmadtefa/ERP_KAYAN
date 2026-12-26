import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { restoreFirstRun } from './first-run-restore';
import { ARCHIVE_PATHS, SYSTEM_BACKUP_FORMAT, SYSTEM_BACKUP_VERSION, sha256 } from './manifest';
import { TarWriter } from './tar';

/// What a first-run restore must refuse, and how quickly.
///
/// Everything here is decided before the database is opened: a file that is
/// not a backup, a file from a newer program, and a file whose own contents do
/// not match its manifest all come back as a plain answer with no connection
/// to PostgreSQL at all. That is the property being tested - a bad file can
/// never reach a database, so it can never change one.
describe('first-run restore: what it refuses before touching the database', () => {
  let dir = '';

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'kayan-first-run-spec-'));
    // A database that cannot be reached, on purpose: if any of these cases
    // tried to open one, the answer would be 'failed' instead.
    process.env.DATABASE_URL = 'postgresql://nobody:nobody@127.0.0.1:1/nothing';
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const run = (archivePath: string, replace = false) =>
    restoreFirstRun({ archivePath, uploadsDir: join(dir, 'uploads'), replace });

  const manifestFor = (overrides: Record<string, unknown> = {}) => ({
    format: SYSTEM_BACKUP_FORMAT,
    version: SYSTEM_BACKUP_VERSION,
    createdAt: '2026-12-26T12:00:00.000Z',
    appVersion: '1.0.0',
    nodeVersion: '22',
    platform: 'win32',
    kind: 'full',
    database: {
      engine: 'postgresql',
      serverVersion: '17.0',
      databaseName: 'kayan_erp',
      dumpPath: ARCHIVE_PATHS.databaseDump,
      dumpBytes: 4,
      dumpSha256: sha256('PGDMP'),
      archiveEntries: 12,
      prisma: { appliedMigrations: 1, lastMigration: 'x' },
    },
    files: { root: ARCHIVE_PATHS.filesRoot, count: 0, totalBytes: 0, entries: [] },
    settings: { path: ARCHIVE_PATHS.settings, bytes: 2, sha256: sha256('{}') },
    licence: {
      statePath: 'licence.json',
      archivePath: ARCHIVE_PATHS.licence,
      archiveSha256: sha256('{"present":false}'),
      sha256: null,
      present: false,
      status: null,
      expiresAt: null,
      machineFingerprint: 'x',
      withheld: [],
    },
    checksums: { algorithm: 'sha256', file: ARCHIVE_PATHS.checksums, entries: 2 },
    counts: { companies: 1, users: 1, accounts: 0, journalEntries: 0, items: 0, customers: 0, suppliers: 0, stockBalances: 0 },
    ...overrides,
  });

  const writeArchive = async (manifest: Record<string, unknown>, dump = 'PGDMP', checksumOverride?: string) => {
    const path = join(dir, 'backup.kayanbackup');
    const writer = await TarWriter.create(path);
    const checksums = checksumOverride ??
      `${manifest.database && (manifest.database as { dumpSha256: string }).dumpSha256}  ${ARCHIVE_PATHS.databaseDump}\n` +
        `${(manifest.settings as { sha256: string }).sha256}  ${ARCHIVE_PATHS.settings}\n`;
    await writer.add({ name: ARCHIVE_PATHS.manifest, data: Buffer.from(JSON.stringify(manifest), 'utf8') });
    await writer.add({ name: ARCHIVE_PATHS.checksums, data: Buffer.from(checksums, 'utf8') });
    await writer.add({ name: ARCHIVE_PATHS.databaseDump, data: Buffer.from(dump, 'utf8') });
    await writer.add({ name: ARCHIVE_PATHS.settings, data: Buffer.from('{}', 'utf8') });
    await writer.close();
    return path;
  };

  it('refuses a file that is not an archive at all', async () => {
    const path = join(dir, 'notes.txt');
    await writeFile(path, 'just some text, not a backup');
    const result = await run(path);
    expect(result.ok).toBe(false);
    expect(result.code).toBe('not-a-backup');
    expect(result.messageAr).toContain('مش ملف نسخة احتياطية');
  });

  it('refuses an archive that carries no manifest', async () => {
    const path = join(dir, 'no-manifest.kayanbackup');
    const writer = await TarWriter.create(path);
    await writer.add({ name: 'something.txt', data: Buffer.from('hello', 'utf8') });
    await writer.close();
    const result = await run(path);
    expect(result.code).toBe('not-a-backup');
  });

  it('refuses a file written by a newer program, and says so', async () => {
    const path = await writeArchive(manifestFor({ version: SYSTEM_BACKUP_VERSION + 1 }));
    const result = await run(path);
    expect(result.code).toBe('newer-version');
    expect(result.messageAr).toContain('إصدار أحدث');
  });

  it('refuses a file whose contents do not match its own manifest', async () => {
    const path = await writeArchive(manifestFor(), 'PGDMP but damaged');
    const result = await run(path);
    expect(result.code).toBe('corrupt');
    expect(result.messageAr).toContain('تالف');
  });

  it('names the company the file carries when it refuses a damaged one', async () => {
    const path = await writeArchive(manifestFor(), 'PGDMP damaged');
    const result = await run(path);
    expect(result.companyCode).toBe('kayan_erp');
  });

  it('never opens a database for a file it has already refused', async () => {
    // The database URL in this suite points at nothing. A refusal that still
    // tried to connect would answer 'failed'; 'corrupt' proves it did not.
    const path = await writeArchive(manifestFor(), 'PGDMP damaged');
    const result = await run(path);
    expect(result.code).not.toBe('failed');
  });

  it('recognises the program\'s own company export (JSON) and names the company', async () => {
    const path = join(dir, 'company.json');
    await writeFile(
      path,
      JSON.stringify({
        format: 'kayan-backup',
        version: 1,
        companyCode: 'CO-1',
        companyName: 'شركة النور',
        tables: { item: [{ id: 'x' }], customer: [] },
      }),
    );
    const result = await run(path);
    expect(result.code).toBe('company-file');
    expect(result.companyCode).toBe('CO-1');
    expect(result.messageAr).toContain('ملف شركة');
  });

  it('refuses JSON that is not a company file of this program', async () => {
    const path = join(dir, 'other.json');
    await writeFile(path, JSON.stringify({ hello: 'world' }));
    const result = await run(path);
    expect(result.code).toBe('not-a-backup');
  });

  it('refuses a company file written by a newer program', async () => {
    const path = join(dir, 'newer.json');
    await writeFile(
      path,
      JSON.stringify({ format: 'kayan-backup', version: 99, companyCode: 'CO-1', tables: { item: [] } }),
    );
    const result = await run(path);
    expect(result.code).toBe('newer-version');
  });
});
