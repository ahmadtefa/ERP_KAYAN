import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { mkdir, open, readFile, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { Client } from 'pg';
import { pgBackupConnectionEnv } from '../pg-backup-connection';
import { runRestoreTool } from './restore-tool';

import { sanitiseLicence, type SanitisedLicence } from './manifest';

/**
 * Everything the complete backup and restore need from PostgreSQL and from
 * the machine: finding the tools, running them, opening a scratch database,
 * holding a lock, and reading the licence file without ever exposing a key.
 *
 * Kept in one place so the backup and the restore cannot drift apart: if one
 * of them can dump, the other can restore the same file, because both come
 * from these functions.
 */

import {
  restoreAdminStatus,
  scratchDatabaseActor,
  selfCreatedScratchName,
  type RestoreAdminPath,
} from './restore-admin';

export const CUSTOM_MAGIC = Buffer.from('PGDMP', 'latin1');
export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB
const TOOL_CACHE_TTL_MS = 60_000;

export interface PgTools {
  pgDump: string | null;
  pgRestore: string | null;
  version: string | null;
}

export interface PgCommandResult {
  stdout: string;
}

/// The child-process environment that speaks to the same PostgreSQL the
/// program uses. The password travels here, never on a command line where
/// every user of the machine could read it.
export function connectionEnv(raw = process.env.DATABASE_URL): NodeJS.ProcessEnv {
  if (!raw) return {};
  // One translation for every backup tool, so a socket or custom-port URL
  // reaches the same server the program uses. An unsupported URL fails closed
  // instead of letting a tool fall back to a default host.
  return pgBackupConnectionEnv(raw);
}

/// The URL without Prisma's `schema` parameter, which the command-line tools
/// do not understand.
export function cleanDatabaseUrl(raw: string): string {
  try {
    const url = new URL(raw);
    url.searchParams.delete('schema');
    return url.toString();
  } catch {
    return raw.replace(/([?&])schema=[^&]*/, '$1').replace(/[?&]$/, '');
  }
}

export function databaseNameFrom(raw: string | undefined = process.env.DATABASE_URL): string {
  if (!raw) {
    throw new Error(
      'This server has no DATABASE_URL, so it does not know which database to back up.',
    );
  }
  const url = new URL(raw);
  const name = decodeURIComponent(url.pathname.replace(/^\//, ''));
  if (!name) throw new Error('The DATABASE_URL this server was started with names no database.');
  return name;
}

/// The same URL pointed at another database on the same server.
export function databaseUrlFor(name: string, raw = process.env.DATABASE_URL): string {
  if (!raw) {
    throw new Error('This server has no DATABASE_URL, so it cannot reach the database.');
  }
  const url = new URL(cleanDatabaseUrl(raw));
  url.pathname = `/${name}`;
  return url.toString();
}

export function adminDatabaseUrl(raw = process.env.DATABASE_URL): string {
  return databaseUrlFor('postgres', raw);
}

export function majorOf(text: string | null | undefined): number | null {
  if (!text) return null;
  const match = /(\d{1,2})\.?\d*/.exec(text);
  return match ? Number(match[1]) : null;
}

export function which(name: string): string | null {
  const paths = (process.env.PATH ?? '').split(process.platform === 'win32' ? ';' : ':');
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

/**
 * The folders this installation may keep its own PostgreSQL tools in. The
 * program ships its own copy for exactly this reason: a Windows machine with
 * no PostgreSQL installed still has to be able to back itself up.
 */
export function bundledToolDirs(): string[] {
  const dirs: string[] = [];
  dirs.push(join(process.cwd(), 'postgres', 'bin'));
  dirs.push(join(process.cwd(), 'backend', 'postgres', 'bin'));
  dirs.push(join(__dirname, '..', '..', '..', '..', 'postgres', 'bin'));
  dirs.push(join(process.cwd(), 'pg', 'bin'));
  dirs.push(join(process.cwd(), 'pg'));
  dirs.push(join(process.cwd(), 'backend', 'pg', 'bin'));
  dirs.push(join(process.cwd(), 'backend', 'pg'));
  dirs.push(join(__dirname, '..', '..', '..', '..', 'pg', 'bin'));
  dirs.push(join(__dirname, '..', '..', '..', '..', 'pg'));
  dirs.push(join(__dirname, '..', '..', '..', 'pg'));
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local');
    dirs.push(join(localAppData, 'kayan-tools', 'pgsql', 'bin'));
    const programData = process.env.ProgramData ?? process.env.PROGRAMDATA;
    if (programData) dirs.push(join(programData, 'KAYAN-ERP', 'pgsql', 'bin'));
  }
  return dirs;
}

export function platformToolDirs(): string[] {
  const dirs: string[] = [];
  if (process.platform === 'win32') {
    for (const root of ['C:\\Program Files\\PostgreSQL', 'C:\\Program Files (x86)\\PostgreSQL']) {
      if (!existsSync(root)) continue;
      try {
        for (const entry of readdirSync(root)) dirs.push(join(root, entry, 'bin'));
      } catch {
        /* an unreadable folder is simply not a candidate */
      }
    }
  } else if (process.platform === 'darwin') {
    dirs.push(
      '/Applications/Postgres.app/Contents/Versions/latest/bin',
      '/Library/PostgreSQL/17/bin',
      '/Library/PostgreSQL/16/bin',
      '/opt/homebrew/opt/postgresql@17/bin',
      '/opt/homebrew/opt/postgresql@16/bin',
      '/usr/local/opt/postgresql@17/bin',
      '/usr/local/opt/postgresql@16/bin',
    );
  } else {
    dirs.push(
      '/usr/lib/postgresql/18/bin',
      '/usr/lib/postgresql/17/bin',
      '/usr/lib/postgresql/16/bin',
      '/usr/lib/postgresql/15/bin',
      '/usr/bin',
    );
  }
  return dirs;
}

/**
 * The PostgreSQL command-line tools, found once and remembered briefly. A
 * negative answer is re-checked after a minute: tools can be installed or
 * provisioned while the program is running.
 */
export async function findPgTools(): Promise<PgTools> {
  const cached = toolCache;
  if (cached && Date.now() - cached.at < TOOL_CACHE_TTL_MS) return cached.tools;

  const lookup = (name: string, envVar: string): string | null => {
    const chosen = process.env[envVar]?.trim();
    if (chosen && existsSync(chosen)) return chosen;
    for (const folder of bundledToolDirs()) {
      const candidate = join(folder, name + (process.platform === 'win32' ? '.exe' : ''));
      if (existsSync(candidate)) return candidate;
    }
    const onPath = which(name);
    if (onPath) return onPath;
    for (const folder of platformToolDirs()) {
      const candidate = join(folder, name + (process.platform === 'win32' ? '.exe' : ''));
      if (existsSync(candidate)) return candidate;
    }
    return null;
  };

  const pgDump = lookup('pg_dump', 'KAYAN_PG_DUMP');
  const pgRestore = lookup('pg_restore', 'KAYAN_PG_RESTORE');
  let version: string | null = null;
  if (pgDump) {
    version = await runCapture(pgDump, ['--version'], 10_000).catch(() => null);
  }
  const tools: PgTools = { pgDump, pgRestore, version: version?.trim() ?? null };
  toolCache = { tools, at: Date.now() };
  return tools;
}

let toolCache: { tools: PgTools; at: number } | null = null;

export function forgetPgTools(): void {
  toolCache = null;
}

/// Runs a command and resolves with its standard output; rejects with the
/// tool's own words when it fails.
export function runCapture(
  command: string,
  args: string[],
  timeout = 600_000,
): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    execFile(
      command,
      args,
      {
        timeout,
        maxBuffer: 32 * 1024 * 1024,
        env: { ...process.env, ...connectionEnv() },
      },
      (error, stdout, stderr) => {
        if (error) {
          const killed = (error as { killed?: boolean }).killed;
          const message = killed
            ? `the command was still running after ${timeout} ms`
            : String(stderr || (error as Error).message).slice(0, 2000);
          reject(new Error(message));
          return;
        }
        resolvePromise(String(stdout ?? ''));
      },
    );
  });
}

/// Where backups live. On Windows the installer's data root, so a backup
/// survives reinstalling the program and is not written into a folder the
/// service account may not touch.
export function backupDirectory(): string {
  const chosen = process.env.KAYAN_BACKUP_DIR?.trim();
  if (chosen) return chosen;
  if (process.platform === 'win32') {
    const programData = process.env.ProgramData ?? process.env.PROGRAMDATA;
    if (programData) return join(programData, 'KAYAN-ERP', 'backups');
  }
  return join(process.cwd(), 'backups');
}

export async function ensureDirectory(path: string): Promise<string> {
  await mkdir(path, { recursive: true });
  return path;
}

/// The folder the program keeps uploaded files in. Mirrors `uploadsDir()` in
/// company.service.ts; kept separate so the backup does not have to import a
/// module full of feature code to find the same folder.
export function uploadsDirectory(): string {
  return process.env.KAYAN_UPLOAD_DIR ?? join(process.cwd(), 'uploads');
}

/**
 * Every place a licence file may live. The restore never writes one of these
 * — a licence belongs to a machine — but a backup records whether one was
 * there and what state it was in.
 */
export function licenceFileCandidates(): string[] {
  const candidates: string[] = [];
  for (const key of ['KAYAN_LICENSE_FILE', 'KAYAN_LICENCE_FILE', 'KAYAN_LICENSE_PATH']) {
    const chosen = process.env[key]?.trim();
    if (chosen) candidates.push(chosen);
  }
  const programData = process.env.ProgramData ?? process.env.PROGRAMDATA;
  if (programData) {
    candidates.push(join(programData, 'KAYAN-ERP', 'licence.json'));
    candidates.push(join(programData, 'KAYAN-ERP', 'license.json'));
  }
  candidates.push(join(process.cwd(), 'licence.json'));
  candidates.push(join(process.cwd(), 'license.json'));
  candidates.push(join(process.cwd(), '..', 'licence.json'));
  candidates.push(join(homedir(), '.kayan', 'licence.json'));
  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData) candidates.push(join(localAppData, 'kayan', 'licence.json'));
  return [...new Set(candidates)];
}

export interface LicenceSnapshot {
  path: string;
  present: boolean;
  sha256: string | null;
  bytes: number;
  sanitised: SanitisedLicence;
}

/// Reads the licence file and reduces it to facts that are safe to store.
export async function readLicenceSnapshot(path: string): Promise<LicenceSnapshot> {
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size === 0 || info.size > 128 * 1024) {
      return { path, present: false, sha256: null, bytes: 0, sanitised: { status: null, expiresAt: null, fields: {}, withheld: [] } };
    }
    const data = await readFile(path);
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(data.toString('utf8'));
    } catch {
      parsed = null;
    }
    return {
      path,
      present: true,
      sha256: createHash('sha256').update(data).digest('hex'),
      bytes: data.length,
      sanitised: parsed
        ? sanitiseLicence(parsed)
        : { status: 'unreadable', expiresAt: null, fields: {}, withheld: [] },
    };
  } catch {
    return { path, present: false, sha256: null, bytes: 0, sanitised: { status: null, expiresAt: null, fields: {}, withheld: [] } };
  }
}

export async function findLicenceSnapshot(): Promise<LicenceSnapshot> {
  for (const candidate of licenceFileCandidates()) {
    const snapshot = await readLicenceSnapshot(candidate);
    if (snapshot.present) return snapshot;
  }
  return {
    path: licenceFileCandidates()[0] ?? '',
    present: false,
    sha256: null,
    bytes: 0,
    sanitised: { status: null, expiresAt: null, fields: {}, withheld: [] },
  };
}

/// ───────────────────────────────────────────────────── PostgreSQL client

export interface WithClientOptions {
  database?: string;
  connectionString?: string;
}

export async function withPgClient<T>(
  options: WithClientOptions,
  work: (client: Client) => Promise<T>,
): Promise<T> {
  const raw = process.env.DATABASE_URL;
  if (!options.connectionString && !raw) {
    throw new Error('This server has no DATABASE_URL, so it cannot reach the database.');
  }
  const connectionString =
    options.connectionString ??
    (options.database ? databaseUrlFor(options.database) : cleanDatabaseUrl(raw as string));
  const client = new Client({ connectionString });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end().catch(() => {});
  }
}

export async function serverVersion(): Promise<string | null> {
  try {
    return await withPgClient({}, async (client) => {
      const result = await client.query<{ v: string }>("SELECT current_setting('server_version') AS v");
      return result.rows[0]?.v ?? null;
    });
  } catch {
    return null;
  }
}

/// Whether a scratch database may be opened. A restore that cannot be
/// rehearsed is not offered, because the rehearsal is the step that catches a
/// damaged archive before production data is replaced. Two paths are accepted:
/// the runtime account may create databases on development machines, and on
/// real installations a separate limited-privilege restore-admin account
/// (see restore-admin.ts) provides the capability without widening the
/// runtime account.
export async function mayCreateDatabase(): Promise<{
  allowed: boolean;
  reason: string | null;
  path: RestoreAdminPath | null;
}> {
  const admin = await restoreAdminStatus();
  // The actual scratch lifecycle prefers an explicitly configured admin. The
  // gate must check the same actor, even when runtime happens to have CREATEDB.
  if (admin.configured) {
    if (admin.usable) return { allowed: true, reason: null, path: 'restore-admin' };
    return {
      allowed: false,
      path: null,
      reason: `the configured restore-admin is unavailable: ${admin.reason ?? 'unknown problem'}; ` +
        'fix KAYAN_RESTORE_ADMIN_DATABASE_URL or KAYAN_RESTORE_ADMIN_FILE and grant the dedicated restore-admin CREATEDB',
    };
  }
  try {
    const runtimeMay = await withPgClient({}, async (client) => {
      const result = await client.query<{ allowed: boolean }>(
        'SELECT (rolsuper OR rolcreatedb) AS allowed FROM pg_roles WHERE rolname = current_user',
      );
      return result.rows[0]?.allowed === true;
    });
    if (runtimeMay) return { allowed: true, reason: null, path: 'runtime' };
    return {
      allowed: false,
      path: null,
      reason: 'the runtime database account cannot create a scratch database; configure a dedicated restore-admin ' +
        'using KAYAN_RESTORE_ADMIN_DATABASE_URL or KAYAN_RESTORE_ADMIN_FILE with CREATEDB on the same server',
    };
  } catch {
    return {
      allowed: false,
      path: null,
      reason: 'the runtime database account could not be checked; check its database connection and configure a dedicated restore-admin with CREATEDB on the same server',
    };
  }
}

export async function executeSql(sql: string, database?: string): Promise<void> {
  await withPgClient({ database }, async (client) => {
    await client.query(sql);
  });
}

/// The connection used for scratch-database work: the restore-admin account
/// when one is configured, else the runtime account (development machines).
/// A configured-but-broken restore administrator is never silently replaced
/// by the runtime account — the operator is told to fix or remove it.
async function scratchAdminConnectionString(): Promise<string> {
  const actor = scratchDatabaseActor();
  if (actor) return actor.connectionString;
  const status = await restoreAdminStatus();
  if (status.configured) {
    throw new Error(
      `the restore-admin account is configured but unusable (${status.reason ?? 'unknown problem'})`,
    );
  }
  return adminDatabaseUrl();
}

async function scratchAdminEnv(): Promise<NodeJS.ProcessEnv> {
  const connectionString = await scratchAdminConnectionString();
  return connectionEnv(connectionString);
}

export async function dropDatabaseIfExists(name: string): Promise<void> {
  if (!selfCreatedScratchName(name)) {
    throw new Error(
      `refusing to drop database "${name}": only the scratch databases this program creates may be removed`,
    );
  }
  const connectionString = await scratchAdminConnectionString();
  try {
    await withPgClient({ connectionString }, async (client) => {
      await client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    });
  } catch {
    // An older PostgreSQL has no WITH (FORCE); try the plain form.
    await withPgClient({ connectionString }, async (client) => {
      await client.query(`DROP DATABASE IF EXISTS "${name}"`);
    });
  }
}

export async function createScratchDatabase(name: string): Promise<void> {
  if (!selfCreatedScratchName(name)) {
    throw new Error(
      `refusing to create database "${name}": scratch names must look like kayan_restore_check_…`,
    );
  }
  const connectionString = await scratchAdminConnectionString();
  await withPgClient({ connectionString }, async (client) => {
    await client.query(`CREATE DATABASE "${name}"`);
  });
}

/// The libpq environment for tools (pg_restore) that must reach a scratch
/// database. Same account rules as the scratch lifecycle above.
export async function scratchToolEnv(): Promise<NodeJS.ProcessEnv> {
  return scratchAdminEnv();
}

/**
 * Rehearsal evidence: the restored scratch database must actually hold the
 * shape the archive promised — the tables and the constraints. An archive
 * that "restored" into an empty database is not a restore.
 */
export async function verifyRestoredShape(
  database: string,
  expected: { tables: number; constraints: number },
): Promise<{ tables: number; constraints: number; ok: boolean; detail: string }> {
  const connectionString = await scratchConnectionStringFor(database);
  return withPgClient({ connectionString }, async (client) => {
    const tables = await client.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM pg_tables WHERE schemaname = 'public'",
    );
    const constraints = await client.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM pg_constraint WHERE connamespace = 'public'::regnamespace",
    );
    const actualTables = Number(tables.rows[0]?.n ?? 0);
    const actualConstraints = Number(constraints.rows[0]?.n ?? 0);
    // Fail closed: the archive promised a shape and the rehearsal must hold it.
    const ok =
      actualTables >= expected.tables &&
      (expected.constraints === 0 || actualConstraints >= expected.constraints);
    return {
      tables: actualTables,
      constraints: actualConstraints,
      ok,
      detail: ok
        ? `the rehearsal database holds ${actualTables} tables and ${actualConstraints} constraints`
        : `the rehearsal database holds ${actualTables} tables/${actualConstraints} constraints ` +
          `but the archive promised ${expected.tables}/${expected.constraints}`,
    };
  });
}

export async function scratchConnectionStringFor(database: string): Promise<string> {
  if (!selfCreatedScratchName(database)) {
    throw new Error('refusing to name a scratch database that');
  }
  const base = await scratchAdminConnectionString();
  return databaseUrlFor(database, base);
}

/// ─────────────────────────────────────────────────────── dump and restore

/// `snapshot` is a snapshot id exported by an open transaction, so the dump sees exactly the data that transaction counted.
export async function pgDumpToFile(target: string, snapshot?: string): Promise<void> {
  if (!process.env.DATABASE_URL) {
    throw new Error('This server has no DATABASE_URL, so there is no database to dump.');
  }
  const tools = await findPgTools();
  if (!tools.pgDump) {
    throw new Error(
      'pg_dump was not found on this machine, so no backup can be written here. ' +
        'Set KAYAN_PG_DUMP to the pg_dump of the PostgreSQL this database uses.',
    );
  }
  await runCapture(
    tools.pgDump,
    [
      '--format=custom',
      '--exclude-schema=kayan_restore_control',
      '--no-owner',
      '--no-privileges',
      '--no-password',
      ...(snapshot ? [`--snapshot=${snapshot}`] : []),
      `--file=${target}`,
      `--dbname=${cleanDatabaseUrl(process.env.DATABASE_URL as string)}`,
    ],
    30 * 60_000,
  );
}

/**
 * The connection a restore into `database` has to use.
 *
 * A rehearsal database was created by the isolated restore-rehearsal account,
 * so the archive is put back by that same account: the application login owns
 * nothing there and PostgreSQL answers "permission denied for database". Any
 * other database - the live one above all - keeps the runtime connection, so
 * the rehearsal credential never reaches it.
 */
export async function restoreTargetConnection(database: string): Promise<string> {
  return selfCreatedScratchName(database)
    ? databaseUrlFor(database, await scratchAdminConnectionString())
    : databaseUrlFor(database);
}

export async function pgRestoreInto(database: string, dumpPath: string): Promise<void> {
  const tools = await findPgTools();
  if (!tools.pgRestore) {
    throw new Error(
      'pg_restore was not found on this machine, so a backup cannot be restored here. ' +
        'Set KAYAN_PG_RESTORE to the pg_restore of the PostgreSQL this database uses.',
    );
  }
  if (database === databaseNameFrom()) {
    await runRestoreTool({ command: tools.pgRestore, args: [
      '--exit-on-error', '--no-owner', '--no-privileges', '--no-password',
      `--dbname=${database}`, dumpPath,
    ], timeout: 30 * 60_000, env: { ...process.env, ...connectionEnv() } });
    return;
  }
  const target = await restoreTargetConnection(database);
  await runCapture(
    tools.pgRestore,
    [
      '--exit-on-error',
      '--no-owner',
      '--no-privileges',
      '--no-password',
      `--dbname=${cleanDatabaseUrl(target)}`,
      dumpPath,
    ],
    30 * 60_000,
  );
}

/// How many objects `pg_restore --list` finds. Zero means the archive is
/// empty; a non-zero answer also proves the tool can read the whole table of
/// contents, which catches truncation.
export async function dumpEntries(dumpPath: string): Promise<number> {
  const tools = await findPgTools();
  if (!tools.pgRestore) {
    throw new Error('pg_restore was not found on this machine, so a dump cannot be checked here.');
  }
  const listing = await runCapture(tools.pgRestore, ['--list', dumpPath], 5 * 60_000);
  return listing
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith(';')).length;
}

/// The schemas an archive says it will create, in the order the archive names
/// them. `pg_restore --list` prints one line per object and a schema line
/// carries the type word SCHEMA, followed by the owner.
export function parseDumpSchemas(listing: string): string[] {
  const names: string[] = [];
  for (const line of listing.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith(';')) continue;
    const match = /^\d+;\s+\d+\s+\d+\s+SCHEMA\s+-\s+(.*)$/.exec(trimmed);
    if (!match) continue;
    const name = schemaNameFromEntry(match[1].trim());
    if (name) names.push(name);
  }
  return names;
}

/// A schema name from one `pg_restore --list` schema entry: the quoted name
/// when PostgreSQL quoted it, else everything before the trailing owner.
function schemaNameFromEntry(rest: string): string {
  if (rest.startsWith('"')) {
    let name = '';
    for (let index = 1; index < rest.length; index += 1) {
      const character = rest[index];
      if (character === '"') {
        if (rest[index + 1] === '"') { name += '"'; index += 1; continue; }
        return name;
      }
      name += character;
    }
    return name;
  }
  const ownerAt = rest.lastIndexOf(' ');
  return ownerAt === -1 ? rest : rest.slice(0, ownerAt).trim();
}

/// Schemas a restore must never drop: PostgreSQL's own, and the restore
/// control schema, which the archive does not carry and the guard reads.
const PROTECTED_SCHEMAS = new Set(['pg_catalog', 'information_schema', 'pg_toast', 'kayan_restore_control']);

function isProtectedSchema(name: string): boolean {
  return PROTECTED_SCHEMAS.has(name) || name.startsWith('pg_temp_') || name.startsWith('pg_toast_temp_');
}

/// The schemas to remove before restoring `schemas`, de-duplicated and without
/// the protected ones. Empty names are refused rather than quoted.
///
/// `public` is always among them: a dump of a database whose public schema is
/// the default one does not carry it, so an archive alone cannot say that the
/// schema the restored tables land in has to be emptied first.
export function schemasToDropBeforeRestore(schemas: string[]): string[] {
  const seen = new Set<string>();
  const drop: string[] = ['public'];
  seen.add('public');
  for (const name of schemas) {
    if (!name || isProtectedSchema(name) || seen.has(name)) continue;
    seen.add(name);
    drop.push(name);
  }
  return drop;
}

function quoteIdentifier(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/// Drops the schemas the archive is about to create, so the archive recreates
/// them. A restore replaces the whole database: anything left behind makes the
/// archive's own `CREATE SCHEMA` collide, and `--exit-on-error` stops there.
/// The public schema is always recreated, because a dump of a database whose
/// public schema is the default one does not carry it.
export async function dropSchemasBeforeRestore(schemas: string[]): Promise<string[]> {
  const drop = schemasToDropBeforeRestore(schemas);
  const statements = drop.map((name) => `DROP SCHEMA IF EXISTS ${quoteIdentifier(name)} CASCADE;`);
  statements.push('CREATE SCHEMA IF NOT EXISTS public;');
  await executeSql(statements.join(' '));
  return drop;
}

/// The schemas the archive at `dumpPath` will create.
export async function dumpSchemas(dumpPath: string): Promise<string[]> {
  const tools = await findPgTools();
  if (!tools.pgRestore) {
    throw new Error('pg_restore was not found on this machine, so an archive cannot be read here.');
  }
  const listing = await runCapture(tools.pgRestore, ['--list', dumpPath], 5 * 60_000);
  return parseDumpSchemas(listing);
}

/// Confirms a file starts with the custom-format magic bytes.
export async function hasCustomMagic(path: string): Promise<boolean> {
  const handle = await open(path, 'r').catch(() => null);
  if (!handle) return false;
  try {
    const head = Buffer.alloc(5);
    const read = await handle.read(head, 0, 5, 0);
    return read.bytesRead === 5 && head.equals(CUSTOM_MAGIC);
  } finally {
    await handle.close();
  }
}

/// Safely lists the files under the uploads folder: regular files only, no
/// links, no hidden temporary files, bounded in number.
export async function listUserFiles(
  root: string,
  limits = { maxFiles: 200_000, maxTotalBytes: 12 * 1024 * 1024 * 1024 },
): Promise<Array<{ relative: string; absolute: string; bytes: number }>> {
  const found: Array<{ relative: string; absolute: string; bytes: number }> = [];
  let total = 0;
  const walk = async (folder: string, prefix: string): Promise<void> => {
    let entries: string[];
    try {
      entries = await readdir(folder);
    } catch {
      return;
    }
    for (const name of entries.sort()) {
      const absolute = join(folder, name);
      const relative = prefix ? `${prefix}/${name}` : name;
      let info;
      try {
        info = await stat(absolute);
      } catch {
        continue;
      }
      if (info.isSymbolicLink()) continue;
      if (info.isDirectory()) {
        await walk(absolute, relative);
        continue;
      }
      if (!info.isFile()) continue;
      if (name.startsWith('.') || /\.(tmp|partial|lock)$/i.test(name)) continue;
      total += info.size;
      if (found.length >= limits.maxFiles || total > limits.maxTotalBytes) {
        throw new Error(
          'the uploads folder holds more data than a single backup may carry; ' +
            'move older attachments out of the uploads folder and try again',
        );
      }
      found.push({ relative, absolute, bytes: info.size });
    }
  };
  await walk(root, '');
  return found;
}

/// Copies a directory tree to a new place, used to keep the pre-restore files
/// reachable after a restore swaps the uploads folder.
export async function copyTree(source: string, destination: string): Promise<number> {
  let copied = 0;
  const walk = async (folder: string, prefix: string): Promise<void> => {
    let entries: string[];
    try {
      entries = await readdir(folder);
    } catch {
      return;
    }
    for (const name of entries) {
      const absolute = join(folder, name);
      const relative = prefix ? `${prefix}/${name}` : name;
      const info = await stat(absolute);
      if (info.isSymbolicLink()) continue;
      if (info.isDirectory()) {
        await walk(absolute, relative);
        continue;
      }
      if (!info.isFile()) continue;
      const target = join(destination, relative);
      await mkdir(join(target, '..'), { recursive: true });
      await writeFile(target, await readFile(absolute));
      copied += 1;
    }
  };
  await mkdir(destination, { recursive: true });
  await walk(source, '');
  return copied;
}

/// A file inside the backup directory, refusing anything that is not a simple
/// file name there.
export function safeBackupPath(name: string, roots: string[]): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) {
    throw new Error('that is not a backup file name');
  }
  for (const root of roots) {
    const base = resolve(root);
    const target = resolve(base, name);
    if (!target.startsWith(base + sep)) continue;
    if (existsSync(target)) return target;
  }
  return resolve(roots[0], name);
}

export async function removeIfExists(path: string): Promise<void> {
  await unlink(path).catch(() => {});
}

export function directorySize(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}
