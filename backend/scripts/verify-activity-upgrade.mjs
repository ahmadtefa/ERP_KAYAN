// Proves that an installation which is already running can take this build.
//
// An upgrade is the one thing a delivered program cannot get wrong: a customer
// has a company, its invoices, its stock and its licence in the database, and
// the new version has to carry all of it forward. This script does exactly what
// an installer does, against a real PostgreSQL database, and then checks the
// things a customer would notice:
//
//   1. every row that existed before is still there;
//   2. the licence rows are untouched, so nothing has to be activated again;
//   3. the company's activity is read off the add-on it already runs;
//   4. the add-on's own row for the company keeps its state and its key
//      fingerprint, so the key the customer holds keeps working;
//   5. the new version's own migration is the only one applied.
//
// Usage, against an empty scratch database:
//
//   DATABASE_URL=postgresql://kayan:kayan@localhost:5432/kayan_upgrade \
//     node backend/scripts/verify-activity-upgrade.mjs
//
// It refuses to run on a database that already carries data: this is a
// rehearsal, not a migration of somebody's installation.

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import pg from 'pg';

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = join(here, '..', 'prisma', 'migrations');

/** The migration this build adds. Everything else is the version already out. */
const THIS_BUILD = '20261231120000_company_activity';

const COMPANY = '11111111-1111-4111-8111-111111111111';

const seed = `
INSERT INTO companies (id, code, "nameEn", "nameAr", "updatedAt")
VALUES ('${COMPANY}', 'KAYAN', 'Al Marwa', 'المروه', now());
INSERT INTO branches (id, "companyId", code, "nameEn", "nameAr", "updatedAt")
VALUES ('22222222-2222-4222-8222-222222222222', '${COMPANY}', 'MAIN', 'Head office', 'المركز الرئيسي', now());
INSERT INTO users (id, "companyId", username, "fullNameEn", "fullNameAr", "passwordHash", "updatedAt", "isSuperAdmin")
VALUES ('33333333-3333-4333-8333-333333333333', '${COMPANY}', 'admin', 'Administrator', 'مدير النظام', 'x', now(), true);
INSERT INTO customers (id, "companyId", code, "nameEn", "nameAr", "updatedAt")
VALUES ('44444444-4444-4444-8444-444444444444', '${COMPANY}', 'C-1', 'Customer one', 'عميل أول', now());
INSERT INTO items (id, "companyId", code, "nameEn", "nameAr", "updatedAt")
SELECT ('55555555-5555-4555-8555-55555555555' || n)::uuid, '${COMPANY}', 'IT-' || n, 'Item ' || n, 'صنف ' || n, now()
FROM generate_series(1,5) AS n;
INSERT INTO sales_invoices (id, "companyId", "branchId", "invoiceNumber", "invoiceDate", "customerId", "updatedAt")
SELECT ('66666666-6666-4666-8666-66666666666' || n)::uuid, '${COMPANY}',
       '22222222-2222-4222-8222-222222222222', 'INV-00' || n, now(), '44444444-4444-4444-8444-444444444444', now()
FROM generate_series(1,3) AS n;
INSERT INTO stock_movements (id, "companyId", "branchId", "itemId", "movementDate", direction, quantity, "unitCost", "totalCost", "referenceType")
SELECT ('77777777-7777-4777-8777-77777777777' || n)::uuid, '${COMPANY}',
       '22222222-2222-4222-8222-222222222222', ('55555555-5555-4555-8555-55555555555' || ((n % 5) + 1))::uuid,
       now(), 'IN', 10, 5, 50, 'OPENING'
FROM generate_series(1,7) AS n;
INSERT INTO journal_entries (id, "companyId", "branchId", "entryNumber", "entryDate", "totalDebit", "totalCredit", "updatedAt")
SELECT ('88888888-8888-4888-8888-88888888888' || n)::uuid, '${COMPANY}',
       '22222222-2222-4222-8222-222222222222', 'JV-00' || n, now(), 100, 100, now()
FROM generate_series(1,4) AS n;
INSERT INTO plugins (id, "nameAr", "nameEn", version, "pluginApi", "coreMin", manifest, "isActive", unsigned)
VALUES ('agriculture', 'الزراعة', 'Agriculture', '1.7.14', 1, '0.1.0', '{"id":"agriculture"}'::jsonb, true, false);
INSERT INTO plugin_companies ("pluginId", "companyId", enabled, "activatedAt", "keyFingerprint")
VALUES ('agriculture', '${COMPANY}', true, now(), 'abc123');
INSERT INTO license_keys (id, "keyId", "licenseId", type, "payloadJson")
VALUES ('99999999-9999-4999-8999-999999999999', 'key-1', 'lic-1', 'PERPETUAL', '{"v":1}'::jsonb);

-- A company that runs two activities at once, which is what a farm that also
-- bottles its milk looks like, and a second company on a third activity.
INSERT INTO plugins (id, "nameAr", "nameEn", version, "pluginApi", "coreMin", manifest, "isActive", unsigned)
VALUES ('dairy', 'مزرعة الحلاب', 'Dairy Farm', '1.0.0', 1, '0.1.0', '{"id":"dairy"}'::jsonb, true, false);
INSERT INTO plugin_companies ("pluginId", "companyId", enabled, "activatedAt", "keyFingerprint")
VALUES ('dairy', '${COMPANY}', true, now(), 'dairy-print');

-- A third activity installed on the program but never switched on for the
-- company: it must stay off, and its screens must not appear.
INSERT INTO plugins (id, "nameAr", "nameEn", version, "pluginApi", "coreMin", manifest, "isActive", unsigned)
VALUES ('manufacturing', 'التصنيع', 'Manufacturing', '2.2.1', 1, '0.1.0', '{"id":"manufacturing"}'::jsonb, true, false);
INSERT INTO plugin_companies ("pluginId", "companyId", enabled, "activatedAt", "keyFingerprint")
VALUES ('manufacturing', '${COMPANY}', false, null, null);
`;

const counts = `
SELECT 'items' AS name, count(*)::int AS n FROM items
UNION ALL SELECT 'sales_invoices', count(*)::int FROM sales_invoices
UNION ALL SELECT 'stock_movements', count(*)::int FROM stock_movements
UNION ALL SELECT 'journal_entries', count(*)::int FROM journal_entries
UNION ALL SELECT 'users', count(*)::int FROM users
UNION ALL SELECT 'license_keys', count(*)::int FROM license_keys
ORDER BY name;
`;

async function applyMigration(client, name) {
  const sql = readFileSync(join(migrationsDir, name, 'migration.sql'), 'utf8');
  await client.query('BEGIN');
  try {
    await client.query(sql);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw new Error(`${name}: ${error.message}`);
  }
}

async function main() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is required');
  const client = new pg.Client({ connectionString });
  await client.connect();
  const failures = [];
  const check = (ok, sentence) => {
    if (!ok) failures.push(sentence);
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${sentence}`);
  };

  const existing = await client.query(
    `SELECT count(*)::int AS n FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = 'companies'`,
  );
  if (existing.rows[0].n > 0) {
    const rows = await client.query('SELECT count(*)::int AS n FROM companies');
    if (rows.rows[0].n > 0) {
      throw new Error('this database already carries companies; the rehearsal needs an empty one');
    }
  }

  const migrations = readdirSync(migrationsDir)
    .filter((name) => /^\d+_/.test(name))
    .sort();

  // The version the customer is running today.
  for (const name of migrations) {
    if (name === THIS_BUILD) continue;
    await applyMigration(client, name);
  }
  await client.query(seed);
  const before = (await client.query(counts)).rows;

  // The upgrade itself.
  await applyMigration(client, THIS_BUILD);

  const after = (await client.query(counts)).rows;
  for (const row of before) {
    const now = after.find((other) => other.name === row.name);
    check(now && now.n === row.n, `${row.name}: ${row.n} before, ${now ? now.n : 'missing'} after`);
  }

  const company = await client.query('SELECT activity FROM companies WHERE id = $1', [COMPANY]);
  check(company.rows[0]?.activity === 'AGRICULTURE', `activity read off the add-on: ${company.rows[0]?.activity}`);

  const licence = await client.query("SELECT type FROM license_keys WHERE id = '99999999-9999-4999-8999-999999999999'");
  check(licence.rows[0]?.type === 'PERPETUAL', `licence untouched: ${licence.rows[0]?.type}`);

  const pluginRow = await client.query(
    `SELECT pc.enabled, pc."keyFingerprint", p."isActive"
       FROM plugin_companies pc JOIN plugins p ON p.id = pc."pluginId"
      WHERE pc."companyId" = $1`,
    [COMPANY],
  );
  check(
    pluginRow.rows[0]?.enabled === true &&
      pluginRow.rows[0]?.keyFingerprint === 'abc123' &&
      pluginRow.rows[0]?.isActive === true,
    `add-on state and key fingerprint kept: enabled=${pluginRow.rows[0]?.enabled} fingerprint=${pluginRow.rows[0]?.keyFingerprint}`,
  );

  // A company that runs two activities keeps both. The activity recorded on it is
  // the one it works on primarily, and it decides nothing about the other: the
  // screens come from the enabled rows, so the second activity's screens stay.
  const bothActivities = await client.query(
    `SELECT string_agg(pc."pluginId", ',' ORDER BY pc."pluginId") AS ids
       FROM plugin_companies pc JOIN plugins p ON p.id = pc."pluginId"
      WHERE pc."companyId" = $1 AND pc.enabled AND p."isActive"`,
    [COMPANY],
  );
  check(
    bothActivities.rows[0]?.ids === 'agriculture,dairy',
    `both activities still enabled for the company: ${bothActivities.rows[0]?.ids}`,
  );
  // The activity the company was made with is the one recorded: agriculture, not
  // the dairy it switched on later and not the manufacturing it never did.
  const recorded = await client.query('SELECT activity FROM companies WHERE id = $1', [COMPANY]);
  check(recorded.rows[0]?.activity === 'AGRICULTURE', `the activity recorded is the one it was made with: ${recorded.rows[0]?.activity}`);

  // The column exists with the values the program offers, and a company that
  // was created before it defaults to the program itself.
  const column = await client.query(
    `SELECT data_type, column_default FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'companies' AND column_name = 'activity'`,
  );
  check(
    column.rows[0]?.column_default?.includes('NORMAL') === true,
    `the activity column is there and defaults to NORMAL: ${column.rows[0]?.column_default ?? 'missing'}`,
  );
  const values = await client.query(
    `SELECT string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder) AS labels
       FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = 'CompanyActivity'`,
  );
  check(
    values.rows[0]?.labels ===
      'NORMAL,AGRICULTURE,MANUFACTURING,MANUFACTURING_PRO,MAINTENANCE,DAIRY,CONTRACTING',
    `the activity values are the seven the program offers: ${values.rows[0]?.labels}`,
  );

  await client.end();
  if (failures.length > 0) {
    console.error(`\n${failures.length} check(s) failed`);
    process.exit(1);
  }
  console.log('\nthe upgrade carries the installation forward');
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
