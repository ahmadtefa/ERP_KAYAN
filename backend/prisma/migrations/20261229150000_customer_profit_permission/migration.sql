-- The customer profit report answers "which customers make money", which is a
-- different question from "what did the month sell" and from "which items make
-- money". It is its own grant, and the roles that can already read the item
-- profit report keep that ability here so nobody loses a screen they could
-- open yesterday.
INSERT INTO permissions (id, code, "nameEn", "nameAr", module) VALUES
  (gen_random_uuid(), 'reports.customer-profit.read', 'View customer profit report', 'عرض تقرير ربحية العملاء', 'reports')
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions ("roleId", "permissionId")
SELECT rp."roleId", target.id
  FROM role_permissions rp
  JOIN permissions source ON source.id = rp."permissionId" AND source.code = 'reports.item-profit.read'
  JOIN permissions target ON target.code = 'reports.customer-profit.read'
ON CONFLICT DO NOTHING;
