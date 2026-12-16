import { COMPLETE_BACKUP_WARNINGS } from './complete-backup.service';

/**
 * The warnings a complete backup hands back to the screen are read by the shop's
 * owner, in Arabic. A second English sentence under the Arabic one is not a
 * translation: it is a defect the operator sees every time the backup finishes.
 */
describe('the warnings of a complete backup', () => {
  const all = Object.entries(COMPLETE_BACKUP_WARNINGS);

  it('are written in Arabic and carry no Latin line at all', () => {
    for (const [key, text] of all) {
      expect({ key, arabic: /[\u0600-\u06FF]/.test(text) }).toEqual({ key, arabic: true });
      expect({ key, latin: /[A-Za-z]/.test(text) }).toEqual({ key, latin: false });
      // The old defect was one string holding two languages around a slash.
      expect({ key, bilingual: text.includes(' / ') }).toEqual({ key, bilingual: false });
    }
  });

  it('says what the missing piece means, not only that it is missing', () => {
    expect(COMPLETE_BACKUP_WARNINGS.noUploads).toContain('لا يحمل الأرشيف');
    expect(COMPLETE_BACKUP_WARNINGS.noLicence).toContain('لا يحمل الأرشيف');
  });
});
