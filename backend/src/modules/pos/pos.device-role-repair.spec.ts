import { PosService } from './pos.service';

/**
 * A till role is created the first time a device is registered, from the
 * catalogue definition. Two things can leave it holding nothing: the permission
 * row is missing because the installation was created by an older build, or the
 * role was created back then and never repaired. Both end the same way - the
 * machine pairs, logs in, and is refused every route it has with "Missing
 * permission: pos.device".
 */
describe('the till role is given its permission, even on an older installation', () => {
  const DTO = {
    code: 'POS-01',
    nameAr: 'كاشير ١',
    nameEn: 'Till 1',
    warehouseId: 'w-1',
    cashAccountId: 'c-1',
  } as never;

  function build(options: { catalogueHasPosDevice: boolean; roleExists: boolean }) {
    const catalogue: Array<{ id: string; code: string }> = options.catalogueHasPosDevice
      ? [{ id: 'p-pos-device', code: 'pos.device' }]
      : [];
    const prisma: Record<string, any> = {
      branch: { findFirst: jest.fn(async () => ({ id: 'b-1', isActive: true, nameAr: 'فرع', nameEn: 'Branch' })) },
      warehouse: {
        findFirst: jest.fn(async () => ({ id: 'w-1', isActive: true, code: 'W1' })),
        // Registration asks which store codes are already taken, so the till's
        // own store gets a free one; nothing is taken in this company.
        findMany: jest.fn(async () => []),
      },
      cashAccount: { findFirst: jest.fn(async () => ({ id: 'c-1', isActive: true, code: 'CA', branchId: 'b-1', kind: 'CASH' })) },
      posDevice: {
        findFirst: jest.fn(async () => null),
        create: jest.fn(async () => ({ id: 'device-1', code: 'POS-01' })),
      },
      permission: {
        findMany: jest.fn(async (args?: { where?: { code?: { in?: string[] } } }) => {
          const wanted = args?.where?.code?.in;
          return wanted ? catalogue.filter((row) => wanted.includes(row.code)) : catalogue;
        }),
        createMany: jest.fn(async ({ data }: { data: Array<{ code: string }> }) => {
          for (const row of data) {
            if (!catalogue.some((known) => known.code === row.code)) {
              catalogue.push({ id: `p-${row.code}`, code: row.code });
            }
          }
          return { count: data.length };
        }),
      },
      role: {
        findFirst: jest.fn(async () => (options.roleExists ? { id: 'role-1' } : null)),
        create: jest.fn(async () => ({ id: 'role-1' })),
      },
      rolePermission: {
        findMany: jest.fn(async () => (options.roleExists ? [] : [{ permissionId: 'p-pos-device' }])),
        createMany: jest.fn(async () => ({ count: 1 })),
      },
      customer: { create: jest.fn(async () => ({ id: 'cust-1' })) },
      user: {
        findFirst: jest.fn(async () => null),
        create: jest.fn(async () => ({ id: 'user-1' })),
      },
      userBranch: {
        findFirst: jest.fn(async () => ({ branchId: 'b-1' })),
        create: jest.fn(async () => ({})),
      },
      userWarehouseAccess: { create: jest.fn(async () => ({})) },
      userPermission: { create: jest.fn(async () => ({})) },
      userRole: { create: jest.fn(async () => ({})) },
    };
    prisma.$transaction = jest.fn(async (fn: (tx: unknown) => unknown) => fn(prisma));

    const service = new PosService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { record: jest.fn(async () => ({})) } as never,
      {} as never,
      {} as never,
      {} as never,
    );
    return { service, prisma, catalogue };
  }

  it('writes the missing permission row before the role is created', async () => {
    const { service, prisma, catalogue } = build({ catalogueHasPosDevice: false, roleExists: false });

    await service.register('company-1', 'admin-1', DTO);

    expect(prisma.permission.createMany).toHaveBeenCalledTimes(1);
    const written = prisma.permission.createMany.mock.calls[0][0].data as Array<{ code: string; nameAr: string }>;
    expect(written.map((row) => row.code)).toContain('pos.device');
    expect(written.find((row) => row.code === 'pos.device')?.nameAr).toBe('البيع من جهاز نقطة بيع');
    // The row is there before the role is built, so the role is not empty.
    expect(catalogue.map((row) => row.code)).toContain('pos.device');
    const roleData = prisma.role.create.mock.calls[0][0].data as {
      rolePermissions: { create: Array<{ permissionId: string }> };
    };
    expect(roleData.rolePermissions.create).toEqual([{ permissionId: 'p-pos.device' }]);
  });

  it('repairs a role that already exists and holds nothing', async () => {
    const { service, prisma } = build({ catalogueHasPosDevice: true, roleExists: true });

    await service.register('company-1', 'admin-1', DTO);

    // The role keeps its holders: nothing is recreated, the grant is added.
    expect(prisma.role.create).not.toHaveBeenCalled();
    expect(prisma.rolePermission.createMany).toHaveBeenCalledTimes(1);
    expect(prisma.rolePermission.createMany.mock.calls[0][0]).toEqual({
      data: [{ roleId: 'role-1', permissionId: 'p-pos-device' }],
      skipDuplicates: true,
    });
  });

  it('leaves a role that already holds its permission exactly as it is', async () => {
    const { service, prisma } = build({ catalogueHasPosDevice: true, roleExists: true });
    prisma.rolePermission.findMany.mockResolvedValue([{ permissionId: 'p-pos-device' }]);

    await service.register('company-1', 'admin-1', DTO);

    expect(prisma.rolePermission.createMany).not.toHaveBeenCalled();
    expect(prisma.permission.createMany).not.toHaveBeenCalled();
  });
});
