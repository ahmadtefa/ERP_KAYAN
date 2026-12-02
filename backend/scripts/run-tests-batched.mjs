#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, relative, sep } from 'node:path';

const root = resolve(process.cwd(), 'src');
const batchSize = Number(process.argv[2] ?? '12');
if (!Number.isInteger(batchSize) || batchSize < 1) {
  console.error('Usage: node scripts/run-tests-batched.mjs [positive batch size]');
  process.exit(2);
}

function collect(directory) {
  const result = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) result.push(...collect(path));
    else if (entry.isFile() && entry.name.endsWith('.spec.ts')) result.push(path);
  }
  return result;
}

const files = collect(root).sort();
if (files.length === 0) {
  console.error(`No Jest spec files found under ${root}`);
  process.exit(2);
}

const jest = resolve(process.cwd(), 'node_modules/jest/bin/jest.js');
const jsonDir = resolve(process.env.KAYAN_JEST_JSON_DIR ?? '/tmp/kayan-jest-json');
mkdirSync(jsonDir, { recursive: true });

/// Three kinds of suite, three kinds of isolation.
///
/// 1. Suites that never open a database: batched, twelve files at a time, on
///    the job's scratch database (which they do not use).
/// 2. Suites that open a real connection themselves (`new PrismaService()`):
///    one file per batch, each on a freshly migrated database. They create
///    their own company, and the product allows exactly one active company per
///    database (the partial unique index Company_one_active_company_idx, raised
///    by enforce_company_switch()), so a shared database makes the second such
///    suite fail on a constraint that has nothing to do with the code under
///    test. Fixed ids and fixed codes across suites fail the same way.
/// 3. Suites that refuse any database whose name is not erp_kayan_acceptance,
///    so that a mistake can never point them at a real installation: one file
///    per batch on that database, also freshly migrated for each file.
const needsAcceptanceDb = (file) => readFileSync(file, 'utf8').includes('erp_kayan_acceptance');
const opensRealDatabase = (file) => readFileSync(file, 'utf8').includes('new PrismaService(');
const guarded = files.filter(needsAcceptanceDb);
const isolated = files.filter((file) => !needsAcceptanceDb(file) && opensRealDatabase(file));
const shared = files.filter((file) => !needsAcceptanceDb(file) && !opensRealDatabase(file));
const plan = [];
for (let index = 0; index < shared.length; index += batchSize) plan.push({ files: shared.slice(index, index + batchSize), acceptance: false, reset: false });
for (const file of isolated) plan.push({ files: [file], acceptance: false, reset: true });
for (const file of guarded) plan.push({ files: [file], acceptance: true, reset: true });

const acceptanceUrl = (() => {
  const url = process.env.DATABASE_URL;
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    parsed.pathname = '/erp_kayan_acceptance';
    return parsed.toString();
  } catch {
    return undefined;
  }
})();
if (guarded.length > 0 && !acceptanceUrl) {
  console.error(`${guarded.length} suite(s) need the erp_kayan_acceptance database, but DATABASE_URL is not set, so it cannot be derived.`);
  process.exit(1);
}
const batches = plan.length;
console.log(
  `Running all ${files.length} Jest spec files in ${batches} sequential batches: ` +
    `${shared.length} database-free files in batches of ${batchSize}, ` +
    `${isolated.length} real-database suite(s) one per batch on a freshly migrated database, ` +
    `${guarded.length} acceptance-database suite(s) one per batch on a freshly migrated erp_kayan_acceptance.`,
);
const resetDatabase = (databaseUrl) => {
  const result = spawnSync(process.execPath, [resolve(process.cwd(), 'scripts', 'reset-test-database.mjs'), '--quiet'], {
    stdio: 'inherit',
    env: { ...process.env, DATABASE_URL: databaseUrl },
  });
  return result.status === 0;
};

/// Every batch runs even when one fails: a run that stops at the first red
/// batch hides every suite after it, and a suite that never ran is worse than a
/// failing one because the silence looks green.
const failed = [];
for (let index = 0; index < batches; index += 1) {
  const batch = plan[index].files;
  const target = plan[index].acceptance ? acceptanceUrl : process.env.DATABASE_URL;
  console.log(
    `\n=== Jest batch ${index + 1}/${batches}: ${batch.length} spec file${batch.length === 1 ? '' : 's'}` +
      `${plan[index].reset ? ' on a freshly migrated database' : ''} ===`,
  );
  for (const file of batch) console.log(`  ${relative(process.cwd(), file).split(sep).join('/')}`);

  if (plan[index].reset) {
    if (!target) {
      console.error(`Jest batch ${index + 1} needs a database to reset, but none is configured.`);
      failed.push(index + 1);
      continue;
    }
    if (!resetDatabase(target)) {
      console.error(`Jest batch ${index + 1}/${batches} could not start: the database reset failed.`);
      failed.push(index + 1);
      continue;
    }
  }

  const result = spawnSync(
    process.execPath,
    [
      jest,
      '--runInBand',
      '--runTestsByPath',
      // One JSON report per batch, so a later step can prove which suites
      // actually executed instead of trusting a green exit code: a suite whose
      // tests are all skipped still prints PASS.
      '--json',
      '--outputFile',
      resolve(process.env.KAYAN_JEST_JSON_DIR ?? '/tmp/kayan-jest-json', `batch-${index + 1}.json`),
      ...batch,
    ],
    {
      stdio: 'inherit',
      env: plan[index].acceptance ? { ...process.env, DATABASE_URL: acceptanceUrl } : process.env,
    },
  );
  if (result.error) {
    console.error(`Could not start Jest batch ${index + 1}: ${result.error.message}`);
    failed.push(index + 1);
    continue;
  }
  if (result.signal) {
    console.error(`Jest batch ${index + 1} terminated by ${result.signal}.`);
    failed.push(index + 1);
    continue;
  }
  if (result.status !== 0) {
    console.error(`Jest batch ${index + 1}/${batches} failed with exit code ${result.status}.`);
    failed.push(index + 1);
  }
}

/// Written even when nothing failed, so a later step can tell "this suite's
/// batch failed" from "this file was never collected" without guessing.
writeFileSync(
  resolve(jsonDir, 'run-summary.json'),
  `${JSON.stringify(
    {
      batches,
      failed: failed.map((index) => ({ batch: index, files: plan[index - 1].files.map((f) => relative(process.cwd(), f).split(sep).join('/')) })),
      plan: plan.map((entry, index) => ({
        batch: index + 1,
        acceptance: entry.acceptance,
        reset: entry.reset,
        files: entry.files.map((f) => relative(process.cwd(), f).split(sep).join('/')),
      })),
    },
    null,
    2,
  )}\n`,
);

if (failed.length > 0) {
  console.error(`\n${failed.length} of ${batches} batches failed: ${failed.join(', ')}. Every batch ran, so the skip check can see the whole picture.`);
  process.exit(1);
}
console.log(`\nAll ${files.length} Jest spec files passed across ${batches} sequential batches.`);
