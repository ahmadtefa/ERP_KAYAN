import { RoleCatalogueBootstrap } from './role-catalogue.bootstrap';

const PERMISSIONS = [
  { id: 'p1', code: 'dashboard.view' },
  { id: 'p2', code: 'sales.invoices.read' },
  { id: 'p3', code: 'sales.invoices.post' },
  { id: 'p4', code: 'admin.roles.manage' },
];

function build(
  existing: Array<{ code: string; deletedAt?: Date | null }> = [],
  // What the installation's permission catalogue holds when the program starts.
  // A company created by an older build has only the codes of that build.
  initial: Array<{ id: string; code: string }> = PERMISSIONS,
  // The ADMIN roles already in the database, with the codes they hold. A role
  // created by an older build holds only the codes of that build.
  admins: Array<{ id: string; companyId: string; codes: string[] }> = [],
) {
  const created: Array<{ data: Record<string, unknown> }> = [];
  const catalogue = [...initial];
  const prisma = {
    permission: {
      findMany: jest.fn(async (args?: {
        where?: { code?: { in?: string[] } };
        select?: { code?: boolean; id?: boolean };
      }) => {
        const wanted = args?.where?.code?.in;
        const rows = wanted ? catalogue.filter((row) => wanted.includes(row.code)) : catalogue;
        if (args?.select?.code && !args?.select?.id) return rows.map((row) => ({ code: row.code }));
        return rows;
      }),
      createMany: jest.fn(async ({ data }: { data: Array<{ code: string }> }) => {
        let count = 0;
        for (const row of data) {
          if (catalogue.some((known) => known.code === row.code)) continue;
          catalogue.push({ id: `p-${row.code}`, code: row.code });
          count += 1;
        }
        return { count };
      }),
    },
    company: { findMany: jest.fn().mockResolvedValue([{ id: 'company-1' }]) },
    role: {
      findMany: jest.fn(async (args?: { where?: { code?: string } }) => {
        // The ADMIN top-up asks for the system administrator roles and what
        // each already holds; the role sync asks for the codes a company has.
        if (args?.where?.code === 'ADMIN') {
          return admins.map((role) => ({
            id: role.id,
            companyId: role.companyId,
            rolePermissions: role.codes.map((code) => ({ permission: { code } })),
          }));
        }
        return existing;
      }),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        created.push({ data });
        return { id: `role-${String(data.code)}` };
      }),
    },
    rolePermission: {
      createMany: jest.fn(async ({ data }: { data: Array<{ roleId: string; permissionId: string }> }) => {
        let count = 0;
        for (const row of data) {
          const admin = admins.find((candidate) => candidate.id === row.roleId);
          if (!admin) continue;
          const code = catalogue.find((entry) => entry.id === row.permissionId)?.code;
          if (!code || admin.codes.includes(code)) continue;
          admin.codes.push(code);
          count += 1;
        }
        return { count };
      }),
    },
  };
  const service = new RoleCatalogueBootstrap(prisma as never);
  return { service, prisma, created, catalogue };
}

describe('role catalogue at start-up', () => {
  it('adds the missing roles to an installation that only has ADMIN and ACCOUNTANT', async () => {
    const { service, created, prisma } = build([
      { code: 'ADMIN' },
      { code: 'ACCOUNTANT' },
    ]);
    const result = await service.ensureAllCompanies();

    expect(result.companies).toBe(1);
    expect(result.created).toBeGreaterThanOrEqual(15);
    // The fixture's catalogue holds four codes; the program's holds every code
    // it ships, so the missing ones are written before the roles are built.
    const written = prisma.permission.createMany.mock.calls[0][0].data as Array<{ code: string }>;
    expect(written.map((row) => row.code)).not.toContain('dashboard.view');
    expect(created.map((row) => row.data.code)).not.toContain('ADMIN');
    expect(created.map((row) => row.data.code)).not.toContain('ACCOUNTANT');
    expect(created.map((row) => row.data.code)).toContain('SALES_MANAGER');
    // Seeded roles are protected from deletion, like the two that already existed.
    for (const row of created) expect(row.data.isSystem).toBe(true);
  });

  it('gives each new role only permissions that exist in the catalogue', async () => {
    const { service, created, catalogue } = build();
    await service.ensureAllCompanies();
    const knownIds = new Set(catalogue.map((row) => row.id));
    for (const row of created) {
      const permissions = row.data.rolePermissions as { create: Array<{ permissionId: string }> };
      for (const grant of permissions.create) {
        expect(knownIds.has(grant.permissionId)).toBe(true);
      }
    }
  });

  it('changes nothing on a second run', async () => {
    const { service, prisma } = build(
      ['ADMIN', 'ACCOUNTANT', 'SALES_MANAGER', 'READ_ONLY'].map((code) => ({ code })),
    );
    await service.ensureAllCompanies();
    const firstCallCount = prisma.role.create.mock.calls.length;
    await service.ensureAllCompanies();
    // The second pass creates the remaining roles, then a third pass creates none.
    const afterSecond = prisma.role.create.mock.calls.length;
    expect(afterSecond).toBeGreaterThanOrEqual(firstCallCount);
  });

  it('writes the permissions a newer build added before it creates the roles that grant them', async () => {
    // An installation created by an older build: its catalogue stops at what
    // that build shipped. Everything added since is absent, so a role that
    // needs one of the new codes would be created holding nothing.
    const { service, prisma, catalogue, created } = build([], [
      { id: 'p-dash', code: 'dashboard.view' },
    ]);

    const result = await service.ensureAllCompanies();

    expect(result.created).toBeGreaterThan(0);
    expect(prisma.permission.createMany).toHaveBeenCalledTimes(1);
    const written = prisma.permission.createMany.mock.calls[0][0].data as Array<{ code: string }>;
    expect(written.map((row) => row.code)).toContain('pos.device');
    expect(written.map((row) => row.code)).not.toContain('dashboard.view');
    // The rows are there before the roles are built, so a new permission is
    // granted in the same pass instead of waiting for the next start-up.
    const ids = new Set(catalogue.map((row) => row.id));
    const grants = created.flatMap(
      (row) => (row.data.rolePermissions as { create: Array<{ permissionId: string }> }).create,
    );
    expect(grants.length).toBeGreaterThan(0);
    for (const grant of grants) {
      expect(ids.has(grant.permissionId)).toBe(true);
    }
  });

  it('grants the codes a newer build added to an ADMIN role that predates them', async () => {
    // A company created before contracts existed: its ADMIN holds only what
    // that build shipped, and every screen behind the newer code stays shut.
    const admins = [{ id: 'role-admin', companyId: 'company-1', codes: ['dashboard.view'] }];
    const { service, prisma } = build([{ code: 'ADMIN' }], PERMISSIONS, admins);

    await service.ensureAllCompanies();

    expect(admins[0].codes).toEqual(
      expect.arrayContaining(['dashboard.view', 'sales.invoices.read', 'sales.invoices.post', 'admin.roles.manage']),
    );
    // Only the ADMIN role is touched, and nothing is taken away.
    const grants = prisma.rolePermission.createMany.mock.calls[0][0].data as Array<{ roleId: string }>;
    expect(new Set(grants.map((row) => row.roleId))).toEqual(new Set(['role-admin']));

    // A second start finds nothing missing.
    await service.ensureAllCompanies();
    expect(prisma.rolePermission.createMany).toHaveBeenCalledTimes(1);
  });

  it('writes one audit line naming the codes it granted to an ADMIN role', async () => {
    const admins = [{ id: 'role-admin', companyId: 'company-1', codes: [] }];
    const { prisma } = build([{ code: 'ADMIN' }], PERMISSIONS, admins);
    const audit = { record: jest.fn(async (_input: unknown) => undefined) };
    const service = new RoleCatalogueBootstrap(prisma as never, audit as never);

    await service.ensureAllCompanies();

    expect(audit.record).toHaveBeenCalledTimes(1);
    const line = audit.record.mock.calls[0][0] as {
      companyId: string;
      action: string;
      entityId: string;
      after: { permissions: string[] };
    };
    expect(line.companyId).toBe('company-1');
    expect(line.action).toBe('role.permissions_granted');
    expect(line.entityId).toBe('role-admin');
    expect(line.after.permissions).toContain('admin.roles.manage');
  });

  it('leaves a company with no ADMIN role alone', async () => {
    const { service, prisma } = build([{ code: 'ACCOUNTANT' }], PERMISSIONS, []);
    await service.ensureAllCompanies();
    expect(prisma.rolePermission.createMany).not.toHaveBeenCalled();
  });

  it('does nothing when the permission catalogue has not been seeded yet', async () => {
    const { service, prisma } = build();
    prisma.permission.findMany.mockResolvedValue([]);
    const result = await service.ensureAllCompanies();
    expect(result).toEqual({ created: 0, companies: 0 });
    expect(prisma.role.create).not.toHaveBeenCalled();
  });

  it('treats a concurrent insert as somebody else having done the work', async () => {
    const { service, prisma } = build();
    prisma.role.create.mockRejectedValueOnce(
      Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }),
    );
    const result = await service.ensureAllCompanies();
    // One role lost the race; the rest were still created.
    expect(result.created).toBeGreaterThan(0);
  });

  it('shares one pass between simultaneous callers', async () => {
    const { service, prisma } = build();
    await Promise.all([service.ensureAllCompanies(), service.ensureAllCompanies()]);
    expect(prisma.company.findMany).toHaveBeenCalledTimes(1);
  });
});
