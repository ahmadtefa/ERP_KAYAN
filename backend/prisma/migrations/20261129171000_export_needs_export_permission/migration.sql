-- Exporting a document now needs the export permission; reading it no longer opens the file.
-- Every role that could read a kind of document keeps exporting it: it is given the matching
-- export permission here. Taking that away from a role is then a deliberate choice on the role screen.
INSERT INTO "role_permissions" ("roleId", "permissionId")
SELECT DISTINCT r.id, p.id
  FROM "roles" r
  JOIN (VALUES
    ('sales.invoices.read', 'sales.invoices.export'),
    ('sales.orders.read', 'sales.invoices.export'),
    ('purchases.invoices.read', 'purchases.invoices.export'),
    ('purchases.orders.read', 'purchases.invoices.export'),
    ('inventory.stock.read', 'inventory.export'),
    ('cash.vouchers.read', 'cash.vouchers.export'),
    ('sales.quotations.read', 'sales.quotations.export'),
    ('accounting.journal.read', 'reports.export')
  ) AS pairs(read_code, export_code) ON TRUE
  JOIN "permissions" src ON src.code = pairs.read_code
  JOIN "role_permissions" rp ON rp."roleId" = r.id AND rp."permissionId" = src.id
  JOIN "permissions" p ON p.code = pairs.export_code
 WHERE NOT EXISTS (
   SELECT 1 FROM "role_permissions" x WHERE x."roleId" = r.id AND x."permissionId" = p.id
 );
