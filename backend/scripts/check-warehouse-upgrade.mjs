/**
 * Read-only pre-upgrade check for the warehouse tables. Nothing is written.
 *
 * Three reports, each one a condition that stops or silently skews an
 * upgrade:
 *
 *   1. stock_take_lines rows that duplicate (session, item, lot, shelf) -
 *      migration 20261125050000_stock_take_line_unique_shelf REFUSES to run
 *      while any exist, and every later migration waits behind it. The
 *      migration itself changes nothing, so these rows must be reviewed and
 *      merged by hand first; the exact groups are printed below.
 *
 *   2. warehouse_stock_balances rows with a negative quantity - the
 *      non-negative constraint (20261201020000) is NOT VALID against legacy
 *      rows, so old negatives survive it. They are listed so the company can
 *      correct them before anyone validates the constraint.
 *
 *   3. Items whose branch balance (stock_balances) disagrees with the sum of
 *      their warehouse balances (warehouse_stock_balances) - the symptom the
 *      upgrade backfill can leave behind (a residual posted to the default
 *      warehouse, or a branch whose warehouses are all deleted). reconcile()
 *      reports the same difference forever until it is corrected.
 *
 * Exit code 1 when any of the three finds rows, 0 when all are clean.
 * Usage: node scripts/check-warehouse-upgrade.mjs   (reads DATABASE_URL,
 * or backend/.env, exactly like apply-migrations.mjs)
 */
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import pg from 'pg';

const here = dirname(fileURLToPath(import.meta.url));
const backendDir = join(here, '..');

function loadEnvFile() {
  const file = join(backendDir, '.env');
  if (!existsSync(file)) return;
  if (typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(file);
    return;
  }
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!match) continue;
    const value = match[2].replace(/^["']|["']$/g, '');
    if (process.env[match[1]] === undefined) process.env[match[1]] = value;
  }
}

loadEnvFile();
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error('check-warehouse-upgrade: DATABASE_URL is not set');
  process.exit(2);
}

const client = new pg.Client({ connectionString });
await client.connect();

let problems = 0;

// 1. Duplicate (session, item, lot, shelf) count lines.
const duplicates = await client.query(`
  SELECT s."code" AS session_code, l."itemId",
         COALESCE(l."batchId", '00000000-0000-0000-0000-000000000000'::uuid) AS lot,
         COALESCE(l."storageLocationId", '00000000-0000-0000-0000-000000000000'::uuid) AS shelf,
         count(*) AS rows
    FROM "stock_take_lines" l
    JOIN "stock_take_sessions" s ON s."id" = l."sessionId"
   GROUP BY 1, 2, 3, 4
  HAVING count(*) > 1
   ORDER BY 1, 2
   LIMIT 50`);
if (duplicates.rows.length > 0) {
  problems += 1;
  console.log(`FAIL  ${duplicates.rows.length} duplicated (session, item, lot, shelf) count group(s):`);
  for (const row of duplicates.rows) {
    console.log(`      session ${row.session_code} item ${row.itemId} lot ${row.lot} shelf ${row.shelf}: ${row.rows} rows`);
  }
  console.log('      Migration 20261125050000 refuses to run while these exist.');
  console.log('      Review each count with the administrator, keep one row per group');
  console.log('      (summing the counted quantities into it), and delete the rest.');
} else {
  console.log('PASS  no duplicated stock-take count lines');
}

// 2. Negative warehouse balances left over from before the constraint.
const negatives = await client.query(`
  SELECT "companyId", "branchId", "warehouseId", "itemId", "quantity"::text AS quantity
    FROM "warehouse_stock_balances"
   WHERE "quantity" < 0
   ORDER BY "companyId", "warehouseId", "itemId"
   LIMIT 50`);
if (negatives.rows.length > 0) {
  problems += 1;
  console.log(`FAIL  ${negatives.rows.length} warehouse balance row(s) below zero:`);
  for (const row of negatives.rows) {
    console.log(`      warehouse ${row.warehouseId} item ${row.itemId}: ${row.quantity}`);
  }
  console.log('      The non-negative constraint only guards new writes; correct these');
  console.log('      with a stock adjustment before the constraint is ever validated.');
} else {
  console.log('PASS  no negative warehouse balances');
}

// 3. Branch balance vs the sum of its warehouses.
const mismatches = await client.query(`
  WITH per_warehouse AS (
    SELECT "companyId", "branchId", "itemId", SUM("quantity") AS q
      FROM "warehouse_stock_balances"
     GROUP BY 1, 2, 3
  )
  SELECT b."companyId", b."branchId", b."itemId",
         b."quantity"::text AS branch_quantity,
         COALESCE(w.q, 0)::text AS warehouse_sum
    FROM "stock_balances" b
    LEFT JOIN per_warehouse w
      ON w."companyId" = b."companyId" AND w."branchId" = b."branchId" AND w."itemId" = b."itemId"
   WHERE b."quantity" <> COALESCE(w.q, 0)
   ORDER BY b."companyId", b."itemId"
   LIMIT 50`);
if (mismatches.rows.length > 0) {
  problems += 1;
  console.log(`FAIL  ${mismatches.rows.length} item(s) whose branch balance differs from the warehouse sum:`);
  for (const row of mismatches.rows) {
    console.log(`      item ${row.itemId}: branch ${row.branch_quantity} vs warehouses ${row.warehouse_sum}`);
  }
  console.log('      reconcile() will keep reporting this difference until it is corrected.');
} else {
  console.log('PASS  every branch balance equals the sum of its warehouses');
}

await client.end();
if (problems > 0) {
  console.log(`check-warehouse-upgrade: ${problems} check(s) need attention before upgrading`);
  process.exit(1);
}
console.log('check-warehouse-upgrade: all checks passed');
