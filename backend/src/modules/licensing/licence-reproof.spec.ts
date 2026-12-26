import { expectCode, harness } from './licensing.harness';

/**
 * The recovery the licence screen and the supplier note promise to an
 * installation whose row predates the stored proof is "paste the key again,
 * which stores its proof".
 *
 * These tests hold that promise to the two refusals that used to make it
 * impossible: a second activation is refused as "this computer already holds a
 * licence", and the same key id is refused as already spent. The installation
 * was therefore left blocked with no recovery that did not need a brand-new key
 * from the supplier - which is exactly what happened on the first machine this
 * build was installed on.
 */
describe('a row from before the stored proof can be proven again', () => {
  const stripProof = (h: ReturnType<typeof harness>) => {
    for (const record of h.db.keys) {
      (record as { signedKey?: string | null }).signedKey = null;
    }
  };

  it('takes back the activation key it already recorded and turns the row ACTIVE', async () => {
    const h = harness();
    try {
      const key = h.key({});
      const first = await h.service.activate(key);
      expect(first.state).toBe('ACTIVE');

      // A row activated before the proof was stored beside it: the row exists,
      // the key id is already spent, and nothing signed can prove it.
      stripProof(h);
      const blocked = await h.service.status({ fresh: true });
      expect(blocked.state).toBe('INVALID_STATUS');
      expect(blocked.blocked).toBe(true);

      const before = structuredClone(h.db.installations);
      const after = await h.service.activate(key);

      expect(after.state).toBe('ACTIVE');
      expect(after.blocked).toBe(false);
      expect(await h.service.isBlocked()).toBe(false);
      // The proof is the only thing that changed: no second record, no new
      // term, no seat, no row rewrite.
      expect(h.db.keys.length).toBe(1);
      expect((h.db.keys[0] as { signedKey?: string | null }).signedKey).toBeTruthy();
      expect(h.db.installations.length).toBe(1);
      expect(h.db.installations[0].expiresAt).toEqual(before[0].expiresAt);
      expect(h.db.installations[0].seatLimit).toBe(before[0].seatLimit);
      expect(h.db.installations[0].status).toBe(before[0].status);
    } finally {
      h.dispose();
    }
  });

  it('binds a record that carries no machine to the machine its key names', async () => {
    const h = harness();
    try {
      const key = h.key({});
      await h.service.activate(key);
      // A record written before the machine was stored beside it: the proof
      // cannot verify against a null machine, so the recovery has to bind the
      // record to the machine the signed payload names - this one.
      stripProof(h);
      for (const record of h.db.keys) (record as { machineId?: string | null }).machineId = null;
      expect((await h.service.status({ fresh: true })).state).toBe('INVALID_STATUS');

      const after = await h.service.activate(key);
      expect(after.state).toBe('ACTIVE');
      expect(after.blocked).toBe(false);
      expect(h.db.keys.length).toBe(1);
      expect((h.db.keys[0] as { machineId?: string | null }).machineId).toBe(after.machineId);
      expect((h.db.keys[0] as { signedKey?: string | null }).signedKey).toBeTruthy();
    } finally {
      h.dispose();
    }
  });

  it('still refuses a key that was already proven, so nothing is replayed', async () => {
    const h = harness();
    try {
      const key = h.key({});
      await h.service.activate(key);
      await expectCode(h.service.activate(key), 'LICENSE_KEY_ALREADY_USED');
    } finally {
      h.dispose();
    }
  });

  it('still refuses a second, different activation on a licensed computer', async () => {
    const h = harness();
    try {
      await h.service.activate(h.key({}));
      const other = h.key({ keyId: 'key_activation-2' });
      await expectCode(h.service.activate(other), 'LICENSE_ALREADY_ACTIVE');
    } finally {
      h.dispose();
    }
  });
});
