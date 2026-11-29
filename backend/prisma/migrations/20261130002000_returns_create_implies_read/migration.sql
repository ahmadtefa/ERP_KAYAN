-- Creating a return needs to see returns: roles that could create invoices on a side also get the returns view permission.
-- (Kept separate from the earlier returns migration, which may already be applied.)
INSERT INTO "role_permissions" ("roleId", "permissionId")
SELECT DISTINCT rp."roleId", target.id
  FROM "role_permissions" rp
  JOIN "permissions" src ON src.id = rp."permissionId"
  JOIN (VALUES
    ('sales.invoices.create', 'sales.returns.read'),
    ('purchases.invoices.create', 'purchases.returns.read')
  ) AS m(from_code, to_code) ON m.from_code = src.code
  JOIN "permissions" target ON target.code = m.to_code
 WHERE NOT EXISTS (
   SELECT 1 FROM "role_permissions" x WHERE x."roleId" = rp."roleId" AND x."permissionId" = target.id
 );
