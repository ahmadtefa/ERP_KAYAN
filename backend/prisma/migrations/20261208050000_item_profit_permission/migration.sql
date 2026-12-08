-- The item profit report answers "which items make money", which is a
-- different question from "what did the month sell". It is its own grant, and
-- the roles that can already read profit and loss keep that ability here so
-- nobody loses a report they could open yesterday.
INSERT INTO permissions (id, code, "nameEn", "nameAr", module) VALUES
  (gen_random_uuid(), 'reports.item-profit.read', 'View item profit report', 'عرض تقرير ربح الأصناف', 'reports')
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions ("roleId", "permissionId")
SELECT rp."roleId", target.id
  FROM role_permissions rp
  JOIN permissions source ON source.id = rp."permissionId" AND source.code = 'reports.profit-and-loss.read'
  JOIN permissions target ON target.code = 'reports.item-profit.read'
ON CONFLICT DO NOTHING;
