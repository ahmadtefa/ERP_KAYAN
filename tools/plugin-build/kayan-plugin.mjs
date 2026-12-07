#!/usr/bin/env node
// Builds a .kplugin file from a folder.
//
// A folder that an add-on is authored in looks like this:
//
//   manufacturing/
//     manifest.json
//     plugin.js
//     migrations/0001_init.sql
//
// and this script turns it into the one file the frame installs:
//
//   manufacturing-1.0.0.kplugin   (gzip of { format, manifest, files })
//
// The same rules the frame enforces at install time are checked here first, so
// an author finds out on their own machine instead of on a customer's server.
//
// Usage:
//   node tools/plugin-build/kayan-plugin.mjs <folder> [--out <file>] [--check]
import { gzipSync } from 'node:zlib';
import { readFileSync, readdirSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

const ID = /^[a-z][a-z0-9_-]{2,31}$/;
const VERSION = /^\d+\.\d+\.\d+$/;
const MIGRATION = /^\d{4}_[a-z0-9_]+\.sql$/;
const PERMISSION = /^plugin\.[a-z][a-z0-9_-]*\.[a-z][a-z0-9_.]*$/;

function fail(message) {
  console.error(`kayan-plugin: ${message}`);
  process.exit(1);
}

const args = process.argv.slice(2);
const folder = args.find((arg) => !arg.startsWith('--'));
if (!folder) fail('usage: kayan-plugin.mjs <folder> [--out <file>] [--check]');
const checkOnly = args.includes('--check');
const outIndex = args.indexOf('--out');
const outFile = outIndex >= 0 ? args[outIndex + 1] : null;

const root = resolve(folder);
if (!existsSync(join(root, 'manifest.json'))) fail(`${root} has no manifest.json`);

let manifest;
try {
  manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
} catch (error) {
  fail(`manifest.json is not valid JSON: ${error.message}`);
}

// The same refusals the frame makes, in the same words.
if (!ID.test(String(manifest.id ?? ''))) fail(`id «${manifest.id}» is not a plain name (a-z, 0-9, - and _)`);
if (!VERSION.test(String(manifest.version ?? ''))) fail(`version «${manifest.version}» is not major.minor.patch`);
if (!String(manifest.nameAr ?? '').trim()) fail('nameAr is required');
if (!String(manifest.nameEn ?? '').trim()) fail('nameEn is required');
if (!VERSION.test(String(manifest.coreMin ?? ''))) fail(`coreMin «${manifest.coreMin}» is not major.minor.patch`);
if (!Number.isInteger(Number(manifest.pluginApi)) || Number(manifest.pluginApi) < 1) fail('pluginApi must be a whole number above zero');
for (const permission of manifest.permissions ?? []) {
  if (!PERMISSION.test(String(permission.code ?? ''))) fail(`permission «${permission.code}» must look like plugin.${manifest.id}.view`);
  if (!String(permission.code).startsWith(`plugin.${manifest.id}.`)) fail(`permission «${permission.code}» must start with plugin.${manifest.id}.`);
  if (!String(permission.nameAr ?? '').trim() || !String(permission.nameEn ?? '').trim()) fail(`permission «${permission.code}» needs nameAr and nameEn`);
}
for (const required of manifest.requires ?? []) {
  if (!ID.test(String(required))) fail(`required add-on «${required}» is not a plain name`);
  if (required === manifest.id) fail('an add-on cannot require itself');
}

const files = {};
if (!existsSync(join(root, 'plugin.js'))) fail('plugin.js is required');
files['plugin.js'] = readFileSync(join(root, 'plugin.js'), 'utf8');

const migrations = manifest.migrations ?? [];
for (const name of migrations) {
  if (!MIGRATION.test(String(name))) fail(`migration «${name}» must look like 0001_init.sql`);
  const path = join(root, 'migrations', name);
  if (!existsSync(path)) fail(`migration «${name}» is listed in the manifest and missing from the folder`);
  files[`migrations/${name}`] = readFileSync(path, 'utf8');
}
// A migration file in the folder that the manifest forgot would never run.
if (existsSync(join(root, 'migrations'))) {
  for (const name of readdirSync(join(root, 'migrations'))) {
    if (!name.endsWith('.sql')) continue;
    if (!migrations.includes(name)) fail(`migrations/${name} exists but is not listed in manifest.migrations, so it would never run`);
  }
}

const envelope = JSON.stringify({ format: 1, manifest, files });
const bytes = gzipSync(Buffer.from(envelope, 'utf8'));

if (checkOnly) {
  console.log(`kayan-plugin: ${manifest.id} ${manifest.version} is valid (${Object.keys(files).length} files)`);
  process.exit(0);
}

const target = outFile ?? join(process.cwd(), `${basename(root)}-${manifest.version}.kplugin`);
writeFileSync(target, bytes);
console.log(`kayan-plugin: wrote ${target} (${bytes.length} bytes, ${statSync(target).size} on disk)`);
