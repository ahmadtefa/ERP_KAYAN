import { generateKeyPairSync, type KeyObject } from 'node:crypto';

import { parseManifest, PluginManifest } from './plugin-manifest';
import {
  canonicalPackageText,
  PluginSignatureError,
  signPluginPackage,
  verifyPluginSignature,
} from './plugin-signature';

/**
 * Signing policy only. Keys are generated in memory and thrown away; no real
 * package, licence or vendor key is involved.
 */
function pair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return { publicKey: publicKey as KeyObject, privateKey: privateKey as KeyObject };
}

// Parsed exactly as the reader will hand it back: a signature over a different
// shape would never verify.
const manifest = parseManifest({
  id: 'manufacturing',
  nameAr: 'التصنيع',
  nameEn: 'Manufacturing',
  version: '1.2.0',
  pluginApi: 1,
  coreMin: '0.1.0',
  permissions: [],
  requires: [],
  migrations: ['0001_init.sql'],
  screens: [],
}) as PluginManifest;

const files = {
  'plugin.js': 'module.exports = {};',
  'migrations/0001_init.sql': 'create table if not exists demo(id int);',
};

describe('add-on package signatures', () => {
  it('accepts a package signed by the vendor key', () => {
    const { publicKey, privateKey } = pair();
    const signature = signPluginPackage(manifest, files, privateKey, 'pkg_0001');
    expect(() => verifyPluginSignature(manifest, files, signature, publicKey)).not.toThrow();
  });

  it('refuses a package with no signature', () => {
    const { publicKey } = pair();
    expect(() => verifyPluginSignature(manifest, files, null, publicKey))
      .toThrow(expect.objectContaining({ code: 'PLUGIN_SIGNATURE_MISSING' }));
  });

  it('refuses a package with one byte changed', () => {
    const { publicKey, privateKey } = pair();
    const signature = signPluginPackage(manifest, files, privateKey, 'pkg_0001');
    const tampered = { ...files, 'plugin.js': 'module.exports = { evil: true };' };
    expect(() => verifyPluginSignature(manifest, tampered, signature, publicKey))
      .toThrow(expect.objectContaining({ code: 'PLUGIN_SIGNATURE_INVALID' }));
  });

  it('refuses a package signed by another key', () => {
    const vendor = pair();
    const stranger = pair();
    const signature = signPluginPackage(manifest, files, stranger.privateKey, 'pkg_0001');
    expect(() => verifyPluginSignature(manifest, files, signature, vendor.publicKey))
      .toThrow(expect.objectContaining({ code: 'PLUGIN_SIGNATURE_INVALID' }));
  });

  it('refuses a licence signature presented as a package signature', () => {
    const { publicKey, privateKey } = pair();
    const signature = signPluginPackage(manifest, files, privateKey, 'pkg_0001');
    expect(() => verifyPluginSignature(manifest, files, { ...signature, usage: 'licence' }, publicKey))
      .toThrow(expect.objectContaining({ code: 'PLUGIN_SIGNATURE_WRONG_USAGE' }));
  });

  it('covers the manifest too, not only the files', () => {
    const { publicKey, privateKey } = pair();
    const signature = signPluginPackage(manifest, files, privateKey, 'pkg_0001');
    const changed = { ...manifest, version: '9.9.9' } as PluginManifest;
    expect(() => verifyPluginSignature(changed, files, signature, publicKey))
      .toThrow(PluginSignatureError);
  });

  it('signs the same content to the same text whatever the file order', () => {
    expect(canonicalPackageText(manifest, files))
      .toBe(canonicalPackageText(manifest, { 'migrations/0001_init.sql': files['migrations/0001_init.sql'], 'plugin.js': files['plugin.js'] }));
  });
});
