import { assertPluginCompatible } from './plugin-compat';
import { parseManifest } from './plugin-manifest';

const manifest = parseManifest({
  id: 'manufacturing',
  nameAr: 'التصنيع',
  nameEn: 'Manufacturing',
  version: '2.1.0',
  pluginApi: 1,
  coreMin: '1.4.0',
  permissions: [],
  requires: [],
  migrations: [],
  screens: [],
});

describe('add-on compatibility', () => {
  it('accepts an add-on built for this program', () => {
    expect(() => assertPluginCompatible(manifest, '1.4.0')).not.toThrow();
    expect(() => assertPluginCompatible(manifest, '1.9.3')).not.toThrow();
  });

  it('refuses an add-on that needs a newer program, and names both versions and the fix', () => {
    try {
      assertPluginCompatible(manifest, '1.3.9');
      throw new Error('accepted');
    } catch (error) {
      const message = (error as Error).message;
      expect((error as { code?: string }).code).toBe('PLUGIN_CORE_TOO_OLD');
      expect(message).toContain('1.4.0');
      expect(message).toContain('1.3.9');
      expect(message).toContain('الإصلاح:');
      expect(message).toContain('حدّث البرنامج');
    }
  });

  it('refuses a package built for a different frame contract, and says which side to replace', () => {
    try {
      assertPluginCompatible({ ...manifest, pluginApi: 2 }, '1.4.0', 1);
      throw new Error('accepted');
    } catch (error) {
      const message = (error as Error).message;
      expect((error as { code?: string }).code).toBe('PLUGIN_API_MISMATCH');
      expect(message).toContain('واجهة إضافات رقم 2');
      expect(message).toContain('الإصلاح:');
    }
  });
});
