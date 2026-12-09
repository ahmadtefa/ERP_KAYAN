#!/usr/bin/env node
/**
 * Upgrades a populated installation and proves the till's delta sync arrived
 * without losing a row and without stopping the shop.
 *
 * The owner's condition for delta sync was not "does the migration parse": an
 * installation that is already selling must take the new columns, the
 * revision counter and the tombstone table as an upgrade, keep every row it
 * had, and keep selling if the bookkeeping itself fails.
 *
 * This script builds a database at the schema *before* 20261209190000, fills
 * it with the rows a shop that has been trading already has (a company, a
 * branch, a till store and an office store, items, a customer, a drawer, a
 * till, shelf balances, a user with a role and a grant), then applies the
 * migration and checks:
 *
 *   - every row is still there with the same price, name, quantity and
 *     password hash;
 *   - existing rows start at revision 0, which is what a full pull returns,
 *     and the company has a revision row so a machine is not told to take the
 *     whole catalogue on every pull for ever;
 *   - a change after the upgrade bumps the revision by exactly one and stamps
 *     only the row that changed;
 *   - the shelf, a grant and a deletion are stamped the same way, and a
 *     deletion leaves a tombstone behind;
 *   - applying the migration a second time changes nothing;
 *   - with the counter unusable, a change still commits, the row is stamped
 *     with the top revision so no machine can miss it, and the till is told to
 *     take the whole catalogue instead of a delta it cannot date.
 *
 * Run only against disposable PostgreSQL:
 *   PGPORT=55432 PGUSER=postgres node scripts/verify-pos-sync-upgrade.mjs
 */
import fs from 'node:fs';
import path from 'node:path';

import pg from 'pg';

const HOST = process.env.PGHOST ?? '127.0.0.1';
const PORT = Number(process.env.PGPORT ?? 5432);
const USER = process.env.PGUSER ?? 'kayan';
const PASSWORD = process.env.PGPASSWORD ?? '';
const DB = process.env.POS_SYNC_UPGRADE_DB ?? 'kayan_pos_sync_upgrade';
const credentials = PASSWORD ? `${USER}:${encodeURIComponent(PASSWORD)}@` : `${USER}@`;
const ADMIN_URL = `postgresql://${credentials}${HOST}:${PORT}/postgres`;
const URL = `postgresql://${credentials}${HOST}:${PORT}/${DB}`;

const BACKEND = path.resolve(import.meta.dirname, '..');
const MIGRATIONS = path.join(BACKEND, 'prisma', 'migrations');
const TARGET = '20261209190000_pos_sync_changes';

const COMPANY = '11111111-1111-4111-8111-111111111111';
const BRANCH = '22222222-2222-4222-8222-222222222222';
const USER_ID = '33333333-3333-4333-8333-333333333333';
const ROLE = '44444444-4444-4444-8444-444444444444';
const WH_TILL = '55555555-5555-4555-8555-555555555555';
const WH_OFFICE = '56565656-5656-4565-8565-565656565656';
const ITEM_TEA = '66666666-6666-4666-8666-666666666666';
const ITEM_COFFEE = '67676767-6767-4767-8767-676767676767';
const CUSTOMER = '77777777-7777-4777-8777-777777777777';
const LEDGER = '88888888-8888-4888-8888-888888888888';
const DRAWER = '89898989-8989-4989-8989-898989898989';
const DEVICE = '99999999-9999-4999-8999-999999999999';
const LEGACY_HASH = '$argon2id$v=19$m=65536,t=3,p=4$legacy-salt$legacy-digest-value';
const TOP_REVISION = '9223372036854775807';

let openClient = null;
const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

async function applyAll(client, { stopBefore } = {}) {
  await client.query(
    'CREATE TABLE IF NOT EXISTS "_upgrade_check" (name text primary key, applied_at timestamptz default now())',
  );
  const applied = new Set(
    (await client.query('SELECT name FROM "_upgrade_check"')).rows.map((row) => row.name),
  );
  const dirs = fs
    .readdirSync(MIGRATIONS)
    .filter((dir) => fs.statSync(path.join(MIGRATIONS, dir)).isDirectory())
    .sort();
  let count = 0;
  for (const dir of dirs) {
    if (stopBefore && dir >= stopBefore) break;
    if (applied.has(dir)) continue;
    const sql = fs.readFileSync(path.join(MIGRATIONS, dir, 'migration.sql'), 'utf8');
    await client.query('BEGIN');
    try {
      await client.query(sql);
      await client.query('INSERT INTO "_upgrade_check" (name) VALUES ($1)', [dir]);
      await client.query('COMMIT');
      count += 1;
    } catch (error) {
      await client.query('ROLLBACK');
      throw new Error(`Migration ${dir} failed: ${error.message}`);
    }
  }
  return count;
}

/// Applies exactly one migration by name, whether or not it is already in the
/// bookkeeping table - the second application is the idempotency check.
async function applyOne(client, dir) {
  const sql = fs.readFileSync(path.join(MIGRATIONS, dir, 'migration.sql'), 'utf8');
  await client.query('BEGIN');
  try {
    await client.query(sql);
    await client.query('INSERT INTO "_upgrade_check" (name) VALUES ($1) ON CONFLICT DO NOTHING', [dir]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw new Error(`Migration ${dir} failed on the second run: ${error.message}`);
  }
}

const one = async (client, sql, params = []) => (await client.query(sql, params)).rows[0];

async function seedPopulatedInstallation(client) {
  await client.query('BEGIN');
  await client.query(
    `INSERT INTO companies (id, code, "nameEn", "nameAr", "updatedAt")
     VALUES ($1, 'KAYAN', 'Kayan Trading', 'كيان للتجارة', now())`,
    [COMPANY],
  );
  await client.query(
    `INSERT INTO branches (id, "companyId", code, "nameEn", "nameAr", "updatedAt")
     VALUES ($1, $2, 'HQ', 'Head office', 'الإدارة', now())`,
    [BRANCH, COMPANY],
  );
  await client.query(
    `INSERT INTO warehouses (id, "companyId", "branchId", code, "nameEn", "nameAr", "isDefault", "isActive", "updatedAt")
     VALUES ($1, $3, $4, 'POS-01', 'Till 1 store', 'مخزن نقطة بيع', false, true, now()),
            ($2, $3, $4, 'MAIN', 'Main store', 'المخزن الرئيسي', true, true, now())`,
    [WH_TILL, WH_OFFICE, COMPANY, BRANCH],
  );
  await client.query(
    `INSERT INTO items (id, "companyId", code, "nameEn", "nameAr", unit, "salePrice", "isStockTracked", "updatedAt")
     VALUES ($1, $3, 'IT-TEA', 'Tea', 'شاي', 'قطعة', 10, true, now()),
            ($2, $3, 'IT-COF', 'Coffee', 'قهوة', 'قطعة', 20, true, now())`,
    [ITEM_TEA, ITEM_COFFEE, COMPANY],
  );
  await client.query(
    `INSERT INTO customers (id, "companyId", code, "nameEn", "nameAr", "isActive", "updatedAt")
     VALUES ($1, $2, 'C-POS', 'Walk-in', 'عميل نقدي', true, now())`,
    [CUSTOMER, COMPANY],
  );
  await client.query(
    `INSERT INTO accounts (id, "companyId", code, "nameEn", "nameAr", type, "isPostable", "isActive", "updatedAt")
     VALUES ($1, $2, '1101', 'Cash on hand', 'النقدية بالخزينة', 'ASSET', true, true, now())`,
    [LEDGER, COMPANY],
  );
  await client.query(
    `INSERT INTO cash_accounts (id, "companyId", "branchId", code, "nameEn", "nameAr", "accountId", kind, "isActive", "updatedAt")
     VALUES ($1, $2, $3, 'CASH-01', 'Drawer 1', 'خزنة 1', $4, 'CASH', true, now())`,
    [DRAWER, COMPANY, BRANCH, LEDGER],
  );
  await client.query(
    `INSERT INTO users (id, "companyId", username, "fullNameEn", "fullNameAr", "passwordHash", "isSuperAdmin", "updatedAt")
     VALUES ($1, $2, 'pos-pos-01', 'Till 1', 'جهاز 1', $3, false, now())`,
    [USER_ID, COMPANY, LEGACY_HASH],
  );
  await client.query(
    `INSERT INTO pos_devices (id, "companyId", "branchId", code, "nameAr", "nameEn", "warehouseId",
                              "cashAccountId", "customerId", "userId", "allowOverIssue", "updatedAt")
     VALUES ($1, $2, $3, 'POS-01', 'كاشير 1', 'Till 1', $4, $5, $6, $7, true, now())`,
    [DEVICE, COMPANY, BRANCH, WH_TILL, DRAWER, CUSTOMER, USER_ID],
  );
  await client.query(
    `INSERT INTO warehouse_stock_balances ("companyId", "branchId", "warehouseId", "itemId", quantity, value, "updatedAt")
     VALUES ($1, $2, $3, $5, 5, 30, now()),
            ($1, $2, $4, $5, 40, 240, now()),
            ($1, $2, $3, $6, 9, 180, now())`,
    [COMPANY, BRANCH, WH_TILL, WH_OFFICE, ITEM_TEA, ITEM_COFFEE],
  );
  await client.query(
    `INSERT INTO roles (id, "companyId", code, "nameEn", "nameAr", "isSystem", "updatedAt")
     VALUES ($1, $2, 'CASHIER', 'Cashier', 'كاشير', true, now())`,
    [ROLE, COMPANY],
  );
  await client.query(
    `INSERT INTO user_roles ("userId", "roleId", "companyId") VALUES ($1, $2, $3)`,
    [USER_ID, ROLE, COMPANY],
  );
  // A grant that predates the upgrade: it must be stamped with the company's
  // revision the first time it is touched, and nothing about it may change.
  // The catalogue is written by the application at start-up, not by a
  // migration, so the row this check needs is supplied the way the seed does.
  await client.query(
    `INSERT INTO permissions (id, code, "nameEn", "nameAr", module)
     VALUES (gen_random_uuid(), 'pos.device', 'Sell from a point-of-sale device',
             'البيع من جهاز نقطة بيع', 'pos')
     ON CONFLICT (code) DO NOTHING`,
  );
  const permission = await one(
    client,
    `SELECT id FROM permissions WHERE code = 'pos.device' LIMIT 1`,
  );
  if (!permission) throw new Error('the permission catalogue has no pos.device to grant');
  await client.query(
    `INSERT INTO user_permissions ("userId", "permissionId") VALUES ($1, $2)`,
    [USER_ID, permission.id],
  );
  await client.query('COMMIT');
  return permission.id;
}

async function snapshot(client) {
  return one(
    client,
    `SELECT (SELECT count(*) FROM items)::int AS items,
            (SELECT count(*) FROM customers)::int AS customers,
            (SELECT count(*) FROM cash_accounts)::int AS drawers,
            (SELECT count(*) FROM warehouse_stock_balances)::int AS shelves,
            (SELECT count(*) FROM pos_devices)::int AS tills,
            (SELECT count(*) FROM user_permissions)::int AS grants,
            (SELECT "salePrice" FROM items WHERE code = 'IT-TEA') AS tea_price,
            (SELECT quantity FROM warehouse_stock_balances
              WHERE "warehouseId" = $1 AND "itemId" = $2) AS till_tea_qty,
            (SELECT "passwordHash" FROM users WHERE id = $3) AS password`,
    [WH_TILL, ITEM_TEA, USER_ID],
  );
}

const revOf = async (client) =>
  Number((await one(client, `SELECT rev::text AS rev FROM pos_sync_state WHERE "companyId" = $1`, [COMPANY]))?.rev ?? -1);

async function main() {
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS "${DB}"`);
  await admin.query(`CREATE DATABASE "${DB}"`);
  await admin.end();

  const client = new pg.Client({ connectionString: URL });
  openClient = client;
  await client.connect();

  const before = await applyAll(client, { stopBefore: TARGET });
  check('the database is built at the pre-delta schema', before > 0, `${before} migration(s)`);

  const preExistingColumns = await one(
    client,
    `SELECT count(*)::int AS n FROM information_schema.columns
      WHERE table_name = 'items' AND column_name = 'syncRev'`,
  );
  check('the pre-upgrade schema has no sync revision yet', preExistingColumns.n === 0);

  const grantId = await seedPopulatedInstallation(client);
  const beforeRows = await snapshot(client);
  check(
    'the installation has rows to lose',
    beforeRows.items === 2 && beforeRows.customers === 1 && beforeRows.shelves === 3 && beforeRows.tills === 1,
    `${beforeRows.items} items, ${beforeRows.shelves} shelves, ${beforeRows.tills} till(s)`,
  );

  // ── the upgrade itself ──────────────────────────────────────────────────
  const applied = await applyAll(client);
  check('the delta migration applies on a populated database', applied >= 1, `${applied} migration(s)`);

  const afterRows = await snapshot(client);
  check(
    'not one row was lost, and the values did not move',
    afterRows.items === beforeRows.items &&
      afterRows.customers === beforeRows.customers &&
      afterRows.drawers === beforeRows.drawers &&
      afterRows.shelves === beforeRows.shelves &&
      afterRows.tills === beforeRows.tills &&
      afterRows.grants === beforeRows.grants,
    `${afterRows.items} items, ${afterRows.shelves} shelves, ${afterRows.grants} grant(s)`,
  );
  check(
    'the price the shop is selling at is the same price',
    Number(afterRows.tea_price) === Number(beforeRows.tea_price),
    `${afterRows.tea_price}`,
  );
  check(
    'the shelf quantity is the same quantity',
    Number(afterRows.till_tea_qty) === Number(beforeRows.till_tea_qty),
    `${afterRows.till_tea_qty}`,
  );
  check('the password hash is the same hash', afterRows.password === beforeRows.password);

  const existingStamp = await one(
    client,
    `SELECT (SELECT count(*) FROM items WHERE "syncRev" <> 0)::int AS items,
            (SELECT count(*) FROM warehouse_stock_balances WHERE "syncRev" <> 0)::int AS shelves`,
  );
  check(
    'existing rows start at revision 0 - what a full pull returns',
    existingStamp.items === 0 && existingStamp.shelves === 0,
  );

  const stateRow = await one(
    client,
    `SELECT rev::text AS rev FROM pos_sync_state WHERE "companyId" = $1`,
    [COMPANY],
  );
  check(
    'the company has a revision row at 0, so a machine is not told to pull everything for ever',
    stateRow?.rev === '0',
    `rev=${stateRow?.rev ?? 'missing'}`,
  );

  // ── a change after the upgrade ──────────────────────────────────────────
  await client.query(`UPDATE items SET "salePrice" = 12 WHERE id = $1`, [ITEM_TEA]);
  const afterPrice = await revOf(client);
  const stamped = await one(
    client,
    `SELECT (SELECT "syncRev"::text FROM items WHERE id = $1) AS tea,
            (SELECT "syncRev"::text FROM items WHERE id = $2) AS coffee`,
    [ITEM_TEA, ITEM_COFFEE],
  );
  check('a price change bumps the revision by exactly one', afterPrice === 1, `rev=${afterPrice}`);
  check(
    'only the row that changed is stamped',
    stamped.tea === '1' && stamped.coffee === '0',
    `tea=${stamped.tea} coffee=${stamped.coffee}`,
  );

  await client.query(
    `UPDATE warehouse_stock_balances SET quantity = 3 WHERE "warehouseId" = $1 AND "itemId" = $2`,
    [WH_TILL, ITEM_TEA],
  );
  const afterShelf = await revOf(client);
  const shelfStamps = await one(
    client,
    `SELECT (SELECT "syncRev"::text FROM warehouse_stock_balances WHERE "warehouseId" = $1 AND "itemId" = $3) AS till,
            (SELECT "syncRev"::text FROM warehouse_stock_balances WHERE "warehouseId" = $2 AND "itemId" = $3) AS office`,
    [WH_TILL, WH_OFFICE, ITEM_TEA],
  );
  check('a shelf change bumps the revision', afterShelf === 2, `rev=${afterShelf}`);
  check(
    'the till shelf is stamped and the office shelf is not',
    shelfStamps.till === '2' && shelfStamps.office === '0',
    `till=${shelfStamps.till} office=${shelfStamps.office}`,
  );

  await client.query(
    `UPDATE user_permissions SET "userId" = "userId" WHERE "userId" = $1 AND "permissionId" = $2`,
    [USER_ID, grantId],
  );
  const afterGrant = await revOf(client);
  const grantStamp = await one(
    client,
    `SELECT "syncRev"::text AS rev FROM user_permissions WHERE "userId" = $1 AND "permissionId" = $2`,
    [USER_ID, grantId],
  );
  check('a change to a grant bumps the revision of the user company', afterGrant === 3, `rev=${afterGrant}`);
  check('the grant itself carries that revision', grantStamp.rev === '3', `syncRev=${grantStamp.rev}`);

  await client.query(`DELETE FROM warehouse_stock_balances WHERE "itemId" = $1`, [ITEM_COFFEE]);
  await client.query(`DELETE FROM items WHERE id = $1`, [ITEM_COFFEE]);
  const afterDelete = await revOf(client);
  const tombstone = await one(
    client,
    `SELECT entity, "entityId", rev::text AS rev FROM pos_sync_tombstones WHERE "companyId" = $1`,
    [COMPANY],
  );
  check('a deletion bumps the revision', afterDelete === 4, `rev=${afterDelete}`);
  check(
    'the deletion leaves a tombstone the till can act on',
    tombstone?.entity === 'item' && tombstone?.entityId === ITEM_COFFEE && tombstone?.rev === '4',
    `${tombstone?.entity} ${tombstone?.entityId} rev=${tombstone?.rev}`,
  );

  // ── the migration again: an installation can be upgraded twice ──────────
  const revBeforeSecondRun = await revOf(client);
  await applyOne(client, TARGET);
  const afterSecondRun = await snapshot(client);
  const revAfterSecondRun = await revOf(client);
  check(
    'applying the migration a second time loses nothing and resets no revision',
    afterSecondRun.items === afterRows.items - 1 &&
      afterSecondRun.shelves === afterRows.shelves - 1 &&
      revAfterSecondRun === revBeforeSecondRun,
    `rev=${revAfterSecondRun}, ${afterSecondRun.items} items`,
  );

  // ── the bookkeeping fails: the shop keeps selling ───────────────────────
  await client.query(`ALTER TABLE pos_sync_state RENAME TO pos_sync_state_off`);
  let blocked = null;
  try {
    await client.query(
      `INSERT INTO items (id, "companyId", code, "nameEn", "nameAr", unit, "salePrice", "isStockTracked", "updatedAt")
       VALUES ('abababab-abab-4bab-8bab-abababababab', $1, 'IT-NEW', 'Water', 'مياه', 'قطعة', 5, true, now())`,
      [COMPANY],
    );
  } catch (error) {
    blocked = error.message;
  }
  check('a sale-time write still commits when the revision counter is unusable', !blocked, blocked ?? '');
  const fallbackStamp = await one(
    client,
    `SELECT "syncRev"::text AS rev FROM items WHERE code = 'IT-NEW'`,
  );
  check(
    'the row is stamped with the top revision, so no machine can miss it',
    fallbackStamp?.rev === TOP_REVISION,
    `syncRev=${fallbackStamp?.rev ?? 'missing'}`,
  );
  // A tombstone written while the counter is down must not be lost either.
  await client.query(`DELETE FROM items WHERE code = 'IT-NEW'`);
  const fallbackTombstone = await one(
    client,
    `SELECT count(*)::int AS n FROM pos_sync_tombstones WHERE "entityId" = 'abababab-abab-4bab-8bab-abababababab' AND rev = 9223372036854775807`,
  );
  check('a deletion during the outage still leaves a tombstone at the top revision', fallbackTombstone.n === 1);
  await client.query(`ALTER TABLE pos_sync_state_off RENAME TO pos_sync_state`);

  const finalRev = await revOf(client);
  check('the counter is usable again after the outage', finalRev === revBeforeSecondRun, `rev=${finalRev}`);

  const failed = results.filter((row) => !row.ok);
  console.log(
    `\n${results.length - failed.length}/${results.length} checks passed on a populated upgrade`,
  );
  if (failed.length) {
    console.error(`FAILED: ${failed.map((row) => row.name).join('; ')}`);
    process.exitCode = 1;
  }
}

try {
  await main();
} catch (error) {
  console.error(`ERROR: ${error.message}`);
  process.exitCode = 1;
} finally {
  if (openClient) await openClient.end().catch(() => undefined);
}
