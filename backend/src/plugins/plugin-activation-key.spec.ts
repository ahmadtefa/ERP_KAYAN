import { generateKeyPairSync } from 'node:crypto';

import { mintPluginKey, verifyPluginKey } from './plugin-activation-key';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const PUBLIC_PEM = publicKey.export({ format: 'pem', type: 'spki' }).toString();
const other = generateKeyPairSync('ed25519');
const OTHER_PEM = other.publicKey.export({ format: 'pem', type: 'spki' }).toString();

const key = mintPluginKey(
  { v: 1, kind: 'PLUGIN', plugin: 'manufacturing', company: 'company-a' },
  privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
);

const expected = { plugin: 'manufacturing', company: 'company-a' };

describe('add-on activation keys', () => {
  it('accepts a key signed for this add-on and this company', () => {
    const payload = verifyPluginKey(key, [PUBLIC_PEM], expected);
    expect(payload.plugin).toBe('manufacturing');
    expect(payload.company).toBe('company-a');
  });

  it('refuses a key signed by anyone else', () => {
    expect(() => verifyPluginKey(key, [OTHER_PEM], expected)).toThrow(/توقيع مفتاح التفعيل/);
  });

  it('refuses a key issued for another add-on', () => {
    expect(() => verifyPluginKey(key, [PUBLIC_PEM], { ...expected, plugin: 'pos' })).toThrow(/صادر لإضافة/);
  });

  it('refuses a key issued for another company', () => {
    expect(() => verifyPluginKey(key, [PUBLIC_PEM], { ...expected, company: 'company-b' })).toThrow(/صادر لشركة تانية/);
  });

  it('refuses an expired key and names the day it expired', () => {
    const expired = mintPluginKey(
      { v: 1, kind: 'PLUGIN', plugin: 'manufacturing', company: 'company-a', exp: '2026-01-31' },
      privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
    );
    expect(() => verifyPluginKey(expired, [PUBLIC_PEM], expected, new Date('2026-02-01T00:00:00Z'))).toThrow(
      /انتهت صلاحيته في 2026-01-31/,
    );
  });

  it('refuses a tampered payload even with a valid-looking shape', () => {
    const parts = key.split('.');
    const forged = `${parts[0]}.${Buffer.from(
      JSON.stringify({ v: 1, kind: 'PLUGIN', plugin: 'manufacturing', company: 'company-b' }),
    ).toString('base64url')}.${parts[2]}`;
    expect(() => verifyPluginKey(forged, [PUBLIC_PEM], { ...expected, company: 'company-b' })).toThrow(
      /توقيع مفتاح التفعيل/,
    );
  });

  it('refuses to guess when the installation has no verifier at all', () => {
    expect(() => verifyPluginKey(key, [], expected)).toThrow(/مفيش مفتاح تحقق/);
  });
});
