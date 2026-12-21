import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';

import { dayBounds, resolveScenarioDay, runDay } from './lib/scenario-day.mjs';

// The failure this guards: the program's day is the shop's, the runner's is its
// own, and between local midnight and 02:00 on a machine east of Greenwich the
// two are different days. A scenario that dates its documents with one and
// reads its windows with the other puts its own documents outside the window.

test('the run day is the machine calendar day, not the UTC day', () => {
  // 23:30 UTC on the 19th is already 01:30 on the 20th in Cairo (UTC+2).
  const instant = new Date('2026-12-19T23:30:00Z');
  const cairo = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instant);
  // en-CA formats as yyyy-mm-dd.
  assert.equal(cairo, '2026-12-20');
  // The UTC day at that same instant is still the 19th, which is what a
  // `toISOString()` scenario would have written.
  assert.equal(instant.toISOString().slice(0, 10), '2026-12-19');
});

test('the program day wins over the run day, and every bound comes from it', async () => {
  const scenario = await resolveScenarioDay(async () => '2026-12-20', {
    now: new Date('2026-12-19T23:30:00Z'),
  });
  assert.equal(scenario.source, 'program');
  assert.equal(scenario.day, '2026-12-20');
  assert.equal(scenario.yearStart, '2026-01-01');
  assert.equal(scenario.from, '2026-01-01');
  assert.equal(scenario.to, '2026-12-20');
  assert.equal(scenario.asOf, '2026-12-20');
});

test('a timestamp answer is read as the program day it names', async () => {
  const scenario = await resolveScenarioDay(async () => '2026-12-20T00:00:00.000Z');
  assert.equal(scenario.day, '2026-12-20');
  assert.equal(scenario.source, 'program');
});

test('no answer falls back to the run day instead of failing the scenario', async () => {
  for (const ask of [undefined, async () => null, async () => '', async () => 'not-a-day', async () => {
    throw new Error('the program did not answer');
  }]) {
    const scenario = await resolveScenarioDay(ask, { now: new Date('2026-12-20T09:00:00Z') });
    assert.equal(scenario.source, 'run');
    assert.match(scenario.day, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(scenario.to, scenario.day);
    assert.equal(scenario.asOf, scenario.day);
    assert.equal(scenario.yearStart, `${scenario.day.slice(0, 4)}-01-01`);
  }
});

test('a malformed day is refused rather than written into a document', () => {
  assert.throws(() => dayBounds('20-12-2026'), /yyyy-mm-dd/);
  assert.throws(() => dayBounds(''), /yyyy-mm-dd/);
});

test('runDay reads the zone the machine is set to, not UTC', () => {
  // A CI runner is on UTC and a shop east of Greenwich is not, so the answer
  // has to be asked of the machine's own zone rather than assumed: the same
  // instant is two different days either side of that line.
  const instant = '2025-12-31T23:30:00Z';
  const ask = (zone) =>
    execFileSync(
      process.execPath,
      ['--input-type=module', '-e',
        `import { runDay } from './lib/scenario-day.mjs'; process.stdout.write(runDay(new Date('${instant}')));`],
      { cwd: new URL('.', import.meta.url).pathname, env: { ...process.env, TZ: zone } },
    ).toString();

  // 23:30 UTC is already 01:30 the next day in Cairo.
  assert.equal(ask('Africa/Cairo'), '2026-01-01');
  // The same instant is still yesterday for a machine on UTC.
  assert.equal(ask('UTC'), '2025-12-31');
});

test('a scenario that talks to a program and never asks it is told so, loudly', async () => {
  const { unaskedDayMessage } = await import('./lib/scenario-day.mjs');
  const line = unaskedDayMessage('2026-12-21', 'scenario-x.mjs');
  // who, which day, why it matters, and what to do about it
  assert.match(line, /scenario-x\.mjs/);
  assert.match(line, /2026-12-21/);
  assert.match(line, /COMPANY's/);
  assert.match(line, /calendar day/);
  assert.match(line, /resolveScenarioDay/);
});
