-- An add-on installed from a package that carries no vendor signature is recorded as such, so the
-- add-ons screen can say it out loud instead of leaving the fact in the log. Every row that exists
-- before this migration was installed by the build that did not check signatures: it is marked
-- unsigned, because nobody can prove otherwise.
ALTER TABLE plugins ADD COLUMN IF NOT EXISTS unsigned BOOLEAN NOT NULL DEFAULT false;
UPDATE plugins SET unsigned = true;
