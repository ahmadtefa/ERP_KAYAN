-- People who keep the books or run purchasing must see the amounts on the documents they handle.
-- Existing system roles get the price permissions their job needs (nothing is removed):
--   accountant: sales and purchase prices and item cost; general manager: sales and purchase prices;
--   purchasing manager and clerk: purchase prices.
INSERT INTO "role_permissions" ("roleId", "permissionId")
SELECT r.id, p.id
  FROM "roles" r
  JOIN (VALUES
    ('ACCOUNTANT', 'sales.price.read'),
    ('ACCOUNTANT', 'purchases.price.read'),
    ('ACCOUNTANT', 'inventory.cost.read'),
    ('GENERAL_MANAGER', 'sales.price.read'),
    ('GENERAL_MANAGER', 'purchases.price.read'),
    ('PURCHASING_MANAGER', 'purchases.price.read'),
    ('PURCHASING_CLERK', 'purchases.price.read')
  ) AS pairs(role_code, permission_code) ON r.code = pairs.role_code AND r."deletedAt" IS NULL
  JOIN "permissions" p ON p.code = pairs.permission_code
 WHERE NOT EXISTS (
   SELECT 1 FROM "role_permissions" x WHERE x."roleId" = r.id AND x."permissionId" = p.id
 );
