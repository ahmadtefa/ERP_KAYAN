import { appVersion } from '../modules/backup/system/manifest';

/**
 * The add-on frame's own contract number.
 *
 * A package declares which number it was built against. Bumping this is how a
 * future frame says "the shape of the plug-in contract changed" without
 * guessing from the program's release version, which moves for reasons that
 * have nothing to do with add-ons.
 */
export const PLUGIN_API_VERSION = 1;

/** The running program's version, read from its own package file. */
export function coreVersion(): string {
  return appVersion();
}

/**
 * Compares two `major.minor.patch` versions. A pre-release suffix (`-rc.1`) is
 * ignored: an add-on declaring `1.4.0` is compatible with `1.4.0-rc.1`, which
 * is what a release candidate needs to be testable.
 */
export function compareVersions(left: string, right: string): number {
  const parse = (value: string): number[] => {
    const base = String(value).trim().split('-')[0];
    const parts = base.split('.').map((part) => {
      const digits = /^\d+/.exec(part.trim());
      return digits ? Number(digits[0]) : 0;
    });
    while (parts.length < 3) parts.push(0);
    return parts.slice(0, 3);
  };
  const a = parse(left);
  const b = parse(right);
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}
