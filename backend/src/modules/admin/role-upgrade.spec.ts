import { RoleCatalogueBootstrap } from './role-catalogue.bootstrap';

function build(options: {
  roles?: Array<{ id: string; code: string }>;
  before?: Array<{ roleId: string; permission: { code: string } }>;
  deleted?: number;
}) {
  const roles = options.roles ?? [{ id: 'r1', code: 'READ_ONLY' }];
  const findRoles = jest.fn().mockResolvedValue(roles);
  const findBefore = jest.fn().mockResolvedValue(options.before ?? []);
  const deleteMany = jest.fn().mockResolvedValue({ count: options.deleted ?? 0 });
  const create = jest.fn().mockResolvedValue({});
  const transaction = jest.fn(async (fn: (tx: unknown) => unknown) =>
    fn({ rolePermission: { deleteMany }, auditLog: { create } }),
  );
  const prisma = {
    role: { findMany: findRoles },
    rolePermission: { findMany: findBefore },
    $transaction: transaction,
  };
  const audit = { recordRequired: jest.fn().mockResolvedValue(undefined) };
  const svc = new RoleCatalogueBootstrap(prisma as never, audit as never);
  return { svc, findRoles, findBefore, deleteMany, transaction, audit };
}

describe('retireWildcardAdminReads', () => {
  it('only touches standard READ_ONLY/REPORT_USER of the given company and the two codes', async () => {
    const { svc, findRoles, deleteMany } = build({ deleted: 2 });
    const out = await svc.retireWildcardAdminReads('c1');
    expect(findRoles.mock.calls[0][0].where).toEqual({
      companyId: 'c1', isSystem: true, deletedAt: null, code: { in: ['READ_ONLY', 'REPORT_USER'] },
    });
    expect(deleteMany.mock.calls[0][0].where.permission.code.in).toEqual(['admin.audit.read', 'admin.approvals.read']);
    expect(out).toEqual({ removed: 2, roles: ['READ_ONLY'] });
  });

  it('records which permissions each role lost, in the same transaction as the removal', async () => {
    const { svc, deleteMany, transaction, audit } = build({
      roles: [{ id: 'r1', code: 'READ_ONLY' }, { id: 'r2', code: 'REPORT_USER' }],
      before: [
        { roleId: 'r1', permission: { code: 'admin.approvals.read' } },
        { roleId: 'r1', permission: { code: 'admin.audit.read' } },
        { roleId: 'r2', permission: { code: 'admin.audit.read' } },
      ],
      deleted: 3,
    });

    await svc.retireWildcardAdminReads('c1', 'user-9');

    expect(transaction).toHaveBeenCalledTimes(1);
    expect(audit.recordRequired).toHaveBeenCalledTimes(2);
    const [first, firstTx] = audit.recordRequired.mock.calls[0];
    expect(first).toMatchObject({
      companyId: 'c1',
      userId: 'user-9',
      action: 'role.permissions_set',
      entity: 'roles',
      entityId: 'r1',
      before: { permissions: ['admin.approvals.read', 'admin.audit.read'] },
      after: { permissions: [] },
    });
    expect(firstTx.rolePermission.deleteMany).toBe(deleteMany);
    const [second] = audit.recordRequired.mock.calls[1];
    expect(second.entityId).toBe('r2');
    expect(second.before).toEqual({ permissions: ['admin.audit.read'] });
  });

  it('writes no audit row when the upgrade removes nothing', async () => {
    const { svc, audit, transaction } = build({ deleted: 0 });
    await svc.retireWildcardAdminReads('c1', 'user-9');
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(audit.recordRequired).not.toHaveBeenCalled();
  });
});
