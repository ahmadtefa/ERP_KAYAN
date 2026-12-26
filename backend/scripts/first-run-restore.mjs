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
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const backendDir = dirname(here);
const modulePath = [
  join(backendDir, 'dist', 'src', 'modules', 'backup', 'system', 'first-run-restore.js'),
  join(backendDir, 'dist', 'modules', 'backup', 'system', 'first-run-restore.js'),
].find((candidate) => existsSync(candidate));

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

/// Sends a company file (JSON) to the server's own restore route.
///
/// Nothing is re-implemented here: the server validates the file, decides
/// whether the company is empty enough to take it, writes the safety copy and
/// does the import exactly as it does for the backup screen. The only thing
/// this adds is the sign-in that a first-run machine has just created.
async function importCompanyFile(archivePath) {
  const base = (process.env.KAYAN_API_BASE ?? '').trim().replace(/\/$/, '');
  const username = (process.env.KAYAN_ADMIN_USERNAME ?? '').trim();
  const password = process.env.KAYAN_ADMIN_PASSWORD ?? '';
  if (!base || !username || !password) {
    announce({
      code: 'failed',
      messageAr: 'مش قادر أدخل على البرنامج علشان أرجّع ملف الشركة.',
      messageEn: 'The program could not be signed in to, so the company file was not imported.',
    });
    return 1;
  }

  const login = await fetch(`${base}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  }).catch(() => null);
  const session = login && login.ok ? await login.json().catch(() => null) : null;
  const token = session?.accessToken ?? session?.access_token ?? session?.token;
  if (!token) {
    announce({
      code: 'failed',
      messageAr: 'الشركة اتعملت، لكن الدخول فشل فملف الشركة ما اترجعش.',
      messageEn: 'The company was created, but signing in failed so the company file was not imported.',
    });
    return 1;
  }

  const form = new FormData();
  const bytes = await readFile(archivePath);
  form.append('file', new Blob([bytes], { type: 'application/json' }), 'company.json');
  const response = await fetch(`${base}/backup/restore?replace=true`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    body: form,
  }).catch(() => null);
  const body = response ? await response.json().catch(() => null) : null;

  if (response?.ok) {
    const written = body?.written && typeof body.written === 'object' ? Object.keys(body.written).length : 0;
    announce({
      ok: true,
      code: 'restored',
      messageAr: 'تم إنشاء الشركة واسترجاع بياناتها من الملف. سجّل الدخول باسم المستخدم وكلمة السر اللي كتبتهم. مستخدمو الملف هيرجعوا بعد تفعيل مفتاح الشركة.',
      messageEn: 'The company was created and its data restored from the file. Sign in with the username and password you chose. The file’s own users return once the company’s activation key is applied.',
      companyCode: body?.companyId ? String(body.companyId) : undefined,
      details: [`tables ${written}`, `rows ${body?.total ?? '?'}`],
    });
    return 0;
  }

  announce({
    code: 'failed',
    messageAr: body?.message ?? 'ملف الشركة ما اترجعش. الشركة اتعملت وبياناتها زي ما هي.',
    messageEn: body?.detail ?? 'The company file was not imported. The company was created and is otherwise unchanged.',
    details: [String(body?.code ?? response?.status ?? '')],
  });
  return 1;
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
  // A company file is imported by the running server, through the same route
  // the backup screen uses: the company and its first administrator already
  // exist by then (the shell created them), so the file has somewhere to go.
  if ((process.env.KAYAN_RESTORE_MODE ?? '') === 'import-company-file') {
    return importCompanyFile(archivePath);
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
