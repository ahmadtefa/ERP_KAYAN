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

test('register, select ID, issue and verify using an in-memory synthetic Ed25519 key', () => {
  const api = generator.guiApi();
  assert.throws(() => api.issueKey({ type: 'activation', licenceId: '', machineId: 'KM-SYNTHETIC-DEVICE' }), /no licence/i);
  const { licence } = api.createLicence({ ref: 'synthetic', seats: 3, term: '1y' });
  assert.match(licence.licenseId, /^lic_[0-9a-f]{16}$/);
  assert.equal(api.state().licences.some(entry => entry.licenseId === licence.licenseId), true);
  const result = api.issueKey({ type: 'activation', licenceId: licence.licenseId, machineId: 'KM-SYNTHETIC-DEVICE' });
  const checked = api.verifyKey(result.key);
  assert.equal(checked.valid, true);
  assert.equal(checked.payload.licenseId, licence.licenseId);
  assert.equal(checked.payload.machineId, 'KM-SYNTHETIC-DEVICE');
  assert.equal(checked.payload.seats.value, 3);
  const [prefix, encoded, signature] = result.key.split('.');
  assert.equal(verify(null, Buffer.from(`${prefix}.${encoded}`), pair.publicKey, Buffer.from(signature, 'base64url')), true);
  const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
  payload.machineId = 'KM-OTHER-SYNTHETIC';
  const changed = `${prefix}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.${signature}`;
  assert.equal(api.verifyKey(changed).valid, false);
});

test('a 15-day term and a free month count issue keys with the matching term', () => {
  const api = generator.guiApi();
  const { licence } = api.createLicence({ ref: 'short', seats: 2, term: '15d' });
  const result = api.issueKey({ type: 'activation', licenceId: licence.licenseId, machineId: 'KM-SYNTHETIC-DAYS' });
  const checked = api.verifyKey(result.key);
  assert.equal(checked.valid, true);
  assert.deepEqual(checked.payload.term, { kind: 'DAYS', days: 15 });
  const stored = api.state().licences.find(entry => entry.licenseId === licence.licenseId);
  assert.equal(stored.termDays, 15);
  const days = (new Date(stored.expiresAt) - new Date(stored.startsAt)) / 86400000;
  assert.ok(days > 14.99 && days < 15.01);
  const seven = api.createLicence({ ref: 'seven', seats: 2, term: '7m' }).licence;
  const k = api.issueKey({ type: 'activation', licenceId: seven.licenseId, machineId: 'KM-SYNTHETIC-SEVEN' });
  assert.deepEqual(api.verifyKey(k.key).payload.term, { kind: 'MONTHS', months: 7 });
  assert.throws(() => api.createLicence({ ref: 'bad', seats: 2, term: '400d' }), /day term/i);
});

test('company licence issues format 2 keys bound to its companyRef; other licences stay format 1', () => {
  const api = generator.guiApi();
  const legacy = api.createLicence({ ref: 'synthetic-legacy', seats: 2, term: '1y' }).licence;
  const company = api.createLicence({ ref: 'synthetic-company', seats: 4, term: '1y', company: true, label: 'Synthetic Co' }).licence;
  assert.equal(legacy.companyRef, undefined);
  assert.match(company.companyRef, /^cmp-[A-Za-z0-9_-]{16}$/);
  const old = api.issueKey({ type: 'activation', licenceId: legacy.licenseId, machineId: 'KM-SYNTHETIC-DEVICE' });
  assert.ok(old.key.startsWith('KYN1.'));
  assert.equal(api.verifyKey(old.key).payload.companyRef, undefined);
  const act = api.issueKey({ type: 'activation', licenceId: company.licenseId, machineId: 'KM-SYNTHETIC-DEVICE' });
  assert.ok(act.key.startsWith('KYN2.'));
  const checked = api.verifyKey(act.key);
  assert.equal(checked.valid, true);
  assert.equal(checked.payload.type, 'COMPANY_ACTIVATION');
  assert.equal(checked.payload.companyRef, company.companyRef);
  assert.equal(checked.payload.displayLabel, 'Synthetic Co');
  const renewal = api.issueKey({ type: 'renewal', licenceId: company.licenseId, term: '6m' });
  assert.ok(renewal.key.startsWith('KYN2.'));
  assert.equal(api.verifyKey(renewal.key).payload.companyRef, company.companyRef);
});

test('register: a newer activation supersedes the older unused one only for the same licence and type', () => {
  const api = generator.guiApi();
  const a = api.createLicence({ ref: 'sup-a', seats: 2, term: '1y' }).licence;
  const b = api.createLicence({ ref: 'sup-b', seats: 2, term: '1y' }).licence;
  const first = api.issueKey({ type: 'activation', licenceId: a.licenseId, machineId: 'KM-SYNTHETIC-DEVICE' });
  const otherLicence = api.issueKey({ type: 'activation', licenceId: b.licenseId, machineId: 'KM-SYNTHETIC-DEVICE' });
  const renewal = api.issueKey({ type: 'renewal', licenceId: a.licenseId, term: '6m' });
  const idOf = (key) => api.verifyKey(key).payload.keyId;
  const status = (id) => api.state().keys.find((k) => k.keyId === id).status;
  assert.equal(status(idOf(first.key)), 'issued');
  const second = api.issueKey({ type: 'activation', licenceId: a.licenseId, machineId: 'KM-SYNTHETIC-DEVICE' });
  assert.equal(status(idOf(first.key)), 'superseded');
  assert.equal(status(idOf(second.key)), 'issued');
  assert.equal(status(idOf(otherLicence.key)), 'issued');   // other licence untouched
  assert.equal(status(idOf(renewal.key)), 'issued');        // other type untouched
  // a key the customer already applied is never rewritten to superseded
  api.markUsed(idOf(second.key));
  api.issueKey({ type: 'activation', licenceId: a.licenseId, machineId: 'KM-SYNTHETIC-DEVICE' });
  assert.equal(status(idOf(second.key)), 'used');
});

test('a company key is single use, signed for the machine that holds the licence, and counts one more company', () => {
  const api = generator.guiApi();
  const licence = api.createLicence({ ref: 'synthetic-multi', seats: 3, term: '1y' }).licence;
  api.issueKey({ type: 'activation', licenceId: licence.licenseId, machineId: 'KM-SYNTHETIC-DEVICE' });
  const one = api.issueKey({ type: 'company', licenceId: licence.licenseId, machineId: 'KM-SYNTHETIC-DEVICE', note: 'Synthetic Second Co' });
  const two = api.issueKey({ type: 'company', licenceId: licence.licenseId, machineId: 'KM-SYNTHETIC-DEVICE' });
  assert.ok(one.key.startsWith('KYN1.'));
  const checked = api.verifyKey(one.key);
  assert.equal(checked.valid, true);
  assert.equal(checked.payload.type, 'COMPANY');
  assert.equal(checked.payload.machineId, 'KM-SYNTHETIC-DEVICE');
  assert.equal(checked.payload.term, null);
  assert.notEqual(api.verifyKey(one.key).payload.keyId, api.verifyKey(two.key).payload.keyId);
  assert.throws(() => api.issueKey({ type: 'company', licenceId: licence.licenseId, machineId: 'KM-OTHER-SYNTHETIC' }), /different machine/i);
  assert.equal(api.state().licences.find((l) => l.licenseId === licence.licenseId).companySlots, 2);
});

test('a company key can adopt a licence id read from the customer screen, and only for COMPANY', () => {
  const api = generator.guiApi();
  const id = 'lic_0123456789abcdef';
  assert.throws(() => api.issueKey({ type: 'company', licenceId: id, machineId: 'KM-SYNTHETIC-DEVICE' }), /no licence/i);
  assert.throws(() => api.issueKey({ type: 'renewal', licenceId: id, adopt: true, term: '1y' }), /no licence/i);
  assert.throws(() => api.issueKey({ type: 'company', licenceId: 'lic_bad', adopt: true, machineId: 'KM-SYNTHETIC-DEVICE' }), /no licence/i);
  const result = api.issueKey({ type: 'company', licenceId: id, adopt: true, machineId: 'KM-SYNTHETIC-DEVICE' });
  const checked = api.verifyKey(result.key);
  assert.equal(checked.valid, true);
  assert.equal(checked.payload.licenseId, id);
  assert.equal(checked.payload.type, 'COMPANY');
});
