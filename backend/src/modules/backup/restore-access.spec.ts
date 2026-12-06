import { PERMISSIONS } from '../../../prisma/permissions';
import { seededRoles } from '../../../prisma/role-catalogue';
import { reconcileRestoredAccess } from './restore-access';

/// The repair that runs after every restore. Its one promise: a company
/// that comes back without a super administrator does not stay that way,
/// because the screens that only a super administrator may open — program
/// reset and the full-database backup — have no other way back in.
describe('reconcileRestoredAccess', () => {
  const companyId = 'company-1';

  function fakeClient(overrides: {
    superAdmins: number;
    adminLink?: { user: { id: string; username: string } } | null;
    actor?: { id: string; username: string } | null;
    actorHoldsRole?: boolean;
  }) {
    const updates: Array<{ where: unknown; data: unknown }> = [];
    const links: Array<{ companyId: string; userId: string; roleId: string }> = [];
    const grants: Array<{ roleId: string; permissionId: string }> = [];
    const client = {
      permission: {
        findMany: jest.fn(async () => [
          { id: 'p1', code: 'admin.backup', module: 'admin' },
          { id: 'p2', code: 'sales.invoices.read', module: 'sales' },
          { id: 'p3', code: 'accounting.journal.read', module: 'accounting' },
        ]),
      },
      role: {
        findMany: jest.fn(async () => [
          { id: 'role-admin', code: 'ADMIN' },
          { id: 'role-acct', code: 'ACCOUNTANT' },
        ]),
      },
      rolePermission: {
        createMany: jest.fn(
          async (args: { data: Array<{ roleId: string; permissionId: string }> }) => {
            grants.push(...args.data);
            return { count: args.data.length };
          },
        ),
      },
      user: {
        count: jest.fn(async () => overrides.superAdmins),
        findFirst: jest.fn(async () =>
          overrides.actor === undefined
            ? { id: 'actor-1', username: 'restorer' }
            : overrides.actor,
        ),
        update: jest.fn(async (args: { where: unknown; data: unknown }) => {
          updates.push(args);
          return {};
        }),
      },
      userRole: {
        findFirst: jest.fn(async () =>
          overrides.adminLink === undefined
            ? { user: { id: 'user-owner', username: 'owner' } }
            : overrides.adminLink,
        ),
        create: jest.fn(async (args: { data: unknown }) => {
          links.push(args.data as { companyId: string; userId: string; roleId: string });
          return {};
        }),
      },
    };
    return { client: client as never, updates, grants, links };
  }

  it('promotes the ADMIN-role holder when the company has no super administrator', async () => {
    const { client, updates } = fakeClient({ superAdmins: 0 });
    const result = await reconcileRestoredAccess(client, companyId);
    expect(result.superAdminPromoted).toBe('owner');
    expect(updates).toEqual([
      { where: { id: 'user-owner' }, data: { isSuperAdmin: true } },
    ]);
  });

  it('promotes nobody when a super administrator already exists', async () => {
    const { client, updates } = fakeClient({ superAdmins: 1 });
    const result = await reconcileRestoredAccess(client, companyId);
    expect(result.superAdminPromoted).toBeNull();
    expect(updates).toEqual([]);
  });

  it('tops up the ADMIN role to the whole permission catalogue', async () => {
    const { client, grants } = fakeClient({ superAdmins: 1 });
    const result = await reconcileRestoredAccess(client, companyId);
    const adminGrants = grants.filter((g) => g.roleId === 'role-admin');
    expect(adminGrants.map((g) => g.permissionId).sort()).toEqual([
      'p1',
      'p2',
      'p3',
    ]);
    expect(result.grantsAdded).toBe(grants.length);
  });

  it('keeps the account that ran the restore able to work in the company it restored', async () => {
    // The file carried no super administrator, its user-role links are gone and
    // its roles were not flagged as system roles: exactly the state that locked
    // a restored company out of every screen, roles included.
    const { client, updates, links } = fakeClient({
      superAdmins: 0,
      adminLink: null,
      actor: { id: 'actor-1', username: 'restorer' },
    });
    const result = await reconcileRestoredAccess(client, companyId, {
      actorUserId: 'actor-1',
      actorWasSuperAdmin: true,
    });
    expect(result.actorKeptSuperAdmin).toBe(true);
    expect(updates).toContainEqual({
      where: { id: 'actor-1' },
      data: { isSuperAdmin: true },
    });
    expect(result.actorGivenAdminRole).toBe(true);
    expect(links).toEqual([
      { companyId, userId: 'actor-1', roleId: 'role-admin' },
    ]);
  });

  it('leaves the company untouched when there is nobody to promote', async () => {
    const { client, updates } = fakeClient({
      superAdmins: 0,
      adminLink: null,
    });
    const result = await reconcileRestoredAccess(client, companyId);
    expect(result.superAdminPromoted).toBeNull();
    expect(updates).toEqual([]);
  });

  it('gives ADMIN and ACCOUNTANT exactly what a new installation gets, no more and no less', async () => {
    const codes = PERMISSIONS.map(([code]) => code);
    const grants: Array<{ roleId: string; permissionId: string }> = [];
    const client = {
      permission: { findMany: jest.fn(async () => PERMISSIONS.map(([code, , , module]) => ({ id: `id:${code}`, code, module }))) },
      role: { findMany: jest.fn(async () => [{ id: 'role-admin', code: 'ADMIN' }, { id: 'role-acct', code: 'ACCOUNTANT' }, { id: 'role-custom', code: 'MY_ROLE' }]) },
      rolePermission: { createMany: jest.fn(async (a: { data: Array<{ roleId: string; permissionId: string }> }) => { grants.push(...a.data); return { count: a.data.length }; }) },
      user: { count: jest.fn(async () => 1), findFirst: jest.fn(async () => null), update: jest.fn() },
      userRole: { findFirst: jest.fn(async () => null), create: jest.fn() },
    };
    await reconcileRestoredAccess(client as never, companyId);
    for (const definition of seededRoles(codes).filter((r) => r.code === 'ADMIN' || r.code === 'ACCOUNTANT')) {
      const roleId = definition.code === 'ADMIN' ? 'role-admin' : 'role-acct';
      const given = grants.filter((g) => g.roleId === roleId).map((g) => g.permissionId.replace('id:', '')).sort();
      expect(given).toEqual([...definition.permissions].sort());
    }
    // a company's own role is never topped up
    expect(grants.some((g) => g.roleId === 'role-custom')).toBe(false);
  });
});
