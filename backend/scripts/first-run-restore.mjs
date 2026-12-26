#!/usr/bin/env node
/**
 * Puts a complete backup back on a machine that has nothing on it yet.
 *
 * This is the program behind the "restore a backup" button on the first-run
 * screen. It runs before the server starts, because there is no account to
 * sign in with yet, and it never opens a network port: the file is chosen on
 * the machine and read on the machine.
 *
 * The work itself is the server's own restore code (dist/modules/backup/
 * system/first-run-restore.js) — one definition of what a valid backup is, not
 * two. This script only carries the answer back to the desktop shell.
 *
 * Environment:
 *   KAYAN_RESTORE_FILE     the .kayanbackup the person chose (required)
 *   KAYAN_UPLOAD_DIR       where uploaded files live (from the settings file)
 *   KAYAN_RESTORE_REPLACE  '1' when replacing the same company was confirmed
 *   DATABASE_URL           the database to load into
 *
 * Prints, for the shell:
 *   KAYAN-RESTORE-STATE=<restored|not-a-backup|newer-version|corrupt|other-company|needs-replace|failed>
 *   KAYAN-RESTORE-COMPANY=<code the file carries, when it could be read>
 *   KAYAN-RESTORE-MESSAGE-AR=<one line>
 *   KAYAN-RESTORE-MESSAGE-EN=<one line>
 *   KAYAN-RESTORE-DETAIL=<one line per detail>
 *
 * Exit code 0 only when the company and its data are in the database.
 */
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const backendDir = dirname(here);
const modulePath = join(backendDir, 'dist', 'modules', 'backup', 'system', 'first-run-restore.js');

const oneLine = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();

function announce(result) {
  console.log(`KAYAN-RESTORE-STATE=${result.code}`);
  console.log(`KAYAN-RESTORE-COMPANY=${oneLine(result.companyCode)}`);
  console.log(`KAYAN-RESTORE-MESSAGE-AR=${oneLine(result.messageAr)}`);
  console.log(`KAYAN-RESTORE-MESSAGE-EN=${oneLine(result.messageEn)}`);
  for (const detail of result.details ?? []) {
    console.log(`KAYAN-RESTORE-DETAIL=${oneLine(detail)}`);
  }
}

async function main() {
  const archivePath = (process.env.KAYAN_RESTORE_FILE ?? '').trim();
  if (!archivePath) {
    announce({
      code: 'not-a-backup',
      messageAr: 'مفيش ملف اتختار.',
      messageEn: 'No file was chosen.',
    });
    return 1;
  }
  if (!existsSync(archivePath)) {
    announce({
      code: 'not-a-backup',
      messageAr: 'الملف اللي اتختار مش موجود على الجهاز.',
      messageEn: 'The chosen file is not on this machine.',
    });
    return 1;
  }
  if (!existsSync(modulePath)) {
    announce({
      code: 'failed',
      messageAr: 'برنامج الاسترجاع مش موجود في النسخة المثبتة.',
      messageEn: 'The restore program is not in this build.',
    });
    return 1;
  }

  const { restoreFirstRun } = await import(pathToFileURL(modulePath).href);
  const result = await restoreFirstRun({
    archivePath,
    uploadsDir: (process.env.KAYAN_UPLOAD_DIR ?? '').trim(),
    replace: process.env.KAYAN_RESTORE_REPLACE === '1',
  });
  announce(result);
  return result.ok ? 0 : 1;
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    announce({
      code: 'failed',
      messageAr: 'حصل خطأ غير متوقع وأنا بسترجع الملف. القاعدة زي ما كانت.',
      messageEn: 'Something unexpected failed during the restore. The database is as it was.',
      details: [error instanceof Error ? error.message : String(error)],
    });
    process.exit(1);
  });
