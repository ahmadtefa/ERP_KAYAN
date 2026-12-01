import { AuthUser } from '../../common/decorators/current-user.decorator';
import { PERMISSIONS_KEY } from '../../common/decorators/require-permissions.decorator';
import { WarehouseAccessController } from './warehouse-access.controller';

describe('warehouse access people endpoint', () => {
  it('uses warehouse-read permission rather than user-admin permission', () => {
    const handler = WarehouseAccessController.prototype.usersForAccess;
    expect(Reflect.getMetadata(PERMISSIONS_KEY, handler)).toEqual([
      'inventory.warehouse.access.read',
    ]);
  });

  it('returns people scoped to the caller company and assigned branches', async () => {
    const rows = [{ id: 'person-1', username: 'keeper' }];
    const service = { usersForAccess: jest.fn().mockResolvedValue(rows) };
    const controller = new WarehouseAccessController(service as never);
    const user = {
      companyId: 'company-1',
      branchId: 'branch-1',
      branchIds: ['branch-1', 'branch-2'],
      permissions: ['inventory.warehouse.access.read', 'inventory.warehouse.access.manage'],
    } as AuthUser;

    await expect(controller.usersForAccess(user)).resolves.toEqual(rows);
    expect(service.usersForAccess).toHaveBeenCalledWith('company-1', [
      'branch-1',
      'branch-2',
    ]);
  });

  it('refuses the whole list to a read-only holder of the wildcard read code', async () => {
    const service = { usersForAccess: jest.fn(), forUser: jest.fn() };
    const controller = new WarehouseAccessController(service as never);
    const user = {
      companyId: 'company-1',
      userId: 'person-1',
      isSuperAdmin: false,
      permissions: ['inventory.warehouse.access.read'],
    } as AuthUser;

    expect(() => controller.usersForAccess(user)).toThrow(/manage/);
    expect(service.usersForAccess).not.toHaveBeenCalled();

    // Their own grants stay readable: that is how a screen tells them what
    // they may do on a shelf.
    service.forUser.mockResolvedValue([{ warehouseId: 'warehouse-a' }]);
    await expect(controller.forUser(user, 'person-1')).resolves.toEqual([
      { warehouseId: 'warehouse-a' },
    ]);
    // Somebody else's grants are the access map, not a read.
    expect(() => controller.forUser(user, 'person-2')).toThrow(/manage/);
    expect(service.forUser).toHaveBeenCalledTimes(1);
  });
});
