// Returns a test database to the state every real-database suite promises it
// starts from: an empty schema with every migration applied.
//
// Why this exists: a suite that opens a real PostgreSQL connection and creates
// its own company assumes it is the only one doing so. That assumption is true
// for one file and false for a shared database. The clearest example is the
// partial unique index `Company_one_active_company_idx`: the product allows
// exactly one active company (enforce_company_switch() raises on the second),
// so the second suite in a row that inserts an active company fails with a
// unique violation that has nothing to do with the code under test. Fixed ids
// and fixed codes across suites fail the same way.
//
// So the batch runner gives every real-database suite a freshly migrated
// database of its own, one file at a time. This script does the reset; the
// migrations themselves still come from prisma/migrations through
// apply-migrations.mjs, so a reset database is exactly what `migrate deploy`
// would produce.
//
// Safety: this drops a schema. It refuses any database whose name does not
// look like a test database, and it never touches a database outside the one
// DATABASE_URL names.
//
// Usage:
//   DATABASE_URL=... node scripts/reset-test-database.mjs
//   DATABASE_URL=... node scripts/reset-test-database.mjs --quiet

import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import pg from 'pg';

const here = dirname(fileURLToPath(import.meta.url));
const backendDir = join(here, '..');
const quiet = process.argv.includes('--quiet');

const raw = process.env.DATABASE_URL;
if (!raw) {
  console.error('reset-test-database: DATABASE_URL is not set.');
  process.exit(1);
}

let parsed;
try {
  parsed = new URL(raw);
} catch {
  console.error('reset-test-database: DATABASE_URL is not a URL.');
  process.exit(1);
}

const database = parsed.pathname.replace(/^\//, '');
const looksLikeTest = /(_test|_specs|_acceptance|_k6|_bench|^test$)/.test(database);
if (!looksLikeTest && process.env.KAYAN_ALLOW_DB_RESET !== '1') {
  console.error(
    `reset-test-database: refusing to drop the schema of "${database}" because the name does not look like a test database. ` +
      'Set KAYAN_ALLOW_DB_RESET=1 only if you are certain.',
  );
  process.exit(1);
}

const client = new pg.Client({ connectionString: raw });
try {
  await client.connect();
  const user = (await client.query('select current_user as u')).rows[0].u;
  await client.query('drop schema if exists public cascade');
  await client.query('create schema public');
  const quotedUser = `"${String(user).replace(/"/g, '""')}"`;
  await client.query(`grant all on schema public to ${quotedUser}`);
  await client.query('grant all on schema public to public');
} catch (error) {
  console.error(`reset-test-database: could not reset "${database}": ${error.message}`);
  process.exit(1);
} finally {
  await client.end().catch(() => {});
}

const applied = spawnSync(process.execPath, [join(backendDir, 'scripts', 'apply-migrations.mjs')], {
  cwd: backendDir,
  env: process.env,
  encoding: 'utf8',
});
if (applied.status !== 0) {
  console.error(`reset-test-database: migrations failed for "${database}".`);
  if (applied.stdout) console.error(applied.stdout.trim());
  if (applied.stderr) console.error(applied.stderr.trim());
  process.exit(applied.status ?? 1);
}
const count = (applied.stdout.match(/^\s+applied:/gm) ?? []).length;
if (!quiet) console.log(`reset-test-database: "${database}" recreated and ${count} migration(s) applied.`);
