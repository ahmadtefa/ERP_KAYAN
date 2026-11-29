import { PERMISSIONS_KEY } from '../../common/decorators/require-permissions.decorator';
import { UsersController } from './users.controller';

describe('changing another user password', () => {
  it('needs both managing users and the password permission', () => {
    const required = Reflect.getMetadata(PERMISSIONS_KEY, UsersController.prototype.changePassword);
    expect(required).toEqual(expect.arrayContaining(['admin.users.manage', 'admin.users.password']));
  });
});
