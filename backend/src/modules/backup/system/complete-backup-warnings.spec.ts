import { COMPLETE_BACKUP_WARNINGS } from './complete-backup.service';

/**
 * The warnings a complete backup hands back to the screen are read by the shop's
 * owner, in Arabic. A second English sentence under the Arabic one is not a
 * translation: it is a defect the operator sees every time the backup finishes
 * or is checked.
 */
describe('the warnings of a complete backup', () => {
  const produced = (): Array<[string, string]> => [
    ['noUploads', COMPLETE_BACKUP_WARNINGS.noUploads],
    ['noLicence', COMPLETE_BACKUP_WARNINGS.noLicence],
    ['noLicenceState', COMPLETE_BACKUP_WARNINGS.noLicenceState],
    ['olderArchive', COMPLETE_BACKUP_WARNINGS.olderArchive(12, 15)],
    ['versionMismatch', COMPLETE_BACKUP_WARNINGS.versionMismatch('0.1.0', '0.2.0')],
  ];

  it('are written in Arabic and carry no Latin line at all', () => {
    for (const [key, text] of produced()) {
      expect({ key, arabic: /[\u0600-\u06FF]/.test(text) }).toEqual({ key, arabic: true });
      expect({ key, latin: /[A-Za-z]/.test(text) }).toEqual({ key, latin: false });
      // The old defect was one string holding two languages around a slash.
      expect({ key, bilingual: text.includes(' / ') }).toEqual({ key, bilingual: false });
    }
  });

  it('says what the missing piece means, not only that it is missing', () => {
    expect(COMPLETE_BACKUP_WARNINGS.noUploads).toContain('لا يحمل الأرشيف');
    expect(COMPLETE_BACKUP_WARNINGS.noLicence).toContain('لا يحمل الأرشيف');
    expect(COMPLETE_BACKUP_WARNINGS.noLicenceState).toContain('لن تُستعاد');
  });

  it('keeps the numbers of both sides in the older-archive warning', () => {
    const text = COMPLETE_BACKUP_WARNINGS.olderArchive(12, 15);
    expect(text).toContain('12');
    expect(text).toContain('15');
  });
});
