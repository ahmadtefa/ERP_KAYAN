import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { shiftDay } from './lib/scenario-day.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const backendScripts = join(here, '..', 'backend', 'scripts');

/// The backend scenarios run inside the process, so there is no program to ask
/// for its day: theirs is the run's day. What went wrong before is that each one
/// took that day from its own clock and derived its window bounds separately, so
/// the documents a scenario wrote and the bounds it read could land on different
/// sides of midnight. They now all take it from one place. This pins that: a new
/// scenario that goes back to its own clock fails here instead of failing a
/// night's proof.
const SCENARIOS = [
  'scenario-accounting.mjs',
  'load-check.mjs',
  'scenario-budgets.mjs',
  'scenario-concurrent-vouchers.mjs',
  'scenario-acceptance-cycle.mjs',
  'scenario-warehouse-cycle.mjs',
  'scenario-statement-export.mjs',
  'scenario-collections-payments.mjs',
  'scenario-expected-numbers.mjs',
  'scenario-returns.mjs',
  'scenario-discounts-quotations.mjs',
  'scenario-accounting-reconciliation.mjs',
  'scenario-first-30-minutes.mjs',
  'scenario-tenant-isolation.mjs',
  'scenario-eight-digit-chart.mjs',
  'scenario-warehouses-orders.mjs',
  'scenario-cost-centers.mjs',
];

test('every backend scenario takes its day from the one resolver', () => {
  for (const name of SCENARIOS) {
    const source = readFileSync(join(backendScripts, name), 'utf8');
    assert.match(
      source,
      /import \{[^}]*runDay[^}]*\} from '\.\.\/\.\.\/scripts\/lib\/scenario-day\.mjs';/,
      `${name} must import the scenario day from scripts/lib/scenario-day.mjs`,
    );
    assert.match(source, /(?:const|let) today = runDay\(\);/, `${name} must set its day with runDay()`);
    assert.doesNotMatch(
      source,
      /const today = new Date\(\)\.toISOString\(\)/,
      `${name} still takes its day from its own clock`,
    );
    assert.doesNotMatch(
      source,
      /const yesterday = new Date\(Date\.now\(\)/,
      `${name} still derives yesterday from the clock instead of from its day`,
    );
  }
});

/// A scenario that talks to a running program can ask it for the day it keeps, and it
/// must: the program dates a posting by the company's own calendar, so a scenario that
/// bounds its reports with the runner's day reads the posting without its document
/// between 22:00 and 24:00 UTC.
const ASKS_THE_PROGRAM = [
  'scenario-accounting-reconciliation.mjs',
  'scenario-collections-payments.mjs',
  'scenario-accounting.mjs',
  'scenario-returns.mjs',
  'scenario-warehouses-orders.mjs',
  'scenario-statement-export.mjs',
];

test('a scenario that runs against a running program takes the company day from it', () => {
  for (const name of ASKS_THE_PROGRAM) {
    const source = readFileSync(join(backendScripts, name), 'utf8');
    assert.match(
      source,
      /const scenario = await resolveScenarioDay\(/,
      `${name} must ask the program for its day`,
    );
    assert.match(source, /today = scenario\.day;/, `${name} must write with the day it was given`);
  }
});

test('a day derived from another stays on the calendar', () => {
  assert.equal(shiftDay('2026-12-20', -1), '2026-12-19');
  assert.equal(shiftDay('2027-01-01', -1), '2026-12-31');
  assert.equal(shiftDay('2026-02-28', 1), '2026-03-01');
  assert.equal(shiftDay('2028-02-28', 1), '2028-02-29');
  assert.equal(shiftDay('2026-12-20', 14), '2027-01-03');
  assert.equal(shiftDay('2026-12-20', 0), '2026-12-20');
});
