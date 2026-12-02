import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { generateKeyPairSync, verify } from 'node:crypto';

// Source-only test. The virtual home is backed exclusively by a Map; no
// private key is written to disk, logged, used for production, or packaged.
// This does not establish that the Windows generator executable works.
const home = path.resolve('kayan-virtual-test-home-do-not-create');
const oldHome = process.env.KAYAN_LICENSE_HOME;
const names = ['existsSync', 'readFileSync', 'writeFileSync', 'appendFileSync', 'mkdirSync', 'chmodSync'];
const original = Object.fromEntries(names.map(name => [name, fs[name]]));
if (original.existsSync(home)) throw new Error('Virtual test home must not exist');
const files = new Map();
const isVirtual = p => typeof p === 'string' && (p === home || p.startsWith(home + path.sep));
const pair = generateKeyPairSync('ed25519');
files.set(path.join(home, 'private-key.pem'), pair.privateKey.export({ type: 'pkcs8', format: 'pem' }));
files.set(path.join(home, 'public-key.pem'), pair.publicKey.export({ type: 'spki', format: 'pem' }));
fs.existsSync = p => isVirtual(p) ? p === home || files.has(p) : original.existsSync(p);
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
fs.mkdirSync = (p, options) => isVirtual(p) ? undefined : original.mkdirSync(p, options);
fs.chmodSync = (p, mode) => isVirtual(p) ? undefined : original.chmodSync(p, mode);
process.env.KAYAN_LICENSE_HOME = home;
syncBuiltinESMExports();
const generator = await import('./kayan-license.mjs');
after(() => {
  files.clear();
  Object.assign(fs, original);
  if (oldHome === undefined) delete process.env.KAYAN_LICENSE_HOME;
  else process.env.KAYAN_LICENSE_HOME = oldHome;
  syncBuiltinESMExports();
});

test('editing an existing licence changes seats, term and label, and later keys use them', () => {
  const api = generator.guiApi();
  const { licence } = api.createLicence({ ref: 'synthetic edit', seats: 5, term: '1y', company: true, label: 'Old' });
  const id = licence.licenseId;
  const first = api.issueKey({ type: 'activation', licenceId: id, machineId: 'KM-SYNTHETIC-EDIT' });
  assert.equal(api.verifyKey(first.key).payload.seats.value, 5);
  const edited = api.updateLicence({ licenceId: id, seats: 25, term: '24m', label: 'KIS synthetic', ref: 'note 2' });
  assert.equal(edited.licence.seats, 25);
  assert.equal(edited.licence.term, 24);
  assert.equal(edited.licence.companyLabel, 'KIS synthetic');
  assert.equal(edited.licence.ref, 'note 2');
  const seatsKey = api.issueKey({ type: 'seats', licenceId: id, cap: 25 });
  const seatsPayload = api.verifyKey(seatsKey.key);
  assert.equal(seatsPayload.valid, true);
  assert.deepEqual(seatsPayload.payload.seats, { mode: 'CAP', value: 25 });
  assert.equal(api.state().licences.find(l => l.licenseId === id).seats, 25);
  const renewal = api.issueKey({ type: 'renewal', licenceId: id, term: '24m' });
  assert.equal(api.verifyKey(renewal.key).valid, true);
});

test('editing refuses a seat limit below the used accounts, a bad term and an unknown licence', () => {
  const api = generator.guiApi();
  const { licence } = api.createLicence({ ref: 'synthetic guard', seats: 5, term: '1y' });
  const id = licence.licenseId;
  generator.updateLicence({ licenceId: id, seats: 5, used: 4 });
  assert.throws(() => api.updateLicence({ licenceId: id, seats: 3 }), /below the 4/);
  assert.throws(() => api.updateLicence({ licenceId: id, seats: 0 }), /seat/i);
  assert.throws(() => api.updateLicence({ licenceId: id, seats: 6, term: 'zz' }), /term/i);
  assert.throws(() => api.updateLicence({ licenceId: id, label: 'x' }), /company/i);
  assert.throws(() => api.updateLicence({ licenceId: 'lic_0000000000000000', seats: 9 }), /no licence/i);
  assert.equal(api.state().licences.find(l => l.licenseId === id).seats, 5);
});
