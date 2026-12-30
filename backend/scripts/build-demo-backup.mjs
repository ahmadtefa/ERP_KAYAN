#!/usr/bin/env node
/**
 * Builds the one downloadable demo backup file.
 *
 * The file it produces is a real PostgreSQL Custom-format archive, made by
 * the program's own backup route — not a copy of the folder, not a script,
 * not a pile of spreadsheets. Restoring it through the Restore Backup screen
 * is the test this script runs at the end, against a second throwaway
 * database, before it is willing to call the file finished.
 *
 *   1. a clean, throwaway database is created and every real migration is
 *      applied to it — no table is hand-made here;
 *   2. the fictional demo company is built into it through the real schema,
 *      the real enums and balanced books;
 *   3. the API is started against that database and asked, over HTTP, to take
 *      a complete backup — the same call the Backup screen makes;
 *   4. the archive is verified by the program itself, and its database dump is
 *      read back with `pg_restore --list`, the way an upload is checked before
 *      it is trusted;
 *   5. a second clean database is created and the exact file from step 3 is
 *      restored into it, through the program's complete restore route;
 *   6. the restored books are counted and the accounting totals compared, and
 *      only then is the file copied out and named.
 *
 * Environment:
 *   DATABASE_URL          the throwaway database the demo is built in
 *                         (default postgresql://kayan:kayan@127.0.0.1:5432/erp_kayan_demo)
 *   ADMIN_DATABASE_URL    used only to create and drop the throwaway
 *                         databases (default: the same server's `postgres`)
 *   KAYAN_RESTORE_URL     the second throwaway database the file is restored
 *                         into (default: …erp_kayan_demo_restore)
 *   PSQL / PG_DUMP / PG_RESTORE   paths to the PostgreSQL client tools
 *   OUT_DIR               where the finished file is written (default ./dist-demo)
 *
 * Nothing here touches the database the program normally runs on: two
 * databases are created and dropped, and both names are chosen here.
 */
import { booksOf } from './trial-balance-books.mjs';
import { execFileSync, spawn } from 'node:child_process';
import {
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const backendDir = join(here, '..');

const PSQL = process.env.PSQL ?? 'psql';
/// The build the file is produced against. A company file carries that build's
/// permission catalogue, so the commit is written into its header and a
/// mismatch is visible instead of surfacing later as missing grants.
const BUILD_COMMIT =
  process.env.KAYAN_BUILD_COMMIT ??
  (() => {
    try {
      return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: backendDir, encoding: 'utf8' }).trim();
    } catch {
      return '';
    }
  })();
process.env.KAYAN_BUILD_COMMIT = BUILD_COMMIT;
const PG_RESTORE = process.env.PG_RESTORE ?? 'pg_restore';

/// A sibling database on the same server: the suffix goes on the database name
/// itself, never on the end of the URL string. Appending to the string lands
/// after the `schema` parameter Prisma carries, so two names that were meant to
/// be different collapse into one database. That is how the empty-company
/// restore once ran against the database the rehearsal was already using.
function siblingDatabaseUrl(url, suffix) {
  const parsed = new URL(url);
  parsed.pathname = `${parsed.pathname.replace(/\/+$/, '')}${suffix}`;
  return parsed.toString();
}

const DEMO_URL =
  process.env.DATABASE_URL ??
  'postgresql://kayan:kayan@127.0.0.1:5432/erp_kayan_demo';
const RESTORE_URL = process.env.KAYAN_RESTORE_URL ?? siblingDatabaseUrl(DEMO_URL, '_restore');
const BARE_URL = process.env.KAYAN_BARE_URL ?? siblingDatabaseUrl(DEMO_URL, '_bare');
const OUT_DIR = process.env.OUT_DIR ?? join(backendDir, 'dist-demo');

const results = [];

function check(name, ok, detail) {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  return ok;
}

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      ...options,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0
        ? resolve({ stdout, stderr })
        : reject(
            new Error(
              `${command} ${args.join(' ')} exited ${code}\n${stderr || stdout}`,
            ),
          ),
    );
  });
}

/**
 * The URL as Prisma wants it. `psql` will not accept the `schema` parameter
 * Prisma adds, and it is a client-side hint anyway, so it is dropped before a
 * URL is handed to a command-line tool.
 */
const psqlUrl = (url) => url.replace(/([?&])schema=[^&]*/, '$1').replace(/[?&]$/, '');

const databaseName = (url) =>
  new URL(url).pathname.replace(/^\//, '').split('?')[0];
const serverOf = (url) => url.slice(0, url.indexOf(new URL(url).pathname));



async function recreateDatabase(url) {
  const name = databaseName(url);
  const maintenance =
    process.env.ADMIN_DATABASE_URL ?? `${serverOf(url)}/postgres`;
  // A database that still has a connection open cannot be dropped, and the
  // CREATE then fails with "already exists" - an error that names the wrong
  // cause. Close the connections first, then drop, then create.
  await run(
    PSQL,
    [
      psqlUrl(maintenance),
      '-c',
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${name}' AND pid <> pg_backend_pid()`,
    ],
    { env: process.env },
  ).catch(() => {
    /* no permission to look: the DROP below reports what actually failed */
  });
  await run(PSQL, [psqlUrl(maintenance), '-c', `DROP DATABASE IF EXISTS "${name}"`], {
    env: process.env,
  });
  await run(PSQL, [psqlUrl(maintenance), '-c', `CREATE DATABASE "${name}"`], {
    env: process.env,
  });
}

/// One row, from a query that is expected to return exactly one.
async function sql(url, query) {
  const { stdout } = await run(
    PSQL,
    [psqlUrl(url), '-At', '-F', '|', '-c', query],
    { env: process.env },
  );
  return stdout
    .trim()
    .split('|')
    .reduce((row, value, index) => {
      row[['tables', 'entries', 'accounts'][index]] = value;
      return row;
    }, {});
}

async function migrate(url) {
  const migrationsDir = join(backendDir, 'prisma', 'migrations');
  const folders = readdirSync(migrationsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((folder) => {
      try {
        statSync(join(migrationsDir, folder, 'migration.sql'));
        return true;
      } catch {
        return false;
      }
    })
    .sort();
  for (const folder of folders) {
    await run(
      PSQL,
      [
        psqlUrl(url),
        '-v',
        'ON_ERROR_STOP=1',
        '-q',
        '-f',
        join(migrationsDir, folder, 'migration.sql'),
      ],
      { env: process.env },
    );
  }
  return folders.length;
}

async function nodeScript(script, env) {
  const { stdout } = await run(
    process.execPath,
    [
      join(backendDir, 'node_modules', 'ts-node', 'dist', 'bin.js'),
      '--transpile-only',
      script,
    ],
    { env: { ...process.env, ...env }, cwd: backendDir },
  );
  return stdout;
}

/// Waits for the API to answer, so the next step is not racing the boot.
async function waitForApi(base, attempts = 90) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await fetch(`${base}/health`);
      if (response.ok) return true;
    } catch {
      /* not up yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return false;
}

/// The last few lines a server wrote, for a failure message that explains
/// itself. Errors travel in the log long before anybody reads a stack trace.
function serverLogTail(log, lines = 12) {
  const text = String(log ?? '').trim();
  if (!text) return '(the server wrote nothing)';
  const clean = text
    .split('\n')
    .map((line) => line.replace(/\u001b\[[0-9;]*m/g, '').trimEnd())
    .filter((line) => line.trim().length > 0);
  // The sentence that says what went wrong, then the last few lines for
  // context: a stack trace without its first line explains nothing.
  const headlines = clean
    .filter((line) =>
      /(Error|Exception|refus|append-only|denied|could not|violates)/i.test(line),
    )
    .slice(0, 4);
  const kept = clean.slice(-lines);
  const parts = [...headlines, ...kept.filter((line) => !headlines.includes(line))];
  return '\n    ' + parts.join('\n    ');
}

function startApi(port, databaseUrl, backupDir) {
  const child = spawn(
    process.execPath,
    [join(backendDir, 'dist', 'src', 'main.js')],
    {
      env: {
        ...process.env,
        DATABASE_URL: databaseUrl,
        KAYAN_BACKUP_DIR: backupDir,
        PORT: String(port),
        HOST: '127.0.0.1',
        NODE_ENV: 'development',
        JWT_ACCESS_SECRET: process.env.JWT_ACCESS_SECRET ?? 'demo-build-secret',
        JWT_REFRESH_SECRET:
          process.env.JWT_REFRESH_SECRET ?? 'demo-build-refresh-secret',
        JWT_ACCESS_TTL: '900',
        JWT_REFRESH_TTL: '604800',
      },
      cwd: backendDir,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let log = '';
  child.stdout.on('data', (chunk) => (log += chunk));
  child.stderr.on('data', (chunk) => (log += chunk));
  return { child, log: () => log };
}

async function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  const backupDir = join(OUT_DIR, 'backups');
  rmSync(backupDir, { recursive: true, force: true });
  mkdirSync(backupDir, { recursive: true });

  console.log(`Building the demo backup in "${databaseName(DEMO_URL)}"…`);

  // ── 1. a clean database, with the real migrations ──────────────────────
  await recreateDatabase(DEMO_URL);
  const applied = await migrate(DEMO_URL);
  check(
    'a clean database is created and every migration is applied',
    applied > 0,
    `${applied} migrations`,
  );

  // ── 2. the permission catalogue, then the fictional company ────────────
  await nodeScript('prisma/seed-permissions.ts', { DATABASE_URL: DEMO_URL });
  const seeded = await nodeScript('prisma/seed-demo.ts', {
    DATABASE_URL: DEMO_URL,
  });
  process.stdout.write(seeded);
  check(
    'the fictional demo company is built with balanced books',
    seeded.includes('The demo books balance'),
  );

  // ── 2b. the add-ons the demo company runs ──────────────────────────────
  // An add-on keeps its rows in its own schema. A file built without them
  // restores into a company whose add-on screens are empty, and nobody can tell
  // a working add-on restore from a broken one. Asked for by name, so an
  // ordinary build stays what it was.
  const demoAddons = (process.env.KAYAN_DEMO_ADDONS ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
  if (demoAddons.length) {
    const seededAddons = await run(
      process.execPath,
      [join(backendDir, 'scripts', 'seed-demo-addons.mjs')],
      {
        env: {
          ...process.env,
          DATABASE_URL: DEMO_URL,
          PSQL,
          ADDONS: demoAddons.join(','),
        },
        cwd: backendDir,
      },
    ).then((result) => result.stdout);
    process.stdout.write(seededAddons);
    check(
      'the add-ons the demo company runs are installed and carry their own data',
      seededAddons.includes('DEMO-ADDONS'),
      demoAddons.join(', '),
    );
  }

  // ── 3. the program takes the backup, over HTTP ─────────────────────────
  const demoPort = 3999;
  const demoBase = `http://127.0.0.1:${demoPort}/api/v1`;
  const demo = startApi(demoPort, DEMO_URL, backupDir);
  let bytes = null;
  let jsonBytes = null;
  let name = '';
  let before = null;
  let foreignFixtureBytes = null;
  let token = '';

  try {
    if (!(await waitForApi(demoBase))) {
      throw new Error(`the demo API did not start:\n${demo.log()}`);
    }

    const login = await fetch(`${demoBase}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'Admin@12345' }),
    });
    const session = await login.json().catch(() => ({}));
    token = session.accessToken ?? '';
    const headers = { Authorization: `Bearer ${token}` };
    check(
      'the demo company can be signed into',
      Boolean(session.accessToken),
      `login answered ${login.status}`,
    );

    const capabilities = await fetch(`${demoBase}/backup/complete/capabilities`, {
      headers,
    }).then((response) => response.json());
    check(
      'this machine has the PostgreSQL tools a backup needs',
      capabilities.available === true,
      capabilities.version ? `pg_dump ${capabilities.version}` : capabilities.reason,
    );

    const created = await fetch(`${demoBase}/backup/complete`, {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    }).then((response) => response.json());
    name = created?.file?.name ?? '';
    check(
      'the program takes the backup through its own route',
      /\.kayanbackup$/.test(name),
      `${name} (${created?.file?.sizeBytes ?? 0} bytes)`,
    );

    // ── 4. the archive is read back the way an upload is checked ─────────
    const verified = await fetch(
      `${demoBase}/backup/complete/${encodeURIComponent(name)}/verify`,
      { method: 'POST', headers },
    ).then((response) => response.json());
    const checks = verified?.checks ?? [];
    check(
      'the program verifies its own archive before it is trusted',
      verified?.ok === true && checks.some((c) => c.name === 'database-dump' && c.ok),
      checks.length
        ? `${checks.length} checks: ${checks.map((c) => c.name).join(' → ')}`
        : (verified?.failure ?? 'no verdict'),
    );

    const downloaded = await fetch(
      `${demoBase}/backup/complete/${encodeURIComponent(name)}/download`,
      { headers },
    );
    bytes = Buffer.from(await downloaded.arrayBuffer());
    check(
      'the downloaded file is a complete archive, not a bare dump',
      downloaded.status === 200 &&
        bytes.length > 0 &&
        bytes.subarray(257, 262).toString('latin1') === 'ustar' &&
        bytes.subarray(0, 5).toString('latin1') !== 'PGDMP',
      `${bytes.length} bytes, HTTP ${downloaded.status}`,
    );

    // The dump inside it is still a real PostgreSQL Custom archive: it is
    // pulled out of the tar here and handed to pg_restore, which is the check
    // the program itself performs on every upload.
    const dumpInside = extractFromArchive(bytes, 'database/database.dump');
    const dumpPath = join(backupDir, 'database.dump');
    writeFileSync(dumpPath, dumpInside);
    const listing = await run(PG_RESTORE, ['--list', dumpPath], {
      env: process.env,
    });
    const objects = (listing.stdout.match(/^\d+; /gm) ?? []).length;
    check(
      'the dump inside the archive is read back with pg_restore',
      dumpInside.subarray(0, 5).toString('latin1') === 'PGDMP' &&
        objects > 0 &&
        listing.stdout.includes('TABLE DATA'),
      `${dumpInside.length} bytes, ${objects} objects listed`,
    );

    // ── 5. the accounting totals the demo is supposed to hold ────────────
    before = await fetch(
      `${demoBase}/reports/trial-balance?from=2000-01-01&to=2099-12-31`,
      { headers },
    ).then((response) => response.json());
    check(
      'the demo books balance before they are backed up',
      Number(booksOf(before).difference) === 0 &&
        Number(booksOf(before).debit) === Number(booksOf(before).credit) &&
        (before?.rows?.length ?? 0) >= 20,
      `${before?.rows?.length ?? 0} accounts with movement, debits ${booksOf(before).debit} / credits ${booksOf(before).credit}, difference ${booksOf(before).difference}`,
    );

    // ── 5b. the company JSON backup file ─────────────────────────────────
    const jsonDownload = await fetch(`${demoBase}/backup/download`, { headers });
    jsonBytes = Buffer.from(await jsonDownload.arrayBuffer());
    check(
      'the company JSON backup is downloaded from /backup/download',
      jsonDownload.status === 200 && jsonBytes.length > 0,
      `${jsonBytes.length} bytes, HTTP ${jsonDownload.status}`,
    );

    const jsonParsed = JSON.parse(jsonBytes.toString('utf8'));
    // Turn the downloaded company backup into a portable demo fixture. The
    // restore service recognizes companyCode=DEMO and safely maps all rows
    // into the current company, even when its code/ID differs from NAKHEEL.
    // The actual company JSON export route remains unchanged.
    jsonParsed.companyCode = 'DEMO';
    jsonBytes = Buffer.from(JSON.stringify(jsonParsed, null, 2), 'utf8');
    // The same file with an id that belongs to no company here: this is what a
    // demo file looks like on somebody else's installation, and it is the shape
    // the refusal has to be proven against.
    foreignFixtureBytes = Buffer.from(
      JSON.stringify({ ...jsonParsed, companyId: '00000000-0000-4000-8000-000000000000' }, null, 2),
      'utf8',
    );
    check(
      'the company JSON backup is portable across fresh KAYAN installations',
      jsonParsed.format === 'kayan-backup' &&
        jsonParsed.version === 1 &&
        jsonParsed.companyCode === 'DEMO' &&
        !jsonBytes.subarray(0, 5).toString('latin1').startsWith('PGDMP') &&
        Object.keys(jsonParsed.tables ?? {}).length > 10,
      `format=${jsonParsed.format}, tables=${Object.keys(jsonParsed.tables ?? {}).length}, companyCode=${jsonParsed.companyCode}`,
    );
  } finally {
    demo.child.kill('SIGTERM');
  }

  // ── 6. the exact file, restored into a second clean database ───────────
  await recreateDatabase(RESTORE_URL);
  await migrate(RESTORE_URL);

  const restorePort = 3998;
  const restoreBase = `http://127.0.0.1:${restorePort}/api/v1`;
  const restore = startApi(restorePort, RESTORE_URL, backupDir);

  try {
    if (!(await waitForApi(restoreBase))) {
      throw new Error(`the restore API did not start:\n${restore.log()}`);
    }

    // A source-database JWT is not authorization on a fresh installation:
    // the destination must have its own real administrator first. Exercise
    // public first-run setup and login, exactly as the installed client does.
    const foreignToken = await fetch(`${restoreBase}/backup/complete`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    check('a token from the source database is rejected on the fresh destination', foreignToken.status === 401, `HTTP ${foreignToken.status}`);
    const setup = await fetch(`${restoreBase}/setup/initial`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        companyCode: 'RESTORE-CI', companyNameEn: 'Disposable restore target', companyNameAr: 'شركة اختبار الاسترجاع',
        facilityKind: 'HEADQUARTERS', unitCode: 'MAIN', unitNameEn: 'Head Office', unitNameAr: 'المركز الرئيسي',
        adminUsername: 'restore-ci', adminPassword: 'CI-Restore-Password-12345', seedChartOfAccounts: true,
      }),
    });
    if (!setup.ok) throw new Error(`Destination first-run setup failed: HTTP ${setup.status} ${await setup.text()}`);
    const targetToken = await loginAs(restoreBase, 'restore-ci', 'CI-Restore-Password-12345');
    if (!targetToken) throw new Error('Destination administrator could not sign in before the full restore');

    const form = new FormData();
    form.append('confirm', 'true');
    form.append('confirmPhrase', 'RESTORE');
    form.append('fileName', name || 'kayan-demo.kayanbackup');
    form.append('file', new Blob([bytes]), name || 'kayan-demo.kayanbackup');
    const response = await fetch(`${restoreBase}/backup/complete/restore`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${targetToken}` },
      body: form,
    });
    const result = await response.json().catch(() => null);
    check(
      'the exact file restores through the program’s own restore route',
      response.status === 201 && result?.restored === true,
      `HTTP ${response.status}, rehearsed on a scratch database=${result?.rehearsed === true}, safety backup ${result?.safetyBackup ?? 'none'}`,
    );

    const signedIn = await loginAs(restoreBase);
    const headers = { Authorization: `Bearer ${signedIn}` };
    check(
      'the restored company can be signed into with the demo password',
      Boolean(signedIn),
      signedIn ? '' : 'the restore did not bring the users back',
    );

    /**
     * How many rows a list holds. Pages are asked for one big page; the
     * screens that are not paged have no `pageSize` to give and refuse an
     * unknown query parameter, so that case falls back to a plain call.
     */
    const count = async (path) => {
      const separator = path.includes('?') ? '&' : '?';
      const paged = await fetch(`${restoreBase}${path}${separator}pageSize=500`, {
        headers,
      });
      const response = paged.ok
        ? paged
        : await fetch(`${restoreBase}${path}`, { headers });
      const body = await response.json().catch(() => null);
      return body?.items?.length ?? (Array.isArray(body) ? body.length : 0);
    };

    const accounts = await count('/accounting/chart-of-accounts');
    const sales = await count('/sales/invoices');
    const purchases = await count('/purchases/invoices');
    const customers = await count('/parties/customers');
    const suppliers = await count('/parties/suppliers');
    const items = await count('/inventory/items');
    const stock = await count('/inventory/stock');
    const periods = await count('/accounting/fiscal-periods');
    const journal = await count('/accounting/journal-entries');

    check(
      'the restored company holds the demo company’s books',
      accounts >= 30 && sales >= 40 && purchases >= 18 && journal >= 50,
      `${accounts} accounts, ${journal} journal entries, ${sales} sales, ${purchases} purchases`,
    );
    check(
      'the restored company holds its parties, catalogue, stock and calendar',
      customers >= 14 && suppliers >= 9 && items >= 30 && stock > 0 && periods > 0,
      `${customers} customers, ${suppliers} suppliers, ${items} items, ${stock} stock rows, ${periods} periods`,
    );

    const after = await fetch(
      `${restoreBase}/reports/trial-balance?from=2000-01-01&to=2099-12-31`,
      { headers },
    ).then((response) => response.json());
    check(
      'the restored books balance, and match what was backed up',
      Number(booksOf(after).difference) === 0 &&
        Number(booksOf(after).debit) === Number(booksOf(before).debit) &&
        after?.rows?.length === before?.rows?.length,
      `debits ${booksOf(after).debit} (backed up ${booksOf(before).debit}), difference ${booksOf(after).difference}`,
    );

    // ── 6a. the restored copy opens again ────────────────────────────────
    // A customer's program stopped opening after a restore from the first-run
    // screen: the archive put the schema back but the migration ledger came
    // back empty, so the very first migration collided with the type it
    // creates and every later open failed the same way. The preparation the
    // program runs at every open has to survive exactly that state, so the
    // ledger is emptied here on purpose and the preparation is run again.
    // The state observed on the customer's machine, reproduced exactly: the
    // restored database carries the schema and the rows but no migration
    // ledger at all.
    await run(PSQL, ['-v', 'ON_ERROR_STOP=1', '-d', psqlUrl(RESTORE_URL), '-c', 'DROP TABLE IF EXISTS "_prisma_migrations"']);
    let reopened = 0;
    let reopenedOutput = '';
    try {
      reopenedOutput = await nodeScript('scripts/apply-migrations.mjs', { DATABASE_URL: RESTORE_URL });
    } catch (error) {
      reopened = 1;
      reopenedOutput = String(error?.message ?? error);
    }
    const ledgerAfter = await run(PSQL, ['-tA', '-d', psqlUrl(RESTORE_URL), '-c', 'SELECT count(*) FROM "_prisma_migrations"']);
    check(
      'a restored copy whose migration ledger came back empty opens again',
      reopened === 0 && Number(ledgerAfter.stdout.trim()) > 0,
      `${ledgerAfter.stdout.trim()} migrations recorded, ${reopenedOutput.trim().split('\n').slice(-1)[0] ?? ''}`,
    );

    // ── 6b. the demo fixture over a company that holds books: refused ───
    // The fixture carries companyCode=DEMO, so it is not this company's own
    // backup. Restoring it over the demo books that were just put back would
    // replace them with a stranger's sample data, so the route must refuse it
    // outright and leave the company exactly as it was.
    // The file restored here is this build's own export carrying a foreign
    // company id, not the copy checked into demo-data: that one was written in
    // October and the schema has moved since, so it tests the old file rather
    // than the one this build hands out.
    const jsonToRestore = foreignFixtureBytes;
    const demoFixtureForm = () => {
      const form = new FormData();
      form.append('replace', 'true');
      form.append(
        'file',
        new Blob([jsonToRestore], { type: 'application/json' }),
        'kayan-company-backup-demo.json',
      );
      return form;
    };
    const refused = await fetch(`${restoreBase}/backup/restore?replace=true`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${signedIn}` },
      body: demoFixtureForm(),
    });
    const refusedBody = await refused.json().catch(() => null);
    check(
      'a demo file is refused over a company that already holds books, and nothing is written',
      refused.status === 400 &&
        refusedBody?.code === 'BACKUP_DEMO_OVER_REAL_DATA' &&
        refusedBody?.total == null,
      `HTTP ${refused.status}, code ${refusedBody?.code ?? 'none'}, total written=${refusedBody?.total ?? 0}`,
    );
    const untouched = await fetch(
      `${restoreBase}/reports/trial-balance?from=2000-01-01&to=2099-12-31`,
      { headers: { Authorization: `Bearer ${signedIn}` } },
    )
      .then((response) => response.json())
      .catch(() => null);
    check(
      'the refused restore left the books exactly as they were',
      Number(booksOf(untouched).debit) === Number(booksOf(before).debit) &&
        Number(booksOf(untouched).difference) === 0,
      `debits ${booksOf(untouched).debit} (before ${booksOf(before).debit}), difference ${booksOf(untouched).difference}`,
    );

    // ── 6c. the same fixture into an empty company: allowed ─────────────
    // This is the path the refusal itself points at: a company that has just
    // been set up holds its branch, roles, user and chart, and nothing else.
    // That is setup, not books, so the file may open it.
    const jsonUrl =
      process.env.KAYAN_JSON_RESTORE_URL ?? siblingDatabaseUrl(RESTORE_URL, '_json');
    await recreateDatabase(jsonUrl);
    await migrate(jsonUrl);
    const jsonPort = 3997;
    const jsonBase = `http://127.0.0.1:${jsonPort}/api/v1`;
    const jsonApi = startApi(jsonPort, jsonUrl, backupDir);
    try {
      if (!(await waitForApi(jsonBase))) {
        throw new Error(`the empty-company API did not start:\n${jsonApi.log()}`);
      }
      const jsonSetup = await fetch(`${jsonBase}/setup/initial`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyCode: 'JSON-CI',
          companyNameEn: 'Empty restore target',
          companyNameAr: 'شركة فارغة للاسترجاع',
          facilityKind: 'HEADQUARTERS',
          unitCode: 'MAIN',
          unitNameEn: 'Head Office',
          unitNameAr: 'المركز الرئيسي',
          adminUsername: 'json-ci',
          adminPassword: 'CI-Json-Password-12345',
          seedChartOfAccounts: true,
        }),
      });
      if (!jsonSetup.ok) {
        throw new Error(
          `Empty-company first-run setup failed: HTTP ${jsonSetup.status} ${await jsonSetup.text()}`,
        );
      }
      const jsonToken = await loginAs(jsonBase, 'json-ci', 'CI-Json-Password-12345');
      if (!jsonToken) throw new Error('The empty company administrator could not sign in');
      const jsonRestoreRes = await fetch(`${jsonBase}/backup/restore?replace=true`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${jsonToken}` },
        body: demoFixtureForm(),
      });
      const jsonRestoreBody = await jsonRestoreRes.json().catch(() => null);
      check(
        'the company JSON backup restores cleanly into an empty company',
        (jsonRestoreRes.status === 200 || jsonRestoreRes.status === 201) &&
          jsonRestoreBody?.companyId != null,
        `HTTP ${jsonRestoreRes.status}, total written=${jsonRestoreBody?.total ?? 0}` +
          // The refusal itself, not only the server's log lines: a red run has
          // to say which rule stopped it and what the server told the screen.
          (jsonRestoreRes.status >= 400
            ? `\n  refused with: ${JSON.stringify(jsonRestoreBody)?.slice(0, 600)}` +
              `\n  server said: ${serverLogTail(jsonApi.log())}`
            : ''),
      );

      const demoLoginAfterJson = await loginAs(jsonBase);
      check(
        'demo login succeeds after importing demo-data/kayan-company-backup-demo.json',
        Boolean(demoLoginAfterJson),
      );

      const afterJson = await fetch(
        `${jsonBase}/reports/trial-balance?from=2000-01-01&to=2099-12-31`,
        { headers: { Authorization: `Bearer ${demoLoginAfterJson || jsonToken}` } },
      ).then((response) => response.json());
      check(
        'the books balance after restoring from company JSON backup',
        Number(booksOf(afterJson).difference) === 0 &&
          Number(booksOf(afterJson).debit) > 0,
        `debits ${booksOf(afterJson).debit}, difference ${booksOf(afterJson).difference}`,
      );
    } finally {
      jsonApi.child.kill('SIGTERM');
    }
  } finally {
    restore.child.kill('SIGTERM');
  }

  // ── 7. the file is self-contained: it carries its own structure ────────
  // A database with nothing in it at all — not one migration — is created and
  // the file is put straight into it. If the archive were only rows, this is
  // where it would fall over.
  await recreateDatabase(BARE_URL);
  await run(
    PG_RESTORE,
    ['--no-owner', '--no-privileges', '-d', psqlUrl(BARE_URL), join(backupDir, 'database.dump')],
    { env: process.env },
  );
  const bare = await sql(
    BARE_URL,
    "SELECT (SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public') AS tables, " +
      '(SELECT count(*) FROM journal_entries) AS entries, ' +
      '(SELECT count(*) FROM accounts) AS accounts',
  );
  check(
    'the file carries its own structure: a bare database comes up complete',
    Number(bare.tables) >= 20 &&
      Number(bare.entries) > 0 &&
      Number(bare.accounts) >= 30,
    `${bare.tables} tables, ${bare.entries} entries, ${bare.accounts} accounts in a database that was empty`,
  );

  // ── 8. the file is named and left where it can be collected ────────────
  const stamp = new Date().toISOString().slice(0, 10);
  const finalName = `kayan-demo-backup-${stamp}.kayanbackup`;
  const finalPath = join(OUT_DIR, finalName);
  renameSync(join(backupDir, name), finalPath);
  const size = statSync(finalPath).size;
  check('the demo backup file is written out', size > 0, `${finalName}, ${size} bytes`);
  console.log(`\nDemo backup file: ${finalPath}`);

  // Write out the company JSON backup file
  const jsonFinalName = `kayan-company-backup-${stamp}.json`;
  const jsonFinalPath = join(OUT_DIR, jsonFinalName);
  writeFileSync(jsonFinalPath, jsonBytes);
  const jsonSize = statSync(jsonFinalPath).size;
  check(
    'the company JSON backup file is written out and verified',
    jsonSize > 0 && !jsonBytes.subarray(0, 5).toString('latin1').startsWith('PGDMP'),
    `${jsonFinalName}, ${jsonSize} bytes (strictly JSON)`,
  );
  console.log(`\nDemo company JSON backup file: ${jsonFinalPath}`);

  const failed = results.filter((result) => !result.ok);
  console.log(
    `\n${results.length - failed.length}/${results.length} checks passed` +
      (failed.length
        ? `\nFAILED: ${failed.map((entry) => entry.name).join('\n       ')}`
        : ''),
  );
  return failed.length === 0;
}

/**
 * One named file out of a ustar archive, read the way the program itself reads
 * one: a 512-byte header, a size, then that many bytes, rounded up to the next
 * 512-byte block. Only what this script needs -- no extraction to disk, no
 * dependency, and it refuses an archive whose headers do not add up.
 */
function extractFromArchive(archive, wanted) {
  let position = 0;
  while (position + 512 <= archive.length) {
    const header = archive.subarray(position, position + 512);
    if (header.every((byte) => byte === 0)) break;
    const readText = (start, length) => {
      const slice = header.subarray(start, start + length);
      const end = slice.indexOf(0);
      return slice.subarray(0, end === -1 ? slice.length : end).toString('utf8');
    };
    const name = readText(0, 100);
    const prefix = readText(345, 155);
    const fullName = prefix ? `${prefix}/${name}` : name;
    const sizeText = readText(124, 12).trim();
    if (!/^[0-7]+$/.test(sizeText)) {
      throw new Error(`the archive holds a bad size for "${fullName}"`);
    }
    const size = parseInt(sizeText, 8);
    const start = position + 512;
    if (fullName === wanted) {
      if (start + size > archive.length) {
        throw new Error(`the archive ends inside "${wanted}"`);
      }
      return archive.subarray(start, start + size);
    }
    position = start + Math.ceil(size / 512) * 512;
  }
  throw new Error(`the archive does not contain "${wanted}"`);
}

/// Signs in as the demo company's administrator.
async function loginAs(base, username = 'admin', password = 'Admin@12345') {
  const response = await fetch(`${base}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const body = await response.json().catch(() => ({}));
  return body?.accessToken ?? '';
}

main()
  .then((ok) => process.exit(ok ? 0 : 1))
  .catch((error) => {
    console.error('The demo backup could not be built:', error);
    process.exit(2);
  });
