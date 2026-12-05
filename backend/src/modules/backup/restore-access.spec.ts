import { reconcileRestoredAccess } from './restore-access';

/// The repair that runs after every restore. Its one promise: a company
/// that comes back without a super administrator does not stay that way,
/// because the screens that only a super administrator may open — program
/// reset and the full-database backup — have no other way back in.
describe('reconcileRestoredAccess', () => {
  const companyId = 'company-1';

  function fakeClient(overrides: {
    superAdmins: number;
    self?: { id: string; username: string } | null;
  }) {
    const updates: Array<{ where: unknown; data: unknown }> = [];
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
          overrides.self === undefined
            ? { id: 'user-owner', username: 'owner' }
            : overrides.self,
        ),
        update: jest.fn(async (args: { where: unknown; data: unknown }) => {
          updates.push(args);
          return {};
        }),
      },
    };
    return { client: client as never, updates, grants };
  }

  it('promotes the person who ran the restore when the company has no super administrator', async () => {
    const { client, updates } = fakeClient({ superAdmins: 0 });
    const result = await reconcileRestoredAccess(client, companyId, {
      userId: 'user-owner',
      username: 'owner',
    });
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

  it('leaves the company untouched when there is nobody to promote', async () => {
    const { client, updates } = fakeClient({
      superAdmins: 0,
      self: null,
    });
    const result = await reconcileRestoredAccess(client, companyId, {
      userId: 'gone',
      username: 'gone',
    });
    expect(result.superAdminPromoted).toBeNull();
    expect(updates).toEqual([]);
  });

  it('promotes nobody when no performer is given, even with admins in the file', async () => {
    const { client, updates } = fakeClient({ superAdmins: 0 });
    const result = await reconcileRestoredAccess(client, companyId);
    expect(result.superAdminPromoted).toBeNull();
    expect(updates).toEqual([]);
  });

  it('looks for the performer only, never for "the earliest admin"', async () => {
    const { client } = fakeClient({ superAdmins: 0 });
    await reconcileRestoredAccess(client, companyId, { userId: 'u9', username: 'me' });
    const call = (client as any).user.findFirst.mock.calls[0][0];
    expect(call.where.OR).toEqual([{ id: 'u9' }, { username: 'me' }]);
    expect(call.orderBy).toBeUndefined();
  });
});
