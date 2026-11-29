import { PERMISSIONS } from '../../../prisma/permissions';
import { seededRoles } from '../../../prisma/role-catalogue';

describe('roles see the amounts they work with', () => {
  const roles = seededRoles(PERMISSIONS.map(([code]) => code));
  const has = (role: string, code: string) => roles.find((r) => r.code === role)?.permissions.includes(code) ?? false;
  it('the accountant reads sales and purchase prices and item cost', () => {
    for (const code of ['sales.price.read', 'purchases.price.read', 'inventory.cost.read']) expect(has('ACCOUNTANT', code)).toBe(true);
  });
  it('the general manager reads sales and purchase prices', () => {
    expect(has('GENERAL_MANAGER', 'sales.price.read')).toBe(true);
    expect(has('GENERAL_MANAGER', 'purchases.price.read')).toBe(true);
  });
  it('purchasing roles read purchase prices', () => {
    expect(has('PURCHASING_MANAGER', 'purchases.price.read')).toBe(true);
    expect(has('PURCHASING_CLERK', 'purchases.price.read')).toBe(true);
  });
  it('a read-only user still sees no prices by accident', () => {
    expect(has('READ_ONLY', 'sales.price.read')).toBe(false);
  });
});
