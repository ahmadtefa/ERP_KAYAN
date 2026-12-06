/// The version of this program, as the tills compare themselves against.
///
/// It is written here, not read from package.json at run time, because the
/// packaged build ships a compiled dist without that file: a missing file
/// would silently compare an empty string. Keep it in step with
/// backend/package.json's version - a test asserts the two agree.
export const APP_VERSION = '0.1.0';

/// Compares two dotted versions ("1.2.10" against "1.2.9"). Negative when
/// `a` is older, zero when they are the same, positive when `a` is newer.
/// A part that is not a number counts as zero, so "1.2" and "1.2.0" agree.
export function compareVersions(a: string, b: string): number {
  const left = String(a ?? '').split('.');
  const right = String(b ?? '').split('.');
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const one = Number.parseInt(left[index] ?? '0', 10) || 0;
    const two = Number.parseInt(right[index] ?? '0', 10) || 0;
    if (one !== two) return one - two;
  }
  return 0;
}

/// The approved sentence for a till whose program is older than the minimum
/// this server accepts (409 v5.21, row 77), with both versions in it.
export function tillTooOldMessage(tillVersion: string, serverVersion: string): string {
  return `عدم توافق الإصدار: إصدار البرنامج على الجهاز (${tillVersion}) مش متوافق مع إصدار السيرفر (${serverVersion}). الترحيل متوقف لحد تحديث البرنامج.`;
}
