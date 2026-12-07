import { gzipSync } from 'node:zlib';

import { PluginPackageError, readPluginPackage, writePluginPackage } from './plugin-package';
import { parseManifest } from './plugin-manifest';

const manifest = parseManifest({
  id: 'manufacturing',
  nameAr: 'التصنيع',
  nameEn: 'Manufacturing',
  version: '1.0.0',
  pluginApi: 1,
  coreMin: '1.0.0',
  permissions: [{ code: 'plugin.manufacturing.view', nameAr: 'عرض', nameEn: 'View' }],
  requires: [],
  migrations: ['0001_init.sql'],
  screens: [],
});

const files = {
  'plugin.js': 'module.exports = { activate: () => ({ routes: [] }) };',
  'migrations/0001_init.sql': 'CREATE TABLE IF NOT EXISTS items (id uuid primary key);',
};

describe('the .kplugin package', () => {
  it('round-trips a package', () => {
    const parsed = readPluginPackage(writePluginPackage(manifest, files));
    expect(parsed.manifest.id).toBe('manufacturing');
    expect(parsed.files['migrations/0001_init.sql']).toContain('CREATE TABLE');
  });

  it('refuses a file that is not gzip, and says where to get a good one', () => {
    try {
      readPluginPackage(Buffer.from('not a package'));
      throw new Error('accepted');
    } catch (error) {
      expect(error).toBeInstanceOf(PluginPackageError);
      expect((error as Error).message).toContain('الإصلاح:');
    }
  });

  it('refuses a package without code', () => {
    const buffer = gzipSync(Buffer.from(JSON.stringify({ format: 1, manifest, files: { 'migrations/0001_init.sql': 'select 1;' } })));
    expect(() => readPluginPackage(buffer)).toThrow(/plugin\.js/);
  });

  it('refuses a package whose manifest lists a migration it does not carry', () => {
    const buffer = gzipSync(Buffer.from(JSON.stringify({ format: 1, manifest, files: { 'plugin.js': files['plugin.js'] } })));
    expect(() => readPluginPackage(buffer)).toThrow(/0001_init\.sql/);
  });

  it('refuses a file name that climbs out of the add-on folder', () => {
    const buffer = gzipSync(
      Buffer.from(JSON.stringify({ format: 1, manifest, files: { ...files, '../evil.js': 'x' } })),
    );
    expect(() => readPluginPackage(buffer)).toThrow(/مسار ملف غير آمن/);
  });

  it('refuses an unknown package format and says to update the program', () => {
    const buffer = gzipSync(Buffer.from(JSON.stringify({ format: 9, manifest, files })));
    try {
      readPluginPackage(buffer);
      throw new Error('accepted');
    } catch (error) {
      expect((error as { code?: string }).code).toBe('PLUGIN_PACKAGE_BAD_FORMAT');
      expect((error as Error).message).toContain('حدّث البرنامج');
    }
  });
});
