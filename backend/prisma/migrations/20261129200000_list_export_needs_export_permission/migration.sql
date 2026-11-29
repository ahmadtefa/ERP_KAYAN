-- Exporting a list (customers, suppliers, items, ledger lists) needs the export permission of its area.
-- A new permission covers customer and supplier lists; every role that could read them keeps exporting.
INSERT INTO "permissions" ("id", "code", "nameEn", "nameAr", "module")
SELECT gen_random_uuid(), 'parties.export', 'Export customer and supplier lists', 'تصدير قوائم العملاء والموردين', 'parties'
 WHERE NOT EXISTS (SELECT 1 FROM "permissions" WHERE code = 'parties.export');

INSERT INTO "role_permissions" ("roleId", "permissionId")
SELECT DISTINCT r.id, p.id
  FROM "roles" r
  JOIN (VALUES
    ('parties.customers.read', 'parties.export'),
    ('parties.suppliers.read', 'parties.export'),
    ('inventory.items.read', 'inventory.export'),
    ('cash.accounts.read', 'cash.vouchers.export'),
    ('accounting.accounts.read', 'reports.export'),
    ('accounting.periods.read', 'reports.export'),
    ('admin.audit.read', 'reports.export')
  ) AS pairs(read_code, export_code) ON TRUE
  JOIN "permissions" src ON src.code = pairs.read_code
  JOIN "role_permissions" rp ON rp."roleId" = r.id AND rp."permissionId" = src.id
  JOIN "permissions" p ON p.code = pairs.export_code
 WHERE NOT EXISTS (
   SELECT 1 FROM "role_permissions" x WHERE x."roleId" = r.id AND x."permissionId" = p.id
 );
