import { PERMISSIONS } from '../../../prisma/permissions';
import { permissionsForRole, seededRoles } from '../../../prisma/role-catalogue';

/**
 * The add-ons screen is opened by the administrator of a company, and a company
 * created after the first one has an administrator who is deliberately not a
 * program administrator. That person can only reach the screen if the role the
 * company is born with carries `admin.company.manage`.
 *
 * Roles are seeded once, when a company is created: a permission added to the
 * catalogue later never reaches a company that already exists. So the guarantee
 * has to be that the seeded role holds it, and this test is what keeps a future
 * change to the role definitions from quietly taking the add-ons away from every
 * company but the first.
 */
describe('the role a company is born with', () => {
  const catalogue = PERMISSIONS.map(([code]) => code);

  it('lets that company’s administrator manage the company, which is what opens the add-ons', () => {
    const admin = seededRoles(catalogue).find((role) => role.code === 'ADMIN');
    expect(admin).toBeDefined();
    const granted = permissionsForRole(admin!, catalogue);
    expect(granted).toContain('admin.company.manage');
  });

  it('still withholds the installation-level powers from a plain reader', () => {
    const reader = seededRoles(catalogue).find((role) => role.code === 'READ_ONLY');
    const granted = permissionsForRole(reader!, catalogue);
    expect(granted).not.toContain('admin.company.manage');
  });
});
