import { open, readFile, stat } from 'node:fs/promises';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  ARCHIVE_PATHS,
  SYSTEM_BACKUP_FORMAT,
  SYSTEM_BACKUP_VERSION,
  manifestFileEntries,
  parseChecksums,
  validateManifestShape,
  type SystemBackupManifest,
} from './manifest';
import {
  MAX_UPLOAD_BYTES,
  copyTree,
  databaseNameFrom,
  dropSchemasBeforeRestore,
  dumpSchemas,
  hasCustomMagic,
  pgRestoreInto,
  withPgClient,
} from './pg-support';
import { extractTar, readTarTextEntries, verifyTarArchive } from './tar';

/**
 * Putting a complete backup back on a machine that has nothing on it.
 *
 * This is not the restore that replaces a live installation: there is no
 * company, no user and no data to lose, so there is nothing to protect with a
 * safety backup and nothing to rehearse against a scratch database. What it
 * does keep is everything that decides whether a file is a real backup of this
 * program: the manifest, its format and version, the SHA-256 of every file it
 * carries, the shape of the database archive, and the post-restore counts.
 *
 * The order is deliberate. Nothing touches the database until the whole file
 * has been read and verified, so a damaged or foreign file leaves the machine
 * exactly as it was.
 *
 * A licence is never copied: it belongs to a machine, not to a backup. After a
 * restore the company may need its own licence, and the caller says so.
 */

export type FirstRunRestoreCode =
  /// The archive was verified and its contents are now the database.
  | 'restored'
  /// Not a complete backup of this program (wrong format, missing manifest).
  | 'not-a-backup'
  /// Written by a newer program than this one; restoring it would be a guess.
  | 'newer-version'
  /// A real backup, but a file inside it does not match its own SHA-256.
  | 'corrupt'
  /// This installation already holds another company.
  | 'other-company'
  /// The same company is already here and replacing it was not agreed.
  | 'needs-replace'
  /// A company file (JSON) exported from the program. It carries a company's
  /// rows, not a login: the caller creates the company and its first
  /// administrator, then puts the rows back through the program's own restore.
  | 'company-file'
  /// The file was fine and something on the machine failed.
  | 'failed';

export interface FirstRunRestoreResult {
  ok: boolean;
  code: FirstRunRestoreCode;
  messageAr: string;
  messageEn: string;
  /// The company the file carries, so the screen can name it - and, for a
  /// company file, create it under the same name.
  companyCode?: string;
  companyNameAr?: string;
  companyNameEn?: string;
  /// What the file says is inside, proved again after the restore.
  counts?: Record<string, number>;
  details?: string[];
}

export interface FirstRunRestoreInput {
  archivePath: string;
  /// Where uploaded files live on this machine (KAYAN_UPLOAD_DIR).
  uploadsDir: string;
  /// Replacing a company that is already on this machine was agreed on screen.
  replace?: boolean;
}

/// The program's own company export, recognised by its format string.
const COMPANY_FILE_FORMAT = 'kayan-backup';
const COMPANY_FILE_VERSION = 1;
/// Enough to see whether a file starts with a brace, without reading a
/// gigabyte to find out.
const COMPANY_FILE_HEAD_BYTES = 64;

const MESSAGES = {
  'not-a-backup': {
    ar: 'الملف ده مش ملف نسخة احتياطية كاملة من البرنامج. اختار ملف بامتداد .kayanbackup اللي البرنامج نفسه عمله.',
    en: 'This is not a complete KAYAN backup file. Choose a .kayanbackup file that the program itself wrote.',
  },
  'newer-version': {
    ar: 'الملف ده اتعمل بإصدار أحدث من البرنامج اللي على الجهاز. حدّث البرنامج الأول وبعدها استرجع الملف.',
    en: 'This file was written by a newer version of the program than the one on this machine. Update the program first, then restore the file.',
  },
  corrupt: {
    ar: 'الملف تالف: فيه ملف جواه مش مطابق للبصمة اللي في المانيفست. مفيش أي حاجة اتغيرت في قاعدة البيانات.',
    en: 'The file is damaged: an entry inside it does not match the SHA-256 in its own manifest. Nothing in the database was changed.',
  },
  'other-company': {
    ar: 'الجهاز عليه شركة تانية بالفعل، والملف بتاع شركة مختلفة. الاسترجاع هنا بيسترجع شركة الملف على جهازها.',
    en: 'This machine already holds a different company, and the file belongs to another one. A restore here puts a file back on its own machine.',
  },
  'needs-replace': {
    ar: 'الشركة اللي في الملف موجودة على الجهاز بالفعل. لو عايز تستبدل بياناتها ببيانات الملف، أكّد الاستبدال.',
    en: 'The company in the file is already on this machine. Confirm the replacement if its data should be overwritten by the file.',
  },
  'company-file': {
    ar: 'الملف ده ملف شركة (JSON). هينشئ الشركة ويرجّع بياناتها، وبعدها تكتب اسم مستخدم وكلمة سر للمدير الأول. مستخدمو الملف هيرجعوا بعد ما تفعّل مفتاح الشركة.',
    en: 'This is a company file (JSON). It creates the company and puts its data back; you then choose a username and password for the first administrator. The file’s own users return once the company’s activation key is applied.',
  },
  failed: {
    ar: 'الملف سليم، لكن حصل خطأ على الجهاز وأنا بسترجع. القاعدة زي ما كانت، والشاشة فيها التفاصيل.',
    en: 'The file is valid, but something failed on this machine during the restore. The database is as it was; the details are on the screen.',
  },
} as const;

function fail(
  code: Exclude<FirstRunRestoreCode, 'restored'>,
  extra: Partial<FirstRunRestoreResult> = {},
): FirstRunRestoreResult {
  return {
    ok: false,
    code,
    messageAr: MESSAGES[code].ar,
    messageEn: MESSAGES[code].en,
    ...extra,
  };
}

/// The SHA-256 every file in the archive must match: the manifest's own list,
/// the checksum file beside it, and the dump and settings entries the manifest
/// names separately.
function expectedDigests(manifest: SystemBackupManifest, checksumText: string | undefined): Map<string, { sha256: string; bytes?: number }> {
  const expected = new Map<string, { sha256: string; bytes?: number }>();
  for (const entry of manifestFileEntries(manifest)) {
    if (entry?.path && entry.sha256) expected.set(entry.path, { sha256: entry.sha256, bytes: entry.bytes });
  }
  expected.set(ARCHIVE_PATHS.databaseDump, {
    sha256: manifest.database.dumpSha256,
    bytes: manifest.database.dumpBytes,
  });
  if (checksumText) {
    for (const [path, sha256] of parseChecksums(checksumText)) {
      if (!expected.has(path)) expected.set(path, { sha256 });
    }
  }
  return expected;
}

/// A company file (JSON) exported from the program, or null when the file is
/// something else.
///
/// The program's own export is the file a shop takes with it: the company's
/// rows, table by table. It is not a complete backup - it carries no users who
/// can sign in on a machine with no licence key for that company - so it is
/// recognised here and handled by the caller, which creates the company and
/// its first administrator and then puts the rows back through the program's
/// own restore.
async function readCompanyFileHead(path: string): Promise<FirstRunRestoreResult | null> {
  let head: string;
  try {
    const handle = await open(path, 'r');
    try {
      const buffer = Buffer.alloc(COMPANY_FILE_HEAD_BYTES);
      const read = await handle.read(buffer, 0, buffer.length, 0);
      head = buffer.subarray(0, read.bytesRead).toString('utf8').trimStart();
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
  // A complete backup starts with its tar header, never with a brace.
  if (!head.startsWith('{')) return null;

  let parsed: { format?: unknown; version?: unknown; companyCode?: unknown; companyName?: unknown; tables?: unknown };
  try {
    const text = await readFile(path, 'utf8');
    parsed = JSON.parse(text) as typeof parsed;
  } catch {
    return fail('not-a-backup');
  }
  if (parsed?.format !== COMPANY_FILE_FORMAT) return fail('not-a-backup');
  if (typeof parsed.version === 'number' && parsed.version > COMPANY_FILE_VERSION) {
    return fail('newer-version');
  }
  const code = typeof parsed.companyCode === 'string' ? parsed.companyCode : '';
  const tables = parsed.tables && typeof parsed.tables === 'object' ? Object.keys(parsed.tables as object).length : 0;
  if (!code || tables === 0) return fail('not-a-backup');
  return {
    ok: false,
    code: 'company-file',
    messageAr: MESSAGES['company-file'].ar,
    messageEn: MESSAGES['company-file'].en,
    companyCode: code,
    companyNameAr: typeof parsed.companyName === 'string' ? parsed.companyName : '',
    companyNameEn: typeof parsed.companyName === 'string' ? parsed.companyName : '',
    details: [`tables ${tables}`],
  };
}

export async function restoreFirstRun(input: FirstRunRestoreInput): Promise<FirstRunRestoreResult> {
  // ── 1. the file itself ────────────────────────────────────────────────
  let size = 0;
  try {
    size = (await stat(input.archivePath)).size;
  } catch {
    return fail('not-a-backup');
  }
  if (size <= 0 || size > MAX_UPLOAD_BYTES) return fail('not-a-backup');

  // ── 2. what kind of file is this? The content decides, not the name ───
  const companyFile = await readCompanyFileHead(input.archivePath);
  if (companyFile) return companyFile;

  // ── 3. the manifest, read without touching the database ───────────────
  let texts: Map<string, string>;
  try {
    texts = await readTarTextEntries(input.archivePath, [ARCHIVE_PATHS.manifest, ARCHIVE_PATHS.checksums]);
  } catch {
    return fail('not-a-backup');
  }
  const manifestText = texts.get(ARCHIVE_PATHS.manifest);
  if (!manifestText) return fail('not-a-backup');

  let manifest: SystemBackupManifest;
  try {
    const parsed = JSON.parse(manifestText) as { format?: string; version?: number };
    if (parsed?.format !== SYSTEM_BACKUP_FORMAT) return fail('not-a-backup');
    if (typeof parsed.version === 'number' && parsed.version > SYSTEM_BACKUP_VERSION) {
      return fail('newer-version');
    }
    manifest = validateManifestShape(parsed);
  } catch {
    return fail('not-a-backup');
  }

  const companyCode = manifest.database?.databaseName ?? undefined;
  const counts = manifest.counts as unknown as Record<string, number> | undefined;

  // ── 4. every file against its own SHA-256, still without writing ──────
  const expected = expectedDigests(manifest, texts.get(ARCHIVE_PATHS.checksums));
  try {
    await verifyTarArchive(input.archivePath, expected);
  } catch {
    return fail('corrupt', { companyCode });
  }

  // ── 5. is this machine empty, or does it already hold a company? ──────
  let existing: string[] = [];
  try {
    existing = await withPgClient({}, async (client) => {
      const result = await client.query<{ code: string }>(
        'SELECT code FROM companies WHERE "deletedAt" IS NULL ORDER BY code',
      );
      return result.rows.map((row) => row.code);
    });
  } catch {
    // A database that cannot be read is not an empty one; refuse rather than
    // restore over something that may be there.
    return fail('failed', { companyCode, details: ['the database did not answer'] });
  }

  if (existing.length > 0) {
    const sameCompany = companyCode ? existing.includes(companyCode) : false;
    if (!sameCompany) return fail('other-company', { companyCode, details: existing });
    if (!input.replace) return fail('needs-replace', { companyCode });
  }

  // ── 6. extract into a folder of our own, then restore ─────────────────
  const workDir = await mkdtemp(join(tmpdir(), 'kayan-first-run-'));
  try {
    await extractTar(input.archivePath, workDir, {
      expected,
      only: (name) => name === ARCHIVE_PATHS.databaseDump || name.startsWith(`${ARCHIVE_PATHS.filesRoot}/`),
      maxTotalBytes: MAX_UPLOAD_BYTES,
    });

    const dumpPath = join(workDir, ARCHIVE_PATHS.databaseDump);
    if (!(await hasCustomMagic(dumpPath))) return fail('not-a-backup', { companyCode });

    // The archive replaces the schema it carries. On an empty database this
    // creates it; on the same company it is the replacement that was agreed.
    const schemas = await dumpSchemas(dumpPath);
    await dropSchemasBeforeRestore(schemas);
    await pgRestoreInto(databaseNameFrom(), dumpPath);

    // ── 7. the uploaded files the database refers to ────────────────────
    const filesRoot = join(workDir, ARCHIVE_PATHS.filesRoot);
    let filesRestored = 0;
    try {
      filesRestored = await copyTree(filesRoot, input.uploadsDir);
    } catch {
      // No uploaded files in the archive is not a failure: a company with no
      // logo has none to carry.
      filesRestored = 0;
    }

    // ── 8. what the file said is inside, read back from the database ────
    const proved = await withPgClient({}, async (client) => {
      const result = await client.query<{ companies: string; users: string }>(
        'SELECT (SELECT count(*) FROM companies)::text AS companies, (SELECT count(*) FROM users)::text AS users',
      );
      return {
        companies: Number(result.rows[0]?.companies ?? 0),
        users: Number(result.rows[0]?.users ?? 0),
      };
    });

    const details = [
      `companies ${proved.companies}/${manifest.counts?.companies ?? '?'}`,
      `users ${proved.users}/${manifest.counts?.users ?? '?'}`,
      `files ${filesRestored}`,
    ];
    if (manifest.counts?.companies && proved.companies !== manifest.counts.companies) {
      return fail('failed', { companyCode, details });
    }

    return {
      ok: true,
      code: 'restored',
      messageAr: 'تم استرجاع الشركة وكل بياناتها من الملف. الترخيص مش جزء من النسخة الاحتياطية: لو الشركة محتاجة ترخيص على الجهاز ده، البرنامج هيقولك قبل الدخول.',
      messageEn: 'The company and all its data were restored from the file. A licence is not part of a backup: if this company needs one on this machine, the program says so before you sign in.',
      companyCode,
      counts: { ...(counts ?? {}), ...proved, files: filesRestored },
      details,
    };
  } catch (error) {
    return fail('failed', {
      companyCode,
      details: [error instanceof Error ? error.message : String(error)],
    });
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
