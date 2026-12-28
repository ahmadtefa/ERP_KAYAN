#!/usr/bin/env node
// Which specs need signing, found in the code rather than in a list.
//
// A hosted CI runner refuses key generation by policy (scripts/ci-no-signing.cjs),
// so a spec that generates a key can only fail there - it belongs on the
// approved isolated machine. Writing those names by hand went stale three times
// in one evening: every new signing spec turned a green job red and cost a
// thirty-minute run to discover. This reads the source instead.
//
// A spec is a signing spec when it generates a key itself, or imports a local
// module that does (licensing.harness.ts is the usual one).
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const args = process.argv.slice(2);
const explicit = args.find((arg) => !arg.startsWith('--'));
// Run from the repository root or from backend/: find the folder that holds src.
const candidates = explicit ? [resolve(explicit)] : [resolve('.'), resolve('..'), resolve('backend')];
const root = candidates.find((dir) => {
  try { return statSync(join(dir, 'src')).isDirectory(); } catch { return false; }
}) ?? candidates[0];
const NEEDLE = 'generateKeyPairSync';
const specFiles = [];
const walk = (dir) => {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist') continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full);
    else if (entry.endsWith('.spec.ts')) specFiles.push(full);
  }
};
walk(join(root, 'src'));

const hasNeedle = (file) => {
  try { return readFileSync(file, 'utf8').includes(NEEDLE); } catch { return false; }
};
const localImports = (file) => {
  const source = readFileSync(file, 'utf8');
  const found = [];
  for (const match of source.matchAll(/(?:from|require\()\s*['"](\.[^'"]+)['"]/g)) {
    const base = resolve(dirname(file), match[1]);
    for (const candidate of [base, `${base}.ts`, join(base, 'index.ts')]) {
      try { if (statSync(candidate).isFile()) { found.push(candidate); break; } } catch { /* not this one */ }
    }
  }
  return found;
};

const signing = specFiles
  .filter((file) => hasNeedle(file) || localImports(file).some(hasNeedle))
  .map((file) => relative(root, file).split('\\').join('/'))
  .sort();

if (args.includes('--list')) {
  for (const file of signing) console.log(file);
  console.error(`${signing.length} signing specs (key generation is refused on a hosted runner)`);
} else {
  // A jest --testPathIgnorePatterns value: one alternation over the exact paths.
  const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  console.log(`/(${signing.map(escape).join('|')})$`);
}
