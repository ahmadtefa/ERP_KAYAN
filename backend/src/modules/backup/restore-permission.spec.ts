import { PERMISSIONS_KEY } from '../../common/decorators/require-permissions.decorator';
import { BackupController } from './backup.controller';

describe('restoring a company file', () => {
  it('needs the restore permission as well as the backup permission', () => {
    const required = Reflect.getMetadata(PERMISSIONS_KEY, BackupController.prototype.restore);
    expect(required).toEqual(expect.arrayContaining(['admin.backup', 'admin.backup.restore']));
  });
});
