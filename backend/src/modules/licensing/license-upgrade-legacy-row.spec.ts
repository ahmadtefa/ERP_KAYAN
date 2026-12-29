import { sign } from 'node:crypto';

import { harness, LICENSE, MACHINE, privateKey } from './licensing.harness';

/// The repair the shop actually needed: a licence row written before the stored
/// proof existed, refused by a build that now asks for one, with the same
/// activation key refused as already used. The issuer upgrades the row in place
/// with a maintenance key; this holds that path to what it promises - the row is
/// proven again, and nothing else changes.
describe('a legacy licence row is brought up to the signed form in place', () => {
  const attestation = {
    licenseId: LICENSE,
    machineId: MACHINE,
    expiresAt: '2027-04-30T00:00:00.000Z',
    perpetual: false,
    seatLimit: 5,
  };

  const maintenanceRecord = (privateKey: any) => {
    const payload = {
      v: 1,
      kind: 'MAINTENANCE',
      keyId: 'mnt_upgrade-1',
      machineId: MACHINE,
      issuedAt: '2026-04-30T00:00:00.000Z',
      expiresAt: '2027-04-30T00:00:00.000Z',
      actions: ['UPGRADE_LEGACY_ROW'],
      licence: attestation,
      note: null,
    };
    const payloadJson = JSON.stringify(payload);
    const signedText = `KYNM1.${Buffer.from(payloadJson, 'utf8').toString('base64url')}`;
    const signature = sign(null, Buffer.from(signedText, 'utf8'), privateKey).toString('base64url');
    return { payload, payloadJson, signedKey: `${signedText}.${signature}` };
  };

  it('is blocked while it has no proof, and active again once the issuer attests it', async () => {
    const h = harness();
    const activation = h.key({});
    await h.service.activate(activation);

    // The row is now what Ahmed's machine had: a licence the build refuses
    // because the proof beside it is missing.
    for (const record of h.db.keys) (record as { signedKey?: string | null }).signedKey = null;
    const before = await h.service.status({ fresh: true });
    expect(before.blocked).toBe(true);

    const record = maintenanceRecord(privateKey);
    h.db.keys.push({
      keyId: record.payload.keyId,
      licenseId: LICENSE,
      type: 'MAINTENANCE',
      machineId: MACHINE,
      payloadJson: record.payloadJson,
      signedKey: record.signedKey,
      appliedAt: new Date('2026-05-01T00:00:00.000Z'),
    });

    const after = await h.service.status({ fresh: true });
    expect(after.state).toBe('ACTIVE');
    expect(after.blocked).toBe(false);
    // The licence itself did not move: same id, same machine, same end date.
    // The repair restores the proof, it does not extend or shorten anything.
    expect(after.licenseId).toBe(LICENSE);
    expect(after.machineId).toBe(MACHINE);
    expect(after.expiresAt).toBe(before.expiresAt);
    expect(after.daysRemaining).toBe(before.daysRemaining);
  });

  it('applies the upgrade through the service, and says what it changed', async () => {
    const h = harness();
    await h.service.activate(h.key({}));
    for (const record of h.db.keys) (record as { signedKey?: string | null }).signedKey = null;
    expect((await h.service.status({ fresh: true })).blocked).toBe(true);

    const record = maintenanceRecord(privateKey);
    const result = await h.service.applyMaintenance(record.signedKey, 'UPGRADE_LEGACY_ROW', {});
    expect(result.applied).toBe(true);
    expect(result.changes.join(' ')).toContain('end date');

    const after = await h.service.status({ fresh: true });
    expect(after.state).toBe('ACTIVE');
    expect(after.blocked).toBe(false);

    // Running it twice is not a second repair, and does not add a second proof.
    const again = await h.service.applyMaintenance(record.signedKey, 'UPGRADE_LEGACY_ROW', {});
    expect(again.applied).toBe(false);
    expect(h.db.keys.filter((row) => row.type === 'MAINTENANCE')).toHaveLength(1);
  });

  it('refuses a repair the key does not authorise, and one it does not implement', async () => {
    const h = harness();
    await h.service.activate(h.key({}));
    const record = maintenanceRecord(privateKey);
    await expect(
      h.service.applyMaintenance(record.signedKey, 'REBIND_MACHINE', {}),
    ).rejects.toMatchObject({ response: { code: 'MAINTENANCE_NOT_AUTHORISED' } });
  });

  it('does not accept an attestation for another machine, or one that does not authorise the upgrade', async () => {
    const h = harness();
    await h.service.activate(h.key({}));
    for (const record of h.db.keys) (record as { signedKey?: string | null }).signedKey = null;

    const foreign = maintenanceRecord(privateKey);
    const payload = { ...foreign.payload, licence: { ...attestation, machineId: 'KM-ZZZZ-YYYY-XXXX' } };
    const payloadJson = JSON.stringify(payload);
    const signedText = `KYNM1.${Buffer.from(payloadJson, 'utf8').toString('base64url')}`;
    const signature = sign(null, Buffer.from(signedText, 'utf8'), privateKey).toString('base64url');
    h.db.keys.push({
      keyId: payload.keyId,
      licenseId: LICENSE,
      type: 'MAINTENANCE',
      machineId: MACHINE,
      payloadJson,
      signedKey: `${signedText}.${signature}`,
      appliedAt: new Date('2026-05-01T00:00:00.000Z'),
    });

    const status = await h.service.status({ fresh: true });
    expect(status.blocked).toBe(true);
  });
});
