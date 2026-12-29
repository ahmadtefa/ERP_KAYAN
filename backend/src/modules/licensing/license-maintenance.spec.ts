import { generateKeyPairSync, sign } from 'node:crypto';

import {
  MaintenanceKeyError,
  MAINTENANCE_KEY_PREFIX,
  authorises,
  readMaintenancePayload,
  splitMaintenanceKey,
  verifyMaintenanceKey,
} from './license-maintenance';
import { LICENSE_KEY_PREFIX } from './license-key';

const pair = generateKeyPairSync('ed25519');
const other = generateKeyPairSync('ed25519');

const MACHINE = 'KM-AAAA-BBBB-CCCC';
const payload = {
  v: 1,
  kind: 'MAINTENANCE',
  keyId: 'mnt_synthetic-1',
  machineId: MACHINE,
  issuedAt: '2026-12-01T00:00:00.000Z',
  expiresAt: '2026-12-08T00:00:00.000Z',
  actions: ['REPROVE'],
  note: 'legacy row',
};

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

function makeKey(body: unknown, privateKey = pair.privateKey): string {
  const signedText = `${MAINTENANCE_KEY_PREFIX}.${encode(body)}`;
  const signature = sign(null, Buffer.from(signedText, 'utf8'), privateKey).toString('base64url');
  return `${signedText}.${signature}`;
}

const now = new Date('2026-12-03T00:00:00.000Z');

describe('a maintenance key authorises a repair and nothing else', () => {
  it('verifies a key the issuer signed for this machine inside its window', () => {
    const verified = verifyMaintenanceKey(makeKey(payload), pair.publicKey, {
      machineId: MACHINE,
      now,
    });
    expect(verified.actions).toEqual(['REPROVE']);
    expect(authorises(verified, 'REPROVE')).toBe(true);
    // A key that lists one repair does not authorise another.
    expect(authorises(verified, 'REBIND_MACHINE')).toBe(false);
  });

  it('refuses a key signed by anyone else', () => {
    expect(() =>
      verifyMaintenanceKey(makeKey(payload, other.privateKey), pair.publicKey, {
        machineId: MACHINE,
        now,
      }),
    ).toThrow(expect.objectContaining({ code: 'BAD_SIGNATURE' }));
  });

  it('refuses a key whose payload was altered after signing', () => {
    const key = makeKey(payload);
    const [prefix, , signature] = key.split('.');
    const widened = { ...payload, actions: ['REPROVE', 'REBIND_MACHINE'] };
    const forged = `${prefix}.${encode(widened)}.${signature}`;
    expect(() =>
      verifyMaintenanceKey(forged, pair.publicKey, { machineId: MACHINE, now }),
    ).toThrow(expect.objectContaining({ code: 'BAD_SIGNATURE' }));
  });

  it('refuses a key issued for another machine', () => {
    expect(() =>
      verifyMaintenanceKey(makeKey(payload), pair.publicKey, {
        machineId: 'KM-ZZZZ-YYYY-XXXX',
        now,
      }),
    ).toThrow(expect.objectContaining({ code: 'WRONG_MACHINE' }));
  });

  it('refuses a key before and after its window', () => {
    expect(() =>
      verifyMaintenanceKey(makeKey(payload), pair.publicKey, {
        machineId: MACHINE,
        now: new Date('2026-11-30T00:00:00.000Z'),
      }),
    ).toThrow(expect.objectContaining({ code: 'NOT_YET_VALID' }));
    expect(() =>
      verifyMaintenanceKey(makeKey(payload), pair.publicKey, {
        machineId: MACHINE,
        now: new Date('2026-12-09T00:00:00.000Z'),
      }),
    ).toThrow(expect.objectContaining({ code: 'EXPIRED' }));
  });

  it('refuses a key that authorises nothing, and one that names an unknown repair', () => {
    expect(() => readMaintenancePayload({ ...payload, actions: [] })).toThrow(
      expect.objectContaining({ code: 'NO_ACTIONS' }),
    );
    expect(() =>
      readMaintenancePayload({ ...payload, actions: ['DELETE_EVERYTHING'] }),
    ).toThrow(expect.objectContaining({ code: 'BAD_FIELD' }));
  });

  it('cannot be confused with an activation key in either direction', () => {
    const activation = `${LICENSE_KEY_PREFIX}.${encode(payload)}.AAAA`;
    expect(() => splitMaintenanceKey(activation)).toThrow(
      expect.objectContaining({ code: 'MALFORMED' }),
    );
    // And the maintenance body is refused by the maintenance parser when it is
    // not a maintenance document at all.
    expect(() => readMaintenancePayload({ v: 1, type: 'ACTIVATION' })).toThrow(
      MaintenanceKeyError,
    );
  });

  it('carries the licence facts only when it authorises the in-place upgrade', () => {
    const attestation = {
      licenseId: 'lic_synthetic-1',
      machineId: MACHINE,
      expiresAt: '2027-12-01T00:00:00.000Z',
      perpetual: false,
      seatLimit: 5,
    };
    const upgrade = { ...payload, actions: ['UPGRADE_LEGACY_ROW'], licence: attestation };
    const verified = verifyMaintenanceKey(makeKey(upgrade), pair.publicKey, {
      machineId: MACHINE,
      now,
    });
    expect(verified.licence).toEqual(attestation);

    // A repair that is not the upgrade may not carry licence facts.
    expect(() => readMaintenancePayload({ ...payload, licence: attestation })).toThrow(
      expect.objectContaining({ code: 'BAD_FIELD' }),
    );
    // And the upgrade may not be authorised without them.
    expect(() =>
      readMaintenancePayload({ ...payload, actions: ['UPGRADE_LEGACY_ROW'] }),
    ).toThrow(expect.objectContaining({ code: 'BAD_FIELD' }));
    // The attested licence must belong to the machine the key names.
    expect(() =>
      readMaintenancePayload({
        ...payload,
        actions: ['UPGRADE_LEGACY_ROW'],
        licence: { ...attestation, machineId: 'KM-ZZZZ-YYYY-XXXX' },
      }),
    ).toThrow(expect.objectContaining({ code: 'BAD_FIELD' }));
  });

  it('names what is wrong rather than saying the key did not work', () => {
    try {
      verifyMaintenanceKey(makeKey(payload), pair.publicKey, {
        machineId: 'KM-ZZZZ-YYYY-XXXX',
        now,
      });
      throw new Error('expected a refusal');
    } catch (error) {
      expect(error).toBeInstanceOf(MaintenanceKeyError);
      expect((error as MaintenanceKeyError).code).toBe('WRONG_MACHINE');
      expect((error as MaintenanceKeyError).message).toContain('another machine');
    }
  });
});
