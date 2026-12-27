#!/usr/bin/env node
// A green test run is not evidence that a suite ran.
//
// Jest prints PASS for a suite whose tests are all inside describe.skip, and
// exits 0. The real-PostgreSQL suites and the six Flutter-over-HTTP tests are
// gated on environment variables, so without this check they could skip for
// years while every run reported green. This reads the per-batch JSON reports
// written by run-tests-batched.mjs and fails when a suite that must run did
// not, naming it.
//
// The allow-list is deliberate and small: every entry names a suite that
// cannot run in this job and why. Adding an entry is a decision, not a
// convenience - the point of the list is that a skip has to be explained.
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const dir = resolve(process.env.KAYAN_JEST_JSON_DIR ?? '/tmp/kayan-jest-json');

/// Real-PostgreSQL suites that cannot run in this job, each with its reason.
/// The job sets every KAYAN_*_PG gate, and since every real-database suite now
/// runs alone on a freshly migrated database, no suite needs an exemption:
/// approvals.postgres.spec.ts used to be listed here because it borrowed the
/// installation's live seeded company, and it now creates its own company when
/// the database is empty. A new entry is still a decision that has to be
/// explained, never a convenience.
const POSTGRES_ALLOWED = new Map([
  [
    'farm-file.postgres.spec.ts',
    'KAYAN_FARM_FILE_PG: restores a customer\'s own 18 MB company file, which is not in the repository; it runs where that file was put',
  ],
]);

/// Tests that drive a real Flutter app over HTTP (KAYAN_*_UI). They need a
/// device, a built app and a live API in one process, which this job does not
/// provide; they run in the dedicated acceptance job instead. Listed here so
/// their skip is stated out loud and a new one cannot appear unnoticed.
const UI_GATED = new Map([
  ['stock-documents.locations.integration.spec.ts', 'KAYAN_STOCKDOC_LOCATION_UI: needs a real Flutter app driving the API over HTTP'],
  ['stock-takes.locations.integration.spec.ts', 'KAYAN_COUNT_LOCATION_UI: needs a real Flutter app driving the API over HTTP'],
  ['batches.operations.integration.spec.ts', 'KAYAN_LOCATION_UI: needs a real Flutter app driving the API over HTTP'],
  ['storage-locations.lifecycle.integration.spec.ts', 'KAYAN_TRANSFER_LOCATION_UI: needs a real Flutter app driving the API over HTTP'],
  ['sales-locations.integration.spec.ts', 'KAYAN_SALES_LOCATION_UI: needs a real Flutter app driving the API over HTTP'],
  ['purchase-location-ui.integration.spec.ts', 'KAYAN_PURCHASE_LOCATION_UI: needs a real Flutter app driving the API over HTTP'],
]);

function fail(title, lines) {
  for (const line of lines) console.log(`::error title=${title}::${line}`);
  process.exitCode = 1;
}

let files = [];
try {
  files = readdirSync(dir).filter((name) => name.endsWith('.json')).sort();
} catch {
  fail('Silent-skip check', [`no Jest JSON reports under ${dir}, so nothing can be proven`]);
  process.exit(1);
}
if (files.length === 0) {
  fail('Silent-skip check', [`no Jest JSON reports under ${dir}, so nothing can be proven`]);
  process.exit(1);
}

/// name (basename) -> { passed, pending, failed, file }
const suites = new Map();
for (const name of files) {
  const report = JSON.parse(readFileSync(resolve(dir, name), 'utf8'));
  for (const suite of report.testResults ?? []) {
    const base = String(suite.name).split('/').pop();
    const counts = { passed: 0, pending: 0, failed: 0, file: String(suite.name) };
    for (const test of suite.assertionResults ?? []) {
      if (test.status === 'passed') counts.passed += 1;
      else if (test.status === 'pending' || test.status === 'skipped' || test.status === 'todo') counts.pending += 1;
      else counts.failed += 1;
    }
    const previous = suites.get(base);
    suites.set(base, previous ? {
      passed: previous.passed + counts.passed,
      pending: previous.pending + counts.pending,
      failed: previous.failed + counts.failed,
      file: counts.file,
    } : counts);
  }
}

const problems = [];
const notices = [];
for (const [base, counts] of [...suites.entries()].sort()) {
  const isPostgres = base.endsWith('.postgres.spec.ts');
  if (isPostgres) {
    if (POSTGRES_ALLOWED.has(base)) {
      notices.push(`${base}: skipped by the allow-list (${POSTGRES_ALLOWED.get(base)})`);
      continue;
    }
    if (counts.pending > 0) problems.push(`${base}: ${counts.pending} test(s) skipped although its KAYAN_*_PG gate is set`);
    else if (counts.passed === 0 && counts.failed === 0) problems.push(`${base}: no test executed at all`);
    else notices.push(`${base}: ${counts.passed} test(s) ran on PostgreSQL`);
  }
  if (UI_GATED.has(base)) {
    if (counts.pending === 0) notices.push(`${base}: its Flutter-over-HTTP test(s) ran`);
    else notices.push(`${base}: ${counts.pending} Flutter-over-HTTP test(s) skipped (${UI_GATED.get(base)})`);
  }
}
/// The batch runner writes what it planned and which batches failed. Without
/// that, a missing report cannot be told apart from a file that was never
/// collected, and the message sends the reader hunting for a rename that never
/// happened instead of at the batch that failed.
let runSummary = null;
try {
  runSummary = JSON.parse(readFileSync(resolve(dir, 'run-summary.json'), 'utf8'));
} catch {
  runSummary = null;
}
const batchOfFile = new Map();
const failedBatches = new Map();
if (runSummary) {
  for (const entry of runSummary.plan ?? []) {
    for (const file of entry.files ?? []) batchOfFile.set(String(file).split('/').pop(), entry.batch);
  }
  for (const entry of runSummary.failed ?? []) failedBatches.set(entry.batch, entry.files ?? []);
}
function missingReason(base) {
  const batch = batchOfFile.get(base);
  if (batch === undefined) return 'not in any report, and it was not in any batch - the file is not being collected';
  if (failedBatches.has(batch)) return `not in any report because batch ${batch} failed before its suites reported (the batch that failed is the cause, not a rename)`;
  return `not in any report although batch ${batch} ran - the file stopped being collected`;
}

for (const base of UI_GATED.keys()) {
  if (!suites.has(base)) problems.push(`${base}: ${missingReason(base)}`);
}

const postgresSuites = [...suites.keys()].filter((name) => name.endsWith('.postgres.spec.ts')).length;
console.log(`::notice title=Silent-skip check::${suites.size} suites reported, ${postgresSuites} of them real-PostgreSQL suites`);
for (const line of notices.slice(0, 60)) console.log(`  ${line}`);
if (problems.length > 0) fail('Suites did not run', problems);
else console.log('Every real-PostgreSQL suite executed and no UI-gated test skipped without being named.');
