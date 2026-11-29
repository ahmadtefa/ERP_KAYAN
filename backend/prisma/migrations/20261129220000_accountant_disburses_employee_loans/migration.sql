-- Recording an employee loan now needs the payment permission as well (it moves cash), so the accountant,
-- who has it, can also record loans. Nothing is removed from any role.
INSERT INTO "role_permissions" ("roleId", "permissionId")
SELECT r.id, p.id
  FROM "roles" r
  JOIN (VALUES ('ACCOUNTANT', 'hr.loan.read'), ('ACCOUNTANT', 'hr.loan.manage')) AS pairs(role_code, permission_code)
    ON r.code = pairs.role_code AND r."deletedAt" IS NULL
  JOIN "permissions" p ON p.code = pairs.permission_code
 WHERE NOT EXISTS (
   SELECT 1 FROM "role_permissions" x WHERE x."roleId" = r.id AND x."permissionId" = p.id
 );
