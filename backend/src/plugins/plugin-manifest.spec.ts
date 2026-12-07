import { PluginManifestError, parseManifest } from './plugin-manifest';

const base = {
  id: 'manufacturing',
  nameAr: 'التصنيع',
  nameEn: 'Manufacturing',
  version: '1.0.0',
  pluginApi: 1,
  coreMin: '1.0.0',
  permissions: [
    { code: 'plugin.manufacturing.view', nameAr: 'عرض التصنيع', nameEn: 'View manufacturing' },
  ],
  requires: [],
  migrations: ['0001_init.sql'],
  screens: [
    { id: 'boms', titleAr: 'قوايم المكونات', type: 'list', endpoint: 'boms' },
  ],
};

function refuse(patch: Record<string, unknown>): PluginManifestError {
  try {
    parseManifest({ ...base, ...patch });
  } catch (error) {
    if (error instanceof PluginManifestError) return error;
    throw error;
  }
  throw new Error('the manifest was accepted and should have been refused');
}

describe('plugin manifest', () => {
  it('accepts a complete manifest and keeps its requirements', () => {
    const manifest = parseManifest({ ...base, requires: ['inventory-core'] });
    expect(manifest.id).toBe('manufacturing');
    expect(manifest.requires).toEqual(['inventory-core']);
    expect(manifest.screens[0].endpoint).toBe('boms');
  });

  it('refuses an id that is not a plain name, and says what a name looks like', () => {
    const error = refuse({ id: 'Manufacturing Pack' });
    expect(error.code).toBe('PLUGIN_MANIFEST_BAD_ID');
    expect(error.message).toContain('حرف إنجليزي صغير');
  });

  it('refuses a missing name and names the field in Arabic', () => {
    const error = refuse({ nameAr: '   ' });
    expect(error.code).toBe('PLUGIN_MANIFEST_INCOMPLETE');
    expect(error.message).toContain('اسم الإضافة بالعربي');
  });

  it('refuses a version that is not major.minor.patch', () => {
    const error = refuse({ version: 'v1' });
    expect(error.code).toBe('PLUGIN_MANIFEST_BAD_VERSION');
    expect(error.message).toContain('1.2.3');
  });

  it('refuses a permission that could be mistaken for a core one', () => {
    const error = refuse({
      permissions: [{ code: 'inventory.view', nameAr: 'عرض', nameEn: 'View' }],
    });
    expect(error.code).toBe('PLUGIN_MANIFEST_BAD_PERMISSION');
    expect(error.message).toContain('plugin.manufacturing.');
  });

  it('refuses a permission that belongs to another add-on', () => {
    const error = refuse({
      permissions: [{ code: 'plugin.pos.view', nameAr: 'عرض', nameEn: 'View' }],
    });
    expect(error.code).toBe('PLUGIN_MANIFEST_BAD_PERMISSION');
  });

  it('refuses an add-on that requires itself', () => {
    const error = refuse({ requires: ['manufacturing'] });
    expect(error.code).toBe('PLUGIN_MANIFEST_BAD_ID');
    expect(error.message).toContain('تطلب نفسها');
  });

  it('refuses two screens with the same id', () => {
    const error = refuse({
      screens: [
        { id: 'boms', titleAr: 'أ', type: 'list', endpoint: 'boms' },
        { id: 'boms', titleAr: 'ب', type: 'list', endpoint: 'boms2' },
      ],
    });
    expect(error.code).toBe('PLUGIN_MANIFEST_BAD_SCREEN');
  });

  it('refuses a screen endpoint that tries to leave the add-on', () => {
    const error = refuse({
      screens: [{ id: 'boms', titleAr: 'أ', type: 'list', endpoint: '../core' }],
    });
    expect(error.code).toBe('PLUGIN_MANIFEST_BAD_SCREEN');
  });

  it('keeps a screen permission that the add-on declared, so the shell can gate the entry', () => {
    const manifest = parseManifest({
      ...base,
      screens: [
        {
          id: 'boms',
          titleAr: 'قوائم المواد',
          type: 'list',
          endpoint: 'boms',
          permission: 'plugin.manufacturing.view',
        },
      ],
    });
    expect(manifest.screens[0].permission).toBe('plugin.manufacturing.view');
  });

  it('refuses a screen that asks for a permission the add-on never declared', () => {
    const error = refuse({
      screens: [
        {
          id: 'boms',
          titleAr: 'قوائم المواد',
          type: 'list',
          endpoint: 'boms',
          permission: 'plugin.manufacturing.delete',
        },
      ],
    });
    expect(error.code).toBe('PLUGIN_MANIFEST_BAD_SCREEN');
    expect(error.message).toContain('plugin.manufacturing.delete');
  });

  it('accepts the core capability an add-on needs, and refuses one the frame does not offer', () => {
    const manifest = parseManifest({ ...base, coreCapabilities: ['journal.post'] });
    expect(manifest.coreCapabilities).toEqual(['journal.post']);

    const error = refuse({ coreCapabilities: ['payroll.run'] });
    expect(error.code).toBe('PLUGIN_MANIFEST_BAD_CAPABILITY');
    expect(error.message).toContain('payroll.run');
  });

  it('refuses a migration file name that is not numbered', () => {
    const error = refuse({ migrations: ['init.sql'] });
    expect(error.code).toBe('PLUGIN_MANIFEST_BAD_MIGRATION');
  });
});
