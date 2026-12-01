import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { assertAdminCredentialsForInstalledBuild, isPackagedRuntime } from './packaged-runtime';

describe('the installed build never seeds the development administrator', () => {
  let root: string;
  let seedDir: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'kayan-app-'));
    seedDir = join(root, 'backend', 'dist', 'prisma');
    mkdirSync(seedDir, { recursive: true });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('recognises an installed layout by the manifest at the application root, and a checkout without it', () => {
    expect(isPackagedRuntime(seedDir)).toBe(false);
    writeFileSync(join(root, 'runtime-manifest.json'), '{}');
    expect(isPackagedRuntime(seedDir)).toBe(true);
  });

  it('refuses, in both languages and naming what to set, when no admin credentials are supplied', () => {
    expect(() => assertAdminCredentialsForInstalledBuild({}, true)).toThrow(/KAYAN_ADMIN_PASSWORD/);
    expect(() => assertAdminCredentialsForInstalledBuild({ KAYAN_ADMIN_USERNAME: 'owner' }, true)).toThrow(/KAYAN_ADMIN_USERNAME/);
    expect(() => assertAdminCredentialsForInstalledBuild({ KAYAN_ADMIN_PASSWORD: 'x' }, true)).toThrow(/لا يمكن/);
  });

  it('lets an installed build seed when the admin supplies both credentials', () => {
    expect(() => assertAdminCredentialsForInstalledBuild({ KAYAN_ADMIN_USERNAME: 'owner', KAYAN_ADMIN_PASSWORD: 'chosen' }, true)).not.toThrow();
  });

  it('leaves developer and CI seeding untouched: no manifest, no requirement', () => {
    expect(() => assertAdminCredentialsForInstalledBuild({}, false)).not.toThrow();
  });
});
