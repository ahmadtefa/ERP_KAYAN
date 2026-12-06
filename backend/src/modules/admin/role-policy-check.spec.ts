import { PERMISSIONS } from '../../../prisma/permissions';
import { seededRoles } from '../../../prisma/role-catalogue';
import { RolesService } from './roles.service';

describe('RolesService.policyCheck (read only)', () => {
  const codes = PERMISSIONS.map(([code]) => code);
  const accountant = seededRoles(codes).find((r) => r.code === 'ACCOUNTANT')!;

  function service(held: string[]) {
    const findMany = jest.fn(async () => [{
      id: 'role-1',
      code: 'ACCOUNTANT',
      nameAr: 'محاسب',
      rolePermissions: held.map((code) => ({ permission: { code } })),
    }]);
    const prisma = { role: { findMany }, rolePermission: { create: jest.fn(), delete: jest.fn(), deleteMany: jest.fn() } };
    return { svc: new RolesService(prisma as never, { record: jest.fn() } as never), prisma };
  }

  it('reports the permissions beyond the policy and the ones the policy gives that are missing, and changes nothing', async () => {
    const { svc, prisma } = service([...accountant.permissions.slice(1), 'inventory.items.delete', 'inventory.stock.adjust']);
    const result = await svc.policyCheck('company-1');
    expect(result.items).toEqual([{ id: 'role-1', code: 'ACCOUNTANT', nameAr: 'محاسب', permissions: [...accountant.permissions.slice(1), 'inventory.items.delete', 'inventory.stock.adjust'].sort(), extra: ['inventory.items.delete', 'inventory.stock.adjust'], missing: [accountant.permissions[0]] }]);
    expect(prisma.rolePermission.create).not.toHaveBeenCalled();
    expect(prisma.rolePermission.delete).not.toHaveBeenCalled();
    expect(prisma.rolePermission.deleteMany).not.toHaveBeenCalled();
  });

  it('reports nothing for a role that matches the policy', async () => {
    const { svc } = service(accountant.permissions);
    const result = await svc.policyCheck('company-1');
    expect(result.items[0].extra).toEqual([]);
    expect(result.items[0].missing).toEqual([]);
  });
});
