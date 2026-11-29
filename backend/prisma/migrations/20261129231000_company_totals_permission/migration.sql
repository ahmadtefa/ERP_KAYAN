-- Who sees company-wide totals (reports, lists, dashboard) is now a permission, not a hardcoded role code.
INSERT INTO "permissions" ("id", "code", "nameEn", "nameAr", "module")
SELECT gen_random_uuid(), 'company.totals.read', 'See company-wide totals on reports and the dashboard', 'عرض إجماليات الشركة في التقارير ولوحة التحكم', 'reports'
 WHERE NOT EXISTS (SELECT 1 FROM "permissions" WHERE code = 'company.totals.read');

-- Existing system roles keep what their job needs; nothing is removed. Custom roles start without it.
INSERT INTO "role_permissions" ("roleId", "permissionId")
SELECT r.id, p.id
  FROM "roles" r
  JOIN (VALUES
    ('ADMIN'), ('GENERAL_MANAGER'), ('FINANCE_MANAGER'), ('ACCOUNTANT'), ('INTERNAL_AUDITOR')
  ) AS codes(role_code) ON r.code = codes.role_code AND r."deletedAt" IS NULL
  JOIN "permissions" p ON p.code = 'company.totals.read'
 WHERE NOT EXISTS (
   SELECT 1 FROM "role_permissions" x WHERE x."roleId" = r.id AND x."permissionId" = p.id
 );
