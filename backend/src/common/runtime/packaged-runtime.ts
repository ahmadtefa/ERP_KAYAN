import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

/// The installer writes runtime-manifest.json at the root of the installed
/// application ({app}\runtime-manifest.json), next to the backend folder. A
/// developer checkout and the CI jobs never have it, so its presence is the
/// narrowest signal that this code is running from an installed build.
/// `fromDir` is the directory of the compiled seed (dist/prisma): the
/// application root is three levels up.
export function isPackagedRuntime(fromDir: string): boolean {
  return existsSync(resolve(fromDir, '..', '..', '..', 'runtime-manifest.json'));
}

/// An installed build must never create the familiar development
/// administrator: without chosen credentials the seed stops before writing a
/// row, in both languages, and says what to set.
export function assertAdminCredentialsForInstalledBuild(
  env: Record<string, string | undefined>,
  packaged: boolean,
): void {
  if (!packaged) return;
  if (env.KAYAN_ADMIN_USERNAME?.trim() && env.KAYAN_ADMIN_PASSWORD) return;
  throw new Error(
    'لا يمكن إنشاء حساب المدير الافتراضي في نسخة مثبّتة. عيّن اسم المستخدم في KAYAN_ADMIN_USERNAME وكلمة المرور في KAYAN_ADMIN_PASSWORD ثم أعد المحاولة. / ' +
      'The default administrator cannot be created in an installed build. Set KAYAN_ADMIN_USERNAME and KAYAN_ADMIN_PASSWORD, then try again.',
  );
}
