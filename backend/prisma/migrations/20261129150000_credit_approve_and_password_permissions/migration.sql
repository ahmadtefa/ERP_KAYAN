-- Credit-limit overrides are signed by the administrator and the finance manager (credit control),
-- not by the people who sell. The user-password permission is now enforced by the API, so the
-- administrator must hold it explicitly.
INSERT INTO role_permissions ("roleId", "permissionId")
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code IN ('sales.credit.approve','admin.users.password')
WHERE r.code = 'ADMIN' AND r."deletedAt" IS NULL
ON CONFLICT ("roleId", "permissionId") DO NOTHING;

INSERT INTO role_permissions ("roleId", "permissionId")
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code = 'sales.credit.approve'
WHERE r.code = 'FINANCE_MANAGER' AND r."deletedAt" IS NULL
ON CONFLICT ("roleId", "permissionId") DO NOTHING;
