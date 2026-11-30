import { PERMISSIONS } from '../../../prisma/permissions';
import { seededRoles } from '../../../prisma/role-catalogue';
import { addMissingCatalogueRoles } from './role-catalogue.company';

function fakeDb(existingCodes: string[]) {
  const created: Array<{ code: string; permissionCount: number }> = [];
  const db = {
    permission: { findMany: async () => PERMISSIONS.map(([code], i) => ({ id: `p${i}`, code })) },
    role: {
      findMany: async () => existingCodes.map((code) => ({ code })),
      create: async ({ data }: { data: { code: string; isSystem: boolean; rolePermissions: { create: unknown[] } } }) => {
        expect(data.isSystem).toBe(true);
        created.push({ code: data.code, permissionCount: data.rolePermissions.create.length });
      },
    },
  };
  return { db: db as never, created };
}

describe('addMissingCatalogueRoles', () => {
  const all = seededRoles(PERMISSIONS.map(([code]) => code));
  it('adds every ready role to a company that has only ADMIN and ACCOUNTANT', async () => {
    const { db, created } = fakeDb(['ADMIN', 'ACCOUNTANT']);
    expect(await addMissingCatalogueRoles(db, 'c1')).toBe(all.length - 2);
    expect(created.map((r) => r.code)).not.toContain('ADMIN');
    for (const r of created) {
      expect(r.permissionCount).toBe(all.find((x) => x.code === r.code)?.permissions.length);
      expect(r.permissionCount).toBeGreaterThan(0);
    }
  });
  it('never touches roles the company already has and changes nothing on a second run', async () => {
    const { db, created } = fakeDb(all.map((r) => r.code));
    expect(await addMissingCatalogueRoles(db, 'c1')).toBe(0);
    expect(created).toHaveLength(0);
  });
});
