import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createPublicKey, verify } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

/**
 * `sign-package` is the way an add-on package built before signing existed gets a vendor
 * signature, so a shop installs it without confirming an unsigned file.
 *
 * The fixture `plugin-package-golden.json` is one package the backend's
 * `plugin-signature.ts` and this tool must both sign to the same bytes. Ed25519 is
 * deterministic, so "same bytes" means "same signature": this test proves the tool
 * produces the signature the fixture records, and the backend spec proves the other half.
 */
const here = resolve('tools/license-generator');
const fixture = JSON.parse(readFileSync(join(here, 'plugin-package-golden.json'), 'utf8'));

function tempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

function packageOf(manifest, files, signature) {
  return gzipSync(Buffer.from(JSON.stringify({ format: 1, manifest, files, ...(signature ? { signature } : {}) }), 'utf8'));
}

function signatureOf(file) {
  const envelope = JSON.parse(gunzipSync(readFileSync(file)).toString('utf8'));
  return envelope.signature;
}

function run(args) {
  return execFileSync(process.execPath, [join(here, 'kayan-license.mjs'), ...args], { encoding: 'utf8' });
}

test('sign-package signs the fixture package to the same signature the backend expects', () => {
  const home = tempDir('kayan-sign-home-');
  const work = tempDir('kayan-sign-pkg-');
  try {
    writeFileSync(join(home, 'private-key.pem'), fixture.privateKeyPem);
    writeFileSync(join(home, 'public-key.pem'), fixture.publicKeyPem);
    const file = join(work, 'maintenance-1.3.0.kplugin');
    writeFileSync(file, packageOf(fixture.manifest, fixture.files));

    const out = run(['sign-package', '--home', home, '--in', file]);
    assert.match(out, /signed/);

    const signature = signatureOf(file);
    assert.equal(signature.usage, 'plugin-package');
    assert.equal(signature.format, 1);
    assert.equal(signature.sig, fixture.signature, 'the tool and the backend must sign the same text');
    assert.ok(signature.keyId && typeof signature.keyId === 'string');

    // ويقبل التحقق بالمفتاح العام
    const text = JSON.stringify({
      format: 1,
      usage: 'plugin-package',
      manifest: fixture.manifest,
      files: { 'migrations/0001_init.sql': fixture.files['migrations/0001_init.sql'], 'plugin.js': fixture.files['plugin.js'] },
    });
    const ok = verify(null, Buffer.from(text, 'utf8'), createPublicKey(fixture.publicKeyPem), Buffer.from(signature.sig, 'base64url'));
    assert.equal(ok, true);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  }
});

test('one changed byte in a file no longer matches the signature', () => {
  const home = tempDir('kayan-sign-home-');
  const work = tempDir('kayan-sign-pkg-');
  try {
    writeFileSync(join(home, 'private-key.pem'), fixture.privateKeyPem);
    writeFileSync(join(home, 'public-key.pem'), fixture.publicKeyPem);
    const file = join(work, 'maintenance-1.3.0.kplugin');
    writeFileSync(file, packageOf(fixture.manifest, fixture.files));
    run(['sign-package', '--home', home, '--in', file]);
    const signature = signatureOf(file);

    const changed = { ...fixture.files, 'plugin.js': fixture.files['plugin.js'] + '\n// injected\n' };
    const text = JSON.stringify({
      format: 1,
      usage: 'plugin-package',
      manifest: fixture.manifest,
      files: { 'migrations/0001_init.sql': changed['migrations/0001_init.sql'], 'plugin.js': changed['plugin.js'] },
    });
    const ok = verify(null, Buffer.from(text, 'utf8'), createPublicKey(fixture.publicKeyPem), Buffer.from(signature.sig, 'base64url'));
    assert.equal(ok, false);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  }
});

test('a package that is already signed is left alone unless --resign is passed', () => {
  const home = tempDir('kayan-sign-home-');
  const work = tempDir('kayan-sign-pkg-');
  try {
    writeFileSync(join(home, 'private-key.pem'), fixture.privateKeyPem);
    writeFileSync(join(home, 'public-key.pem'), fixture.publicKeyPem);
    const file = join(work, 'signed.kplugin');
    writeFileSync(file, packageOf(fixture.manifest, fixture.files, { format: 1, usage: 'plugin-package', keyId: 'other', sig: 'AAAA' }));
    const before = readFileSync(file);

    let failed = false;
    try {
      run(['sign-package', '--home', home, '--in', file]);
    } catch (error) {
      failed = true;
      assert.match(String(error.stdout) + String(error.stderr), /already signed/i);
    }
    assert.equal(failed, true, 'a signed package must not be silently re-signed');
    assert.deepEqual(readFileSync(file), before);

    run(['sign-package', '--home', home, '--in', file, '--resign']);
    assert.equal(signatureOf(file).sig, fixture.signature);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  }
});

test('a file that is not a package is refused, and nothing is written', () => {
  const home = tempDir('kayan-sign-home-');
  const work = tempDir('kayan-sign-pkg-');
  try {
    writeFileSync(join(home, 'private-key.pem'), fixture.privateKeyPem);
    writeFileSync(join(home, 'public-key.pem'), fixture.publicKeyPem);
    const file = join(work, 'not-a-package.kplugin');
    writeFileSync(file, 'hello');
    let failed = false;
    try {
      run(['sign-package', '--home', home, '--in', file]);
    } catch (error) {
      failed = true;
      assert.match(String(error.stdout) + String(error.stderr), /not a \.kplugin/i);
    }
    assert.equal(failed, true);
    assert.equal(readFileSync(file, 'utf8'), 'hello');
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  }
});
