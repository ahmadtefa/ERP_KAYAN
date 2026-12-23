-- Licence management permission. Applying a licence key is an owner's decision,
-- not something every signed-in user may do. Reading the licence state stays
-- open to any signed-in user: the shell needs it to draw the screen.
INSERT INTO permissions (id, code, "nameEn", "nameAr", module)
VALUES (gen_random_uuid(), 'admin.license.manage', 'Manage the licence: activate, renew, seats and transfer', 'إدارة الترخيص: التفعيل والتجديد والمستخدمين والنقل', 'admin')
ON CONFLICT (code) DO NOTHING;

-- Every role that could already administer the company or its users keeps the
-- licence screen after the upgrade: it was open to all of them before.
INSERT INTO role_permissions ("roleId", "permissionId")
SELECT DISTINCT rp."roleId", v.id
FROM role_permissions rp
JOIN permissions p ON p.id = rp."permissionId"
JOIN permissions v ON v.code = 'admin.license.manage'
WHERE p.code IN ('admin.company.manage', 'admin.users.manage')
ON CONFLICT ("roleId", "permissionId") DO NOTHING;
