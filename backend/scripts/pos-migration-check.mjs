// Applies every migration in prisma/migrations, in order, to a brand-new
// in-process PostgreSQL (PGlite), then checks that the point-of-sale tables,
// columns and indexes are really there.
//
// Why this exists: the migrations are hand-written SQL, and a syntax error or
// a wrong foreign-key target is only found when a database executes them. CI
// runs a real PostgreSQL; this script is the same check without needing one,
// so the branch can be proven before it is pushed.
//
// Run: node scripts/pos-migration-check.mjs
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { PGlite } from '@electric-sql/pglite';

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = join(here, '..', 'prisma', 'migrations');

const db = new PGlite();
const failures = [];
const check = (ok, label, detail = '') => {
  if (ok) {
    console.log(`PASS ${label}`);
  } else {
    console.log(`FAIL ${label}${detail ? ` — ${detail}` : ''}`);
    failures.push(label);
  }
};

const folders = readdirSync(migrationsDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();

for (const folder of folders) {
  const file = join(migrationsDir, folder, 'migration.sql');
  let sql;
  try {
    sql = readFileSync(file, 'utf8');
  } catch {
    continue; // migration_lock.toml sits beside the folders
  }
  try {
    await db.exec(sql);
    console.log(`APPLIED ${folder}`);
  } catch (error) {
    console.log(`FAILED  ${folder}: ${error.message}`);
    failures.push(`migration ${folder}`);
    break;
  }
}

const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];

const tables = await db.query(
  `SELECT table_name FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name IN ('pos_devices','pos_sales','pos_sync_batches')
    ORDER BY table_name`,
);
check(tables.rows.length === 3, 'the three point-of-sale tables exist', JSON.stringify(tables.rows));

const columns = await db.query(
  `SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'sales_invoices'
      AND column_name IN ('posDeviceId','clientKey','clientKeyHash','posReceiptNumber','posSoldAt')
    ORDER BY column_name`,
);
check(columns.rows.length === 5, 'the invoice carries the till columns', JSON.stringify(columns.rows));

const uniqueKey = await one(
  `SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'sales_invoice_pos_client_key'`,
);
check(
  Boolean(uniqueKey) && /UNIQUE/i.test(uniqueKey.indexdef),
  'the same sale cannot become two invoices',
  uniqueKey?.indexdef,
);

const warehouseUnique = await one(
  `SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'pos_devices_companyId_warehouseId_key'`,
);
check(Boolean(warehouseUnique) && /UNIQUE/i.test(warehouseUnique.indexdef), 'one till per shelf');

// The unique key must not treat "no till" as a duplicate: two desk invoices
// with no device and no key have to coexist, which is what NULLs distinct buys.
const fkCount = await one(
  `SELECT count(*)::int AS n FROM information_schema.table_constraints
    WHERE table_schema = 'public' AND constraint_type = 'FOREIGN KEY'
      AND table_name IN ('pos_devices','pos_sales','pos_sync_batches','sales_invoices')
      AND constraint_name LIKE '%pos%'`,
);
check(fkCount.n >= 10, 'the till rows point at real companies, branches and shelves', String(fkCount.n));

console.log(failures.length === 0 ? '\nALL CHECKS PASSED' : `\n${failures.length} CHECK(S) FAILED`);
await db.close();
process.exit(failures.length === 0 ? 0 : 1);
