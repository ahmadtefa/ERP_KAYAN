import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { PGlite } from '@electric-sql/pglite';

import { PERMISSIONS } from '../../../prisma/permissions';
import { resolveEffectivePermissions } from '../../common/rbac/effective-permissions';
import { pglitePrisma } from '../../testing/pglite-adapter';
import { RoleCatalogueBootstrap } from '../admin/role-catalogue.bootstrap';
import { PosService } from './pos.service';

/// Registering a till, on a real PostgreSQL engine, twice over.
///
/// The first case is the one that broke in the field: a company created by an
/// older build, whose permission catalogue stops at what that build shipped.
/// The till role is created the first time a device is registered, from the
/// catalogue definition - so with no `pos.device` row to copy it was created
/// holding nothing, and the machine paired, logged in, and was refused every
/// route it has with "Missing permission: pos.device".
///
/// The second case is a fresh installation, to prove the repair did not change
/// what an up-to-date database gets.

const COMPANY = '11111111-1111-4111-8111-111111111111';
const BRANCH = '22222222-2222-4222-8222-222222222222';
const WAREHOUSE = '33333333-3333-4333-8333-333333333333';
const ACCOUNT = '44444444-4444-4444-8444-444444444444';
const CASH_ACCOUNT = '55555555-5555-4555-8555-555555555555';
const ADMIN = '66666666-6666-4666-8666-666666666666';

const migrationsDir = join(process.cwd(), 'prisma', 'migrations');

async function freshDatabase(catalogue: Array<[string, string, string, string]>): Promise<PGlite> {
  const db = new PGlite();
  const dirs = readdirSync(migrationsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  for (const dir of dirs) {
    let sql: string;
    try {
      sql = readFileSync(join(migrationsDir, dir, 'migration.sql'), 'utf8');
    } catch {
      continue;
    }
    await db.exec(sql);
  }

  const permissionRows = catalogue
    .map(
      ([code, nameEn, nameAr, module]) =>
        `INSERT INTO permissions (id, code, "nameEn", "nameAr", module)
         VALUES (gen_random_uuid(), '${code}', '${nameEn}', '${nameAr}', '${module}');`,
    )
    .join('\n');

  await db.exec(`
    INSERT INTO companies (id, code, "nameEn", "nameAr", "updatedAt")
    VALUES ('${COMPANY}', 'CO', 'Co', 'شركة', now());

    INSERT INTO branches (id, "companyId", code, "nameEn", "nameAr", "updatedAt")
    VALUES ('${BRANCH}', '${COMPANY}', 'BR', 'Branch', 'فرع', now());

    INSERT INTO warehouses (id, "companyId", "branchId", code, "nameEn", "nameAr", "isDefault", "isActive", "updatedAt")
    VALUES ('${WAREHOUSE}', '${COMPANY}', '${BRANCH}', 'W1', 'Main', 'رئيسي', true, true, now());

    INSERT INTO accounts (id, "companyId", code, "nameEn", "nameAr", type, "isPostable", "isActive", "updatedAt")
    VALUES ('${ACCOUNT}', '${COMPANY}', '1101', 'Cash', 'نقدية', 'ASSET', true, true, now());

    INSERT INTO cash_accounts (id, "companyId", "branchId", code, "nameEn", "nameAr", kind, "accountId", "updatedAt")
    VALUES ('${CASH_ACCOUNT}', '${COMPANY}', '${BRANCH}', 'CA1', 'Main box', 'الخزنة الرئيسية', 'CASH', '${ACCOUNT}', now());

    INSERT INTO users (id, "companyId", username, "fullNameEn", "fullNameAr", "passwordHash", "isActive", "updatedAt")
    VALUES ('${ADMIN}', '${COMPANY}', 'admin', 'Admin', 'مدير', 'x', true, now());

    INSERT INTO user_branches ("userId", "branchId")
    VALUES ('${ADMIN}', '${BRANCH}');

    ${permissionRows}
  `);
  return db;
}

function tillService(prisma: unknown): PosService {
  const stub = {} as never;
  return new PosService(
    prisma as never,
    stub,
    stub,
    stub,
    stub,
    { record: async () => ({}) } as never,
    stub,
    stub,
    stub,
  );
}

const DTO = {
  code: 'POS-01',
  nameAr: 'كاشير ١',
  nameEn: 'Till 1',
  warehouseId: WAREHOUSE,
  cashAccountId: CASH_ACCOUNT,
};

async function grantedCodes(db: PGlite, roleCode: string): Promise<string[]> {
  const result = await db.query<{ code: string }>(
    `SELECT p.code FROM role_permissions rp
       JOIN roles r ON r.id = rp."roleId"
       JOIN permissions p ON p.id = rp."permissionId"
      WHERE r.code = $1
      ORDER BY p.code`,
    [roleCode],
  );
  return result.rows.map((row) => row.code);
}

describe('registering a till on a real database', () => {
  it('repairs an installation whose catalogue predates the till module', async () => {
    // An older build: its catalogue knows two permissions, and neither is the
    // one the till needs.
    const db = await freshDatabase([
      ['dashboard.view', 'View dashboard', 'عرض اللوحة', 'dashboard'],
      ['sales.invoices.read', 'Read invoices', 'قراءة الفواتير', 'sales'],
    ]);
    try {
      const prisma = pglitePrisma(db) as never;

      // Start-up: the catalogue is brought up to the program's own list.
      await new RoleCatalogueBootstrap(prisma).ensureAllCompanies();
      const catalogue = await db.query<{ code: string }>(
        `SELECT code FROM permissions WHERE code = 'pos.device'`,
      );
      expect(catalogue.rows).toHaveLength(1);

      // Then a device is registered, exactly as the screen does it.
      await tillService(prisma).register(COMPANY, ADMIN, DTO);

      // The role exists and holds the permission the till is refused without.
      expect(await grantedCodes(db, 'POS_DEVICE')).toContain('pos.device');

      // And the account the machine signs in as resolves to it, which is what
      // the guard reads on every /pos route.
      const assignments = await db.query<{
        companyId: string | null;
        deletedAt: Date | null;
        roleCode: string;
        roleCompanyId: string | null;
        roleDeletedAt: Date | null;
        roleActive: boolean;
        permissionCode: string;
      }>(
        `SELECT ur."companyId" AS "companyId", NULL::timestamptz AS "deletedAt",
                r.code AS "roleCode", r."companyId" AS "roleCompanyId",
                r."deletedAt" AS "roleDeletedAt", r."isActive" AS "roleActive",
                p.code AS "permissionCode"
           FROM user_roles ur
           JOIN roles r ON r.id = ur."roleId"
           JOIN role_permissions rp ON rp."roleId" = r.id
           JOIN permissions p ON p.id = rp."permissionId"
           JOIN pos_devices d ON d."userId" = ur."userId"
          WHERE d.code = 'POS-01'`,
      );
      const effective = resolveEffectivePermissions(
        assignments.rows.map((row) => ({
          companyId: row.companyId,
          deletedAt: row.deletedAt,
          role: {
            code: row.roleCode,
            companyId: row.roleCompanyId,
            deletedAt: row.roleDeletedAt,
            isActive: row.roleActive,
            rolePermissions: [{ permission: { code: row.permissionCode } }],
          },
        })),
        [],
        COMPANY,
      );
      expect(effective.permissions).toContain('pos.device');
    } finally {
      await db.close();
    }
  });

  it('gives a fresh installation the same grant without writing extra permissions', async () => {
    const db = await freshDatabase(PERMISSIONS.map((entry) => [...entry] as [string, string, string, string]));
    try {
      const prisma = pglitePrisma(db) as never;
      const before = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM permissions`);

      await tillService(prisma).register(COMPANY, ADMIN, DTO);

      const after = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM permissions`);
      expect(after.rows[0].n).toBe(before.rows[0].n);
      expect(await grantedCodes(db, 'POS_DEVICE')).toEqual(['pos.device']);
    } finally {
      await db.close();
    }
  });
});
