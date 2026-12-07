import { PluginManifest, PluginManifestError } from './plugin-manifest';
import { PLUGIN_API_VERSION, compareVersions } from './plugin-version';

/**
 * Refuses an add-on built for a different program, and says how to fix it.
 *
 * Two different things can be wrong, and they are not the same failure:
 *
 *  * the add-on speaks a different frame contract (`pluginApi`), which no
 *    version of the program can paper over - one side has to be replaced;
 *  * the add-on needs a newer program than the one installed (`coreMin`),
 *    which an update fixes.
 *
 * Both messages name the numbers involved, because "غير متوافق" alone leaves
 * the administrator with nothing to do next.
 */
export function assertPluginCompatible(
  manifest: PluginManifest,
  core: string,
  apiVersion: number = PLUGIN_API_VERSION,
): void {
  if (manifest.pluginApi !== apiVersion) {
    throw new PluginManifestError(
      'PLUGIN_API_MISMATCH',
      `الإضافة «${manifest.nameAr}» مبنية على واجهة إضافات رقم ${manifest.pluginApi}، ` +
        `والنسخة المثبتة من البرنامج بتتكلم واجهة رقم ${apiVersion}.\n` +
        `الإصلاح: حدّث البرنامج لنسخة أحدث من شاشة التحديثات ثم أعد تركيب الإضافة، ` +
        `أو اطلب من المورّد نسخة من الإضافة مبنية على واجهة رقم ${apiVersion}.`,
    );
  }

  if (compareVersions(core, manifest.coreMin) < 0) {
    throw new PluginManifestError(
      'PLUGIN_CORE_TOO_OLD',
      `الإضافة «${manifest.nameAr}» إصدار ${manifest.version} محتاجة برنامج إصدار ${manifest.coreMin} أو أحدث، ` +
        `والنسخة المثبتة ${core}.\n` +
        `الإصلاح: حدّث البرنامج من شاشة التحديثات ثم أعد تركيب الإضافة، ` +
        `أو اطلب من المورّد نسخة من الإضافة متوافقة مع ${core}.`,
    );
  }
}
