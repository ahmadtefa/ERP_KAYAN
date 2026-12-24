-- A session that is left idle is still the person's session: a tablet on a counter, a machine in a
-- shop that nobody signed out of. The company says how long that may last, and the program locks
-- itself after it. Half an hour by default; 0 turns the lock off for a company that does not want it.
ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS "sessionIdleMinutes" INTEGER NOT NULL DEFAULT 30;
