#!/usr/bin/env node
/**
 * The longest idempotency key each add-on can build.
 *
 *   node scripts/addon-idempotency-keys.mjs
 *
 * The program refuses a stock document whose idempotency key is not 16-128 safe
 * characters (`^[a-zA-Z0-9._:-]{16,128}$`). A key is built from ids, dates and
 * quantities, so its length depends on the data: the agriculture add-on spelled out
 * a company id, a cycle id, an item id, a quantity and a date and came to 141
 * characters on an ordinary issue, and the whole movement was refused. The
 * maintenance add-on spelled out every part of the order and crossed 128 as soon as
 * an order carried two parts.
 *
 * So this reads every `idempotencyKey:` the add-ons actually build - not a copy of
 * them - and replaces each value with the widest thing it can hold. A key that
 * cannot fit is printed as TOO LONG and the command exits non-zero, so a new key is
 * measured the day it is written instead of on a customer's shelf.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const addonsDir = join(here, '..', 'addons');

/** How many parts a batch can carry, when a key spells every part out. */
const PARTS_IN_A_BATCH = 10;

/** How wide a value can be in a key, by what the expression names. */
const WIDTHS = [
  // A list built with `.map(...).join(...)` spells out every part of the batch, so it
  // grows with the order: each part is an id, a colon and a quantity, plus a separator.
  [/\.map\s*\(|\.join\s*\(/, PARTS_IN_A_BATCH * (36 + 1 + 12) + (PARTS_IN_A_BATCH - 1)],
  // A digest of a batch: the add-ons keep it to 40 hex characters.
  [/batchKey\s*\(/, 40],
  // Ids are uuids: 36 characters, hyphens included.
  [/\.[iI]d$|\b[iI]d$|company|runId|itemId|orderId|cycleId|userId|issueId|healthId/, 36],
  // A calendar day as the program writes it.
  [/date|Date|day|Day|on$|On$/, 10],
  // A quantity or an amount as the program writes it: 999999.9999 and wider.
  [/quantity|qty|amount|remaining|outstanding|fixed\s*\(|money\s*\(|number/, 12],
];

/** The widest a `${...}` expression can be, or null when nothing here knows it. */
function widthOf(expression) {
  const value = expression.trim();
  for (const [pattern, width] of WIDTHS) {
    if (pattern.test(value)) return width;
  }
  // A literal inside the expression is exactly as wide as itself.
  const literal = /^['"`]([^'"`]*)['"`]$/.exec(value);
  if (literal) return literal[1].length;
  return null;
}

/** The longest string a template literal can produce, or a reason it cannot be measured. */
export function longestKey(template) {
  let grows = false;
  let total = 0;
  let rest = template;
  const unknown = [];
  for (;;) {
    const open = rest.indexOf('${');
    if (open < 0) break;
    total += open;
    let depth = 1;
    let index = open + 2;
    while (index < rest.length && depth > 0) {
      if (rest[index] === '{') depth += 1;
      else if (rest[index] === '}') depth -= 1;
      index += 1;
    }
    const expression = rest.slice(open + 2, index - 1);
    if (/\.map\s*\(|\.join\s*\(/.test(expression)) grows = true;
    const width = widthOf(expression);
    if (width === null) unknown.push(expression);
    total += width ?? 0;
    rest = rest.slice(index);
  }
  total += rest.length;
  return { length: total, unknown, grows };
}

/** Every `idempotencyKey:` template an add-on builds, with the line it is on. */
export function keysOf(source) {
  const found = [];
  const lines = source.split('\n');
  for (const [index, line] of lines.entries()) {
    const at = line.indexOf('idempotencyKey:');
    if (at < 0) continue;
    // The template may run past this line: take from the backtick to its closing one.
    let text = line.slice(at + 'idempotencyKey:'.length);
    let rest = text;
    while (!closesTemplate(rest) && index + 1 < lines.length) {
      rest = `${rest}\n${lines[index + 1]}`;
      break;
    }
    const start = rest.indexOf('`');
    if (start < 0) continue;
    const end = closingTick(rest, start + 1);
    text = rest.slice(start + 1, end < 0 ? undefined : end);
    found.push({ line: index + 1, template: text });
  }
  return found;
}

function closingTick(text, from) {
  for (let index = from; index < text.length; index += 1) {
    if (text[index] === '`') return index;
  }
  return -1;
}

function closesTemplate(text) {
  const start = text.indexOf('`');
  return start >= 0 && closingTick(text, start + 1) >= 0;
}

const MIN = 16;
const MAX = 128;

/** Every add-on's keys, measured. */
export function measure(addonsDirectory = addonsDir) {
  const rows = [];
  for (const name of readdirSync(addonsDirectory, { withFileTypes: true })) {
    if (!name.isDirectory()) continue;
    let source;
    try {
      source = readFileSync(join(addonsDirectory, name.name, 'plugin.js'), 'utf8');
    } catch {
      continue;
    }
    for (const key of keysOf(source)) {
      const { length, unknown, grows } = longestKey(key.template);
      rows.push({
        addon: name.name,
        line: key.line,
        template: key.template,
        longest: length,
        unknown,
        grows,
        ok: unknown.length === 0 && !grows && length >= MIN && length <= MAX,
      });
    }
  }
  return rows;
}

function main() {
  const rows = measure();
  if (rows.length === 0) {
    console.log('no add-on builds an idempotency key');
    return 0;
  }
  let bad = 0;
  const width = Math.max(...rows.map((row) => row.addon.length));
  for (const row of rows) {
    const verdict = row.unknown.length > 0
      ? `UNMEASURED (${row.unknown.join(', ')})`
      : row.grows
        ? 'GROWS WITH THE ORDER'
        : row.ok
          ? 'ok'
          : 'TOO LONG';
    if (verdict !== 'ok') bad += 1;
    const measured = row.grows ? `at least ${row.longest}` : `${row.longest}`;
    console.log(
      `${row.addon.padEnd(width)}  line ${String(row.line).padStart(4)}  longest ${measured.padStart(11)}  ${verdict}`,
    );
    if (verdict !== 'ok') console.log(`    ${row.template}`);
  }
  console.log(`\nthe program accepts ${MIN}-${MAX} safe characters; ${rows.length} key(s) measured, ${bad} to fix`);
  return bad === 0 ? 0 : 1;
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  process.exitCode = main();
}
