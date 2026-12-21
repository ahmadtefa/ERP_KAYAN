import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { generateKeyPairSync, verify } from 'node:crypto';

// Source-only test. The virtual home is backed exclusively by a Map; no private
// key is written to disk, logged, used for production, or packaged. This does
// not establish that the Windows generator executable works - the installed
// proof run does that by handing the key to a real program.
const home = path.resolve('kayan-plugin-virtual-test-home-do-not-create');
const oldHome = process.env.KAYAN_LICENSE_HOME;
const oldProduct = process.env.KAYAN_PRODUCT;
const names = ['existsSync', 'readFileSync', 'writeFileSync', 'appendFileSync', 'mkdirSync', 'chmodSync'];
const original = Object.fromEntries(names.map((name) => [name, fs[name]]));
if (original.existsSync(home)) throw new Error('Virtual test home must not exist');
const files = new Map();
const isVirtual = (p) => typeof p === 'string' && (p === home || p.startsWith(home + path.sep));
const pair = generateKeyPairSync('ed25519');
files.set(path.join(home, 'private-key.pem'), pair.privateKey.export({ type: 'pkcs8', format: 'pem' }));
files.set(path.join(home, 'public-key.pem'), pair.publicKey.export({ type: 'spki', format: 'pem' }));
fs.existsSync = (p) => (isVirtual(p) ? p === home || files.has(p) : original.existsSync(p));
fs.readFileSync = (p, options) => {
  if (!isVirtual(p)) return original.readFileSync(p, options);
  if (!files.has(p)) throw Object.assign(new Error('Virtual file not found'), { code: 'ENOENT' });
  const value = files.get(p);
  return typeof options === 'string' || options?.encoding ? String(value) : Buffer.from(value);
};
fs.writeFileSync = (p, data, options) => {
  if (!isVirtual(p)) return original.writeFileSync(p, data, options);
  files.set(p, Buffer.isBuffer(data) ? Buffer.from(data) : String(data));
};
fs.appendFileSync = (p, data, options) => {
  if (!isVirtual(p)) return original.appendFileSync(p, data, options);
  files.set(p, String(files.get(p) ?? '') + String(data));
};
fs.mkdirSync = (p) => (isVirtual(p) ? undefined : original.mkdirSync(p));
fs.chmodSync = (p, mode) => (isVirtual(p) ? undefined : original.chmodSync(p, mode));
process.env.KAYAN_LICENSE_HOME = home;
delete process.env.KAYAN_PRODUCT;
syncBuiltinESMExports();
const generator = await import('./kayan-license.mjs');

const COMPANY = '3f1c2a9e-8b4d-4c1a-9e77-2d5b6a0c1f34';
const OTHER_COMPANY = '7a2d9b10-4c3e-4f58-8a11-9c6b2e4d7f05';

function payloadOf(key) {
  return JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString('utf8'));
}

test('an add-on key is KYNP1 and carries only the add-on and the company', () => {
  const api = generator.guiApi();
  const result = api.pluginKey({ plugin: 'maintenance', company: COMPANY });

  assert.match(result.key, /^KYNP1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  const payload = payloadOf(result.key);
  // Exactly the five documented fields, and no expiry unless one was asked for.
  assert.deepEqual(payload, { v: 1, kind: 'PLUGIN', plugin: 'maintenance', company: COMPANY });
  // No machine, no licence, no seats: the key is not tied to a computer.
  for (const field of ['machineId', 'licenseId', 'seats', 'term', 'state']) {
    assert.equal(field in payload, false, `${field} must not be in an add-on key`);
  }

  // The signature covers the prefix and the payload text, as the program reads it.
  const [prefix, body, signature] = result.key.split('.');
  assert.equal(verify(null, Buffer.from(`${prefix}.${body}`), pair.publicKey, Buffer.from(signature, 'base64url')), true);
  // The same payload under the licence prefix is not this key.
  assert.equal(verify(null, Buffer.from(`KYN1.${body}`), pair.publicKey, Buffer.from(signature, 'base64url')), false);
});

test('an add-on key is bound to one company and one add-on', () => {
  const api = generator.guiApi();
  const { key } = api.pluginKey({ plugin: 'maintenance', company: COMPANY });
  const [prefix, body, signature] = key.split('.');
  const payload = payloadOf(key);

  // A program that checks for another company or another add-on must reject it:
  // changing either field changes the signed text, so the signature no longer holds.
  for (const changed of [{ ...payload, company: OTHER_COMPANY }, { ...payload, plugin: 'manufacturing' }]) {
    const tampered = `${prefix}.${Buffer.from(JSON.stringify(changed)).toString('base64url')}`;
    assert.equal(
      verify(null, Buffer.from(tampered), pair.publicKey, Buffer.from(signature, 'base64url')),
      false,
      'a key re-pointed at another company or add-on must not verify',
    );
  }
});

test('the tool issues a dairy key for the dairy add-on, and only for that add-on and company', () => {
  const api = generator.guiApi();
  const first = api.pluginKey({ plugin: 'dairy', company: COMPANY });
  const payload = payloadOf(first.key);
  assert.deepEqual(payload, { v: 1, kind: 'PLUGIN', plugin: 'dairy', company: COMPANY });
  // A key for another company is a different key that names that company: the
  // add-on id is the same, the company is not, and the program checks both.
  const second = api.pluginKey({ plugin: 'dairy', company: OTHER_COMPANY });
  assert.deepEqual(payloadOf(second.key), { v: 1, kind: 'PLUGIN', plugin: 'dairy', company: OTHER_COMPANY });
  assert.notEqual(first.key, second.key);
  // The add-on id is the one the program's own verifier reads.
  assert.equal(payloadOf(second.key).plugin, 'dairy');
});

test('an expiry is written into the key only when one is asked for', () => {
  const api = generator.guiApi();
  const { key } = api.pluginKey({ plugin: 'maintenance', company: COMPANY, exp: '2027-03-31' });
  assert.equal(payloadOf(key).exp, '2027-03-31');
  const checked = api.verifyKey(key);
  assert.equal(checked.valid, true);
  assert.equal(checked.payload.kind, 'PLUGIN');
  assert.equal(checked.payload.exp, '2027-03-31');
});

test('the register records the add-on key without its text', () => {
  const api = generator.guiApi();
  const { key } = api.pluginKey({ plugin: 'maintenance', company: COMPANY });
  const state = api.state();
  const entry = state.keys.find((row) => row.type === 'PLUGIN' && row.company === COMPANY);
  assert.ok(entry, 'the issued add-on key must be in the register');
  assert.equal(entry.plugin, 'maintenance');
  assert.equal(entry.machineId ?? null, null);
  assert.equal('key' in entry, false);
  assert.ok(JSON.stringify(state).includes(key) === false, 'the register must never hold the key text');
});

test('a bad company id, add-on id, date or licence is refused', () => {
  const api = generator.guiApi();
  assert.throws(() => api.pluginKey({ plugin: 'maintenance', company: 'المروه' }), /company id/i);
  assert.throws(() => api.pluginKey({ plugin: 'maintenance', company: '3f1c2a9e8b4d4c1a9e772d5b6a0c1f34' }), /company id/i);
  assert.throws(() => api.pluginKey({ plugin: 'Maintenance!', company: COMPANY }), /add-on id/i);
  assert.throws(() => api.pluginKey({ plugin: 'maintenance', company: COMPANY, exp: '31/03/2027' }), /--exp/);
  assert.throws(() => api.pluginKey({ plugin: 'maintenance', company: COMPANY, exp: '2027-13-45' }), /--exp/);
  assert.throws(() => api.pluginKey({ plugin: 'maintenance', company: COMPANY, licenceId: 'lic_0000000000000000' }), /no licence/i);
});

test('a preview signs nothing and still names the add-on and company', () => {
  const api = generator.guiApi();
  const before = api.state().keys.length;
  const result = api.pluginKey({ plugin: 'maintenance', company: COMPANY, dryRun: true });
  assert.equal(result.key, undefined);
  assert.deepEqual(result.preview, {
    type: 'PLUGIN',
    keyId: result.preview.keyId,
    plugin: 'maintenance',
    company: COMPANY,
    expires: 'never',
  });
  assert.equal(api.state().keys.length, before, 'a preview must not touch the register');
});

if (oldHome === undefined) delete process.env.KAYAN_LICENSE_HOME;
else process.env.KAYAN_LICENSE_HOME = oldHome;
if (oldProduct === undefined) delete process.env.KAYAN_PRODUCT;
else process.env.KAYAN_PRODUCT = oldProduct;
