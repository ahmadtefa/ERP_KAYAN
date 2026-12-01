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

/// A group of real-database suites refuses any database whose name is not
/// erp_kayan_acceptance, so that a mistake can never point them at a real
/// installation. They run one file per batch against that database; everything
/// else runs against the job's own scratch database.
const needsAcceptanceDb = (file) => readFileSync(file, 'utf8').includes('erp_kayan_acceptance');
const guarded = files.filter(needsAcceptanceDb);
const rest = files.filter((file) => !needsAcceptanceDb(file));
const plan = [];
for (let index = 0; index < rest.length; index += batchSize) plan.push({ files: rest.slice(index, index + batchSize), acceptance: false });
for (const file of guarded) plan.push({ files: [file], acceptance: true });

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
console.log(`Running all ${files.length} Jest spec files in ${batches} sequential batches (${guarded.length} of them against erp_kayan_acceptance, one file each).`);

/// Every batch runs even when one fails: a run that stops at the first red
/// batch hides every suite after it, and a suite that never ran is worse than a
/// failing one because the silence looks green.
const failed = [];
for (let index = 0; index < batches; index += 1) {
  const batch = plan[index].files;
  console.log(`\n=== Jest batch ${index + 1}/${batches}: ${batch.length} spec files ===`);
  for (const file of batch) console.log(`  ${relative(process.cwd(), file).split(sep).join('/')}`);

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
