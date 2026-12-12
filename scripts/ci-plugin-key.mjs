#!/usr/bin/env node
/**
 * Mints a plugin activation key for an add-on, for one company.
 *
 * Only the CI proof uses this. A real activation key is signed by the supplier's
 * private key, which never leaves the supplier's machine; the installed-setup
 * proof runs on a Setup that was deliberately built with a throwaway public key
 * and is handed that key's private half for the length of the job, so the add-on
 * routes can be reached on a freshly installed program and then the machine - and
 * the key with it - is thrown away.
 *
 *   node scripts/ci-plugin-key.mjs --home build/ci-licence-keys \
 *     --plugin maintenance --company <company uuid>
 *
 * The format is the one the program verifies: `KYNP1.<payload>.<signature>`,
 * both base64url, the signature made over the literal `KYNP1.<payload>` text
 * with the Ed25519 key the program already trusts for licences.
 */
import { createPrivateKey, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

function argument(name, fallback = '') {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? fallback : String(process.argv[index + 1] ?? '');
}

const home = argument('home');
const plugin = argument('plugin');
const company = argument('company');
const expires = argument('exp');

if (!home || !plugin || !company) {
  console.error('usage: node scripts/ci-plugin-key.mjs --home DIR --plugin ID --company UUID [--exp YYYY-MM-DD]');
  process.exit(2);
}
if (!/^[a-z][a-z0-9_-]{2,31}$/.test(plugin)) {
  console.error(`not a plugin id: ${plugin}`);
  process.exit(2);
}
if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(company)) {
  console.error(`not a company id: ${company}`);
  process.exit(2);
}

function b64url(buffer) {
  return buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const privateKey = createPrivateKey(readFileSync(join(home, 'private-key.pem')));
const payload = { v: 1, kind: 'PLUGIN', plugin, company, ...(expires ? { exp: expires } : {}) };
const message = `KYNP1.${b64url(Buffer.from(JSON.stringify(payload), 'utf8'))}`;
const signature = b64url(sign(null, Buffer.from(message, 'utf8'), privateKey));
process.stdout.write(`${message}.${signature}\n`);
