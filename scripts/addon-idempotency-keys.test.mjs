import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { keysOf, longestKey, measure } from './addon-idempotency-keys.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const addonsDir = join(here, '..', 'addons');

// The program refuses a stock document whose key is outside 16-128 safe characters.
// Two add-ons were refused on a real issue: agriculture spelled out a company, a cycle,
// an item, a quantity and a date (141 characters), and maintenance spelled out every
// part of the order (132 with two parts). Both were ordinary work, not edge cases.

test('every key an add-on builds today fits the program\'s 16-128', () => {
  const rows = measure();
  assert.ok(rows.length >= 9, `expected every add-on's keys to be measured, got ${rows.length}`);
  for (const row of rows) {
    assert.deepEqual(row.unknown, [], `${row.addon} line ${row.line}: nothing here can size ${row.unknown.join(', ')}`);
    assert.equal(row.grows, false, `${row.addon} line ${row.line}: a key that spells out every part grows with the order`);
    assert.ok(row.longest >= 16 && row.longest <= 128, `${row.addon} line ${row.line}: ${row.longest} characters`);
  }
});

test('a key that spells every part out is caught, not measured as one part', () => {
  // The shape the maintenance add-on had: one entry per part, so it grows with the order.
  const old = longestKey('maintenance-issue-${order.id}-${parts.map((part) => `${part.itemId}:${part.remaining}`).join(\'|\')}');
  assert.equal(old.grows, true);
  assert.ok(old.length > 128, `the old shape must be refused, measured ${old.length}`);
});

test('the shapes the add-ons use are sized from what they name', () => {
  // A uuid is 36, a day is 10, a quantity is as wide as the program writes it.
  assert.equal(longestKey('mfg:${company}:${runId}:issue').length, 4 + 36 + 1 + 36 + 1 + 5);
  assert.equal(longestKey('agri:${company}:${cycle.id}:${harvestDate}:${fixed(quantity, 4)}').grows, false);
  // A digest is the add-ons' answer: 40 hex characters whatever the batch holds.
  assert.equal(longestKey('maintenance-issue-${order.id}-${batchKey(parts)}').length, 18 + 36 + 1 + 40);
});

test('the scanner reads the key as it is written, not as it is imagined', () => {
  const source = readFileSync(join(addonsDir, 'maintenance', 'plugin.js'), 'utf8');
  const keys = keysOf(source).map((key) => key.template);
  assert.ok(keys.some((key) => key.startsWith('maintenance-issue-')), 'the issue key was not found');
  assert.ok(keys.some((key) => key.startsWith('maintenance-return-')), 'the return key was not found');
  // Every key the scanner returns is one the file really builds.
  for (const key of keys) assert.ok(source.includes(key), `scanner invented a key: ${key}`);
});
