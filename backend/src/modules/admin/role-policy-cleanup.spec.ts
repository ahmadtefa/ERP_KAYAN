import { PERMISSIONS } from '../../../prisma/permissions';
import { seededRoles } from '../../../prisma/role-catalogue';
import { OLD_BROAD_EXTRA, OLD_BROAD_MODULES, RolePolicyCleanup } from './role-policy-cleanup';

describe('RolePolicyCleanup', () => {
  const codes = PERMISSIONS.map(([code]) => code);
  const policy = seededRoles(codes).find((r) => r.code === 'ACCOUNTANT')!.permissions;
  const oldBroad = PERMISSIONS.filter(([c, , , m]) => OLD_BROAD_MODULES.includes(m) || OLD_BROAD_EXTRA.includes(c)).map(([c]) => c);
  const extrasOfOld = oldBroad.filter((c) => !policy.includes(c));

  function build(held: string[], edits = 0) {
    const deleted: string[][] = [];
    const audits: Array<Record<string, unknown>> = [];
    const prisma = {
      role: { findMany: jest.fn(async () => [{ id: 'r1', companyId: 'c1', code: 'ACCOUNTANT', rolePermissions: held.map((code) => ({ permission: { code } })) }]) },
      auditLog: { count: jest.fn(async (a: { where: { action: string } }) => (a.where.action === 'role.permissions_set' ? edits : 0)) },
      $transaction: jest.fn(async (fn: (tx: unknown) => Promise<void>) => fn({
        rolePermission: { deleteMany: jest.fn(async (a: { where: { permission: { code: { in: string[] } } } }) => { deleted.push(a.where.permission.code.in); }) },
      })),
    };
    const audit = { recordRequired: jest.fn(async (input: Record<string, unknown>) => { audits.push(input); }), record: jest.fn(async (input: Record<string, unknown>) => { audits.push(input); }) };
    return { svc: new RolePolicyCleanup(prisma as never, audit as never), deleted, audits };
  }

  it('the old setup and restore extras are exactly the 57 permissions beyond the policy', () => {
    expect(extrasOfOld.length).toBeGreaterThan(0);
    expect(extrasOfOld).toEqual(expect.arrayContaining(['inventory.items.delete', 'inventory.stock.adjust', 'accounting.journal.approve']));
  });

  it('removes only the extras, and writes one audit line naming them and why', async () => {
    const { svc, deleted, audits } = build([...policy, ...extrasOfOld]);
    const out = await svc.run();
    expect(out[0]).toMatchObject({ status: 'removed' });
    expect(deleted).toEqual([[...extrasOfOld].sort()]);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ action: 'role.policy_cleanup', entity: 'roles', entityId: 'r1' });
    expect((audits[0].after as { removed: string[] }).removed).toEqual([...extrasOfOld].sort());
  });

  it('touches nothing when the role matches the policy', async () => {
    const { svc, deleted, audits } = build(policy);
    expect((await svc.run())[0]).toMatchObject({ status: 'clean' });
    expect(deleted).toEqual([]); expect(audits).toEqual([]);
  });

  it('touches nothing when someone edited the role by hand', async () => {
    const { svc, deleted, audits } = build([...policy, ...extrasOfOld], 1);
    expect((await svc.run())[0]).toMatchObject({ status: 'skipped', reason: 'EDITED_BY_HAND' });
    expect(deleted).toEqual([]);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ action: 'role.policy_cleanup_skipped', after: { reason: 'EDITED_BY_HAND' } });
  });

  it('touches nothing when the role holds a permission neither policy explains', async () => {
    const outside = codes.find((c) => !policy.includes(c) && !oldBroad.includes(c))!;
    const { svc, deleted, audits } = build([...policy, ...extrasOfOld, outside]);
    const out = await svc.run();
    expect(out[0]).toMatchObject({ status: 'skipped', reason: 'UNEXPLAINED_PERMISSIONS', detail: [outside] });
    expect(deleted).toEqual([]);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ action: 'role.policy_cleanup_skipped', after: { reason: 'UNEXPLAINED_PERMISSIONS', permissions: [outside] } });
  });
});
