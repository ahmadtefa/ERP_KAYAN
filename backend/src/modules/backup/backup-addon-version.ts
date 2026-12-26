import { compareVersions } from '../../common/version';

/**
 * The add-on version a company file was written with, checked against the
 * version installed on the computer it is being restored into.
 *
 * A company file carries an add-on's rows as JSON, and the restore writes them
 * with `jsonb_populate_recordset`, which fills the columns the target table has
 * and silently drops every key it does not know. So a file written by a newer
 * add-on, restored on a computer with an older one, loses exactly the data the
 * newer version added - with no error, no warning and no way to tell afterwards
 * what was in those columns. The add-on is updated from its own Setup; until
 * then the restore is refused rather than half-done.
 *
 * A file that records no version (older files) and an add-on that is not
 * installed at all are not decided here: the per-table check names a missing
 * add-on, and a missing version proves nothing either way.
 */
export interface InstalledAddon {
  id: string;
  name?: string | null;
  version: string;
}

export interface AddonVersionRefusal {
  id: string;
  name: string;
  fileVersion: string;
  installedVersion: string;
}

/** Which add-ons this file carries that this computer has at an older version. */
export function olderInstalledAddons(
  fileAddons: Record<string, string> | undefined,
  installed: InstalledAddon[],
): AddonVersionRefusal[] {
  const byId = new Map(installed.map((row) => [row.id, row]));
  const refused: AddonVersionRefusal[] = [];
  for (const [id, fileVersion] of Object.entries(fileAddons ?? {})) {
    const row = byId.get(id);
    if (!row) continue;
    if (!fileVersion || !row.version) continue;
    if (compareVersions(row.version, fileVersion) >= 0) continue;
    refused.push({
      id,
      name: (row.name ?? '').trim() || id,
      fileVersion,
      installedVersion: row.version,
    });
  }
  return refused.sort((a, b) => a.id.localeCompare(b.id));
}

/** The sentence the shop reads, naming the add-on and both versions. */
export function addonVersionRefusalMessage(refused: AddonVersionRefusal[]): string {
  const list = refused
    .map((one) => `«${one.name}» (في النسخة ${one.fileVersion}، على البرنامج ${one.installedVersion})`)
    .join('، ');
  const english = refused
    .map((one) => `${one.id} (file ${one.fileVersion}, this computer ${one.installedVersion})`)
    .join('; ');
  return (
    `النسخة دي اتعملت بإصدار أحدث من الإضافة: ${list}. الإضافة على البرنامج أقدم، ` +
    'فالأعمدة اللي اتضافت في الإصدار الأحدث مالهاش مكان في الجدول وهتضيع من غير ما حد يقول. ' +
    'الإصلاح: حدّث الإضافة من ملف السيتاب بتاعها، وبعدها أعد الاستعادة. لم يتغير شيء. / ' +
    `This backup was written by a newer add-on: ${english}. The add-on installed here is older, ` +
    'so the columns the newer version added have nowhere to land and their values would be dropped silently. ' +
    'Update the add-on from its Setup, then restore again. Nothing was changed.'
  );
}
