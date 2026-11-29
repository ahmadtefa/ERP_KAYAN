-- Restoring a company file replaces the books, so it now needs admin.backup.restore as well as
-- admin.backup. Roles that already hold both admin.backup and admin.roles.manage (administrator
-- level) keep restoring; any other role must be given the restore permission on purpose.
INSERT INTO "role_permissions" ("roleId", "permissionId")
SELECT r.id, p.id
  FROM "roles" r
  JOIN "permissions" b ON b.code = 'admin.backup'
  JOIN "role_permissions" rb ON rb."roleId" = r.id AND rb."permissionId" = b.id
  JOIN "permissions" m ON m.code = 'admin.roles.manage'
  JOIN "role_permissions" rm ON rm."roleId" = r.id AND rm."permissionId" = m.id
  JOIN "permissions" p ON p.code = 'admin.backup.restore'
 WHERE NOT EXISTS (
   SELECT 1 FROM "role_permissions" x WHERE x."roleId" = r.id AND x."permissionId" = p.id
 );
