import { branchReadScope, branchesWithinScope } from '../../common/auth/branch-read-scope';
import { UsersController } from './users.controller';

describe('user administration branch scope', () => {
  it('a branch-limited administrator cannot assign branches outside their own', () => {
    expect(branchesWithinScope(['a'], ['a', 'b'])).toBe(false);
    expect(branchesWithinScope(['a'], ['a'])).toBe(true);
  });

  it('refuses an empty branch list from a branch-limited administrator (it would strip every branch)', async () => {
    const users: any = { update: jest.fn(), create: jest.fn() };
    const controller = new UsersController(users, {} as any);
    const admin: any = { companyId: 'c', userId: 'u', branchIds: ['a'], permissions: [], isSuperAdmin: false, roles: ['SALES_MANAGER'] };
    await expect(() => controller.update(admin, '11111111-1111-1111-1111-111111111111', { branchIds: [] } as any)).toThrow();
    await expect(() => controller.create(admin, { branchIds: [] } as any)).toThrow();
    expect(users.update).not.toHaveBeenCalled();
  });

  it('passes the administrator scope on so the person keeps branches outside it', () => {
    const users: any = { update: jest.fn() };
    const controller = new UsersController(users, {} as any);
    const admin: any = { companyId: 'c', userId: 'u', branchIds: ['a'], permissions: [], isSuperAdmin: false, roles: ['SALES_MANAGER'] };
    controller.update(admin, '11111111-1111-1111-1111-111111111111', { branchIds: ['a'] } as any);
    expect(users.update.mock.calls[0][6]).toEqual(['a']);
    expect(branchReadScope({ isSuperAdmin: true })).toBeNull();
  });
});
