import { harness, MACHINE } from './licensing.harness';

/**
 * The licence row is a claim in the application database: anybody who can write
 * that database, or restore an edited backup, can set it to ACTIVE with any
 * expiry. These tests hold the row to the signature that produced it, and to the
 * protected watermark when the row predates the stored signature.
 *
 * Keys here are the harness's synthetic pair; nothing is issued or accepted from
 * outside.
 */
describe('the licence row is a claim, not proof', () => {
  it('accepts a row whose stored signature still matches', async () => {
    const h = harness();
    try {
      await h.service.activate(h.key({}));
      const status = await h.service.status({ fresh: true });
      expect(status.state).toBe('ACTIVE');
      expect(status.blocked).toBe(false);
    } finally {
      h.dispose();
    }
  });

  it('refuses a row whose stored signature no longer matches it', async () => {
    const h = harness();
    try {
      await h.service.activate(h.key({}));
      // An operator (or a restored dump) keeps the genuine key beside the row
      // but rewrites the row the key was recorded against.
      const record = h.db.keys[0] as { payloadJson: string };
      record.payloadJson = JSON.stringify({ tampered: true });

      const status = await h.service.status({ fresh: true });
      expect(status.state).toBe('INVALID_STATUS');
      expect(status.blocked).toBe(true);
      expect(await h.service.isBlocked()).toBe(true);
    } finally {
      h.dispose();
    }
  });

  it('refuses a row moved onto another licence id', async () => {
    const h = harness();
    try {
      await h.service.activate(h.key({}));
      h.db.installations[0].licenseId = 'lic_edited-by-hand';
      // The protected state still names the licence that was signed, so the
      // mismatch is refused before any of it can be believed.
      expect(await h.service.isBlocked()).toBe(true);
    } finally {
      h.dispose();
    }
  });

  it('refuses a legacy row that claims more than the protected watermark ever granted', async () => {
    const h = harness();
    try {
      await h.service.activate(h.key({}));
      // A row from before the signature was stored: nothing to verify, so the
      // signed state file is the only witness left.
      for (const record of h.db.keys) (record as { signedKey?: string | null }).signedKey = null;
      const row = h.db.installations[0];
      row.expiresAt = new Date('2099-01-01T00:00:00.000Z');

      const status = await h.service.status({ fresh: true });
      expect(status.state).toBe('INVALID_STATUS');
      expect(status.blocked).toBe(true);
    } finally {
      h.dispose();
    }
  });

  it('still accepts a legacy row that stays inside the watermark, and notes it once', async () => {
    const h = harness();
    try {
      await h.service.activate(h.key({}));
      for (const record of h.db.keys) (record as { signedKey?: string | null }).signedKey = null;
      const status = await h.service.status({ fresh: true });
      expect(status.state).toBe('ACTIVE');
      expect(status.blocked).toBe(false);
      // Written down once for the supplier, and never a reason to stop the shop.
      expect(h.store.current.legacyProofNoted).toBe(true);
      const notes = () => h.db.events.filter((event) => (event as { type?: string }).type === 'LEGACY_UNSIGNED');
      expect(notes().length).toBe(1);
      await h.service.status({ fresh: true });
      expect(notes().length).toBe(1);
    } finally {
      h.dispose();
    }
  });
});
