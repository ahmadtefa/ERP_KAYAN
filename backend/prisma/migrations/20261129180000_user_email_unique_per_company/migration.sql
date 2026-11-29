-- An email address is unique inside one company, not across the installation:
-- a second company must be able to use an address the first one already has,
-- and the refusal must not tell a user that another company holds it.
DROP INDEX IF EXISTS "users_email_key";
CREATE UNIQUE INDEX IF NOT EXISTS "users_companyId_email_key" ON "users"("companyId", "email");
