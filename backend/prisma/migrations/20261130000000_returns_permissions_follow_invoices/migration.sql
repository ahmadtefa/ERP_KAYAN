-- Returns now have their own permissions (view / create). To keep anyone from losing access,
-- every role that could see or create the invoices of a side gets the matching returns permission.
INSERT INTO "permissions" ("id", "code", "nameEn", "nameAr", "module")
SELECT gen_random_uuid(), v.code, v."nameEn", v."nameAr", v.module
  FROM (VALUES
    ('sales.returns.read', 'View sales returns', 'عرض مردودات البيع', 'sales'),
    ('sales.returns.manage', 'Create sales returns', 'إنشاء مردودات البيع', 'sales'),
    ('purchases.returns.read', 'View purchase returns', 'عرض مردودات الشراء', 'purchases'),
    ('purchases.returns.manage', 'Create purchase returns', 'إنشاء مردودات الشراء', 'purchases')
  ) AS v(code, "nameEn", "nameAr", module)
 WHERE NOT EXISTS (SELECT 1 FROM "permissions" p WHERE p.code = v.code);

INSERT INTO "role_permissions" ("roleId", "permissionId")
SELECT DISTINCT rp."roleId", target.id
  FROM "role_permissions" rp
  JOIN "permissions" src ON src.id = rp."permissionId"
  JOIN (VALUES
    ('sales.invoices.read', 'sales.returns.read'),
    ('sales.invoices.create', 'sales.returns.read'),
    ('sales.invoices.create', 'sales.returns.manage'),
    ('purchases.invoices.read', 'purchases.returns.read'),
    ('purchases.invoices.create', 'purchases.returns.read'),
    ('purchases.invoices.create', 'purchases.returns.manage')
  ) AS m(from_code, to_code) ON m.from_code = src.code
  JOIN "permissions" target ON target.code = m.to_code
 WHERE NOT EXISTS (
   SELECT 1 FROM "role_permissions" x WHERE x."roleId" = rp."roleId" AND x."permissionId" = target.id
 );
