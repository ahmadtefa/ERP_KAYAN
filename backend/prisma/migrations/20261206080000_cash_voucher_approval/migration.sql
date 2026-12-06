-- A receipt or payment made by a user who cannot approve vouchers waits for an
-- approver: it is not posted until another user with cash.vouchers.approve posts
-- it with their own credentials on the same device. Additive only.
ALTER TABLE "cash_vouchers" ADD COLUMN IF NOT EXISTS "approvalRequired" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "cash_vouchers" ADD COLUMN IF NOT EXISTS "approvedBy" UUID;
ALTER TABLE "cash_vouchers" ADD COLUMN IF NOT EXISTS "approvedAt" TIMESTAMP(3);

-- Vouchers that were already drafts when this rule arrived follow it too: a
-- draft whose author cannot approve vouchers waits for someone who can. A
-- draft whose author holds cash.vouchers.approve (directly or through a role,
-- or a super admin) keeps posting as before.
UPDATE "cash_vouchers" v
SET "approvalRequired" = true
WHERE v."status" = 'DRAFT'
  AND v."deletedAt" IS NULL
  AND v."createdBy" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "users" u WHERE u."id" = v."createdBy" AND u."isSuperAdmin")
  AND NOT EXISTS (
    SELECT 1 FROM "user_roles" ur
    JOIN "role_permissions" rp ON rp."roleId" = ur."roleId"
    JOIN "permissions" p ON p."id" = rp."permissionId"
    WHERE ur."userId" = v."createdBy" AND p."code" = 'cash.vouchers.approve'
  )
  AND NOT EXISTS (
    SELECT 1 FROM "user_permissions" up
    JOIN "permissions" p ON p."id" = up."permissionId"
    WHERE up."userId" = v."createdBy" AND up."isDenied" = false AND p."code" = 'cash.vouchers.approve'
  );
