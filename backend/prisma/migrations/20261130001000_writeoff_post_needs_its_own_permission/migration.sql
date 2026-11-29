-- Posting a write-off through the general stock-document route now needs inventory.writeoff.post.
-- Roles that could post write-offs that way (they hold both stock adjust and write-off create) keep the ability.
INSERT INTO "role_permissions" ("roleId", "permissionId")
SELECT DISTINCT a."roleId", target.id
  FROM "role_permissions" a
  JOIN "permissions" pa ON pa.id = a."permissionId" AND pa.code = 'inventory.stock.adjust'
  JOIN "role_permissions" b ON b."roleId" = a."roleId"
  JOIN "permissions" pb ON pb.id = b."permissionId" AND pb.code = 'inventory.writeoff.create'
  JOIN "permissions" target ON target.code = 'inventory.writeoff.post'
 WHERE NOT EXISTS (
   SELECT 1 FROM "role_permissions" x WHERE x."roleId" = a."roleId" AND x."permissionId" = target.id
 );
