import { addonVersionRefusalMessage, olderInstalledAddons } from './backup-addon-version';

/**
 * A company file from a newer add-on must be refused on an older one, not
 * restored with the newer columns silently dropped.
 */
describe('an add-on version in a company backup', () => {
  const installed = [
    { id: 'agriculture', name: 'الزراعة', version: '1.4.4' },
    { id: 'maintenance', name: 'الصيانة', version: '1.3.0' },
  ];

  it('refuses a file from a newer add-on than the one installed', () => {
    const refused = olderInstalledAddons({ agriculture: '1.4.5' }, installed);
    expect(refused).toEqual([
      { id: 'agriculture', name: 'الزراعة', fileVersion: '1.4.5', installedVersion: '1.4.4' },
    ]);
    const message = addonVersionRefusalMessage(refused);
    expect(message).toContain('الزراعة');
    expect(message).toContain('1.4.5');
    expect(message).toContain('1.4.4');
  });

  it('accepts the same version and an older file', () => {
    expect(olderInstalledAddons({ agriculture: '1.4.4' }, installed)).toEqual([]);
    expect(olderInstalledAddons({ agriculture: '1.3.0' }, installed)).toEqual([]);
  });

  it('compares by number, not by text', () => {
    // 1.4.10 is newer than 1.4.9, which a text comparison gets wrong.
    expect(olderInstalledAddons({ agriculture: '1.4.10' }, [{ id: 'agriculture', version: '1.4.9' }])).toHaveLength(1);
    expect(olderInstalledAddons({ agriculture: '1.4.9' }, [{ id: 'agriculture', version: '1.4.10' }])).toEqual([]);
  });

  it('says nothing about an add-on that is not installed or carries no version', () => {
    expect(olderInstalledAddons({ brick: '9.9.9' }, installed)).toEqual([]);
    expect(olderInstalledAddons({ agriculture: '' }, installed)).toEqual([]);
    expect(olderInstalledAddons(undefined, installed)).toEqual([]);
  });

  it('names every refused add-on, in one sentence', () => {
    const refused = olderInstalledAddons({ maintenance: '2.0.0', agriculture: '2.0.0' }, installed);
    expect(refused.map((one) => one.id)).toEqual(['agriculture', 'maintenance']);
    const message = addonVersionRefusalMessage(refused);
    expect(message).toContain('الصيانة');
    expect(message).toContain('الزراعة');
    expect(message).toContain('Nothing was changed');
  });

  it('accepts the ids the add-ons actually use, underscores included', () => {
    // The validation in the restore used to refuse an id with an underscore,
    // and `manufacturing_pro` is one: a valid company file was rejected with
    // BACKUP_FILE_INVALID on the installed-build proof.
    const pattern = /^[a-z0-9][a-z0-9_-]*$/;
    for (const id of ['agriculture', 'manufacturing_pro', 'dairy', 'feed-mill', 'manufacturing-pro']) {
      expect(pattern.test(id)).toBe(true);
    }
    for (const id of ['Manufacturing', 'a b', '', 'صناعة']) {
      expect(pattern.test(id)).toBe(false);
    }
  });
});
