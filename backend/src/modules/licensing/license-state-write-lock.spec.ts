import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { LicenseStateError, LicenseStore } from './license-store';
import type { LicenseTrustState } from './license-store';
import { LicensingService } from './licensing.service';
import { harness, MACHINE, PUBLIC_PEM } from './licensing.harness';

// Synthetic keys and an in-memory database only. Every directory below is a
// fresh test folder, never a customer path.
const realFs = jest.requireActual<typeof import('node:fs')>('node:fs');

/** What Windows reports when another handle holds the file we rename over. */
const lockedError = () =>
  Object.assign(new Error('EPERM: operation not permitted, rename'), {
    code: 'EPERM',
  });

describe('the licence state file survives a momentary lock', () => {
  let dir: string;
  let originalRename: typeof realFs.renameSync;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'kayan-locked-'));
    originalRename = realFs.renameSync.bind(realFs);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it('retries the rename instead of reporting the write as failed', () => {
    const store = new LicenseStore(dir);
    let calls = 0;
    const spy = jest
      .spyOn(realFs, 'renameSync')
      .mockImplementation(((from: string, to: string) => {
        calls += 1;
        if (calls === 1) throw lockedError();
        return originalRename(from, to);
      }) as typeof realFs.renameSync);

    store.update((state) => {
      state.publicKeyFingerprint = 'FINGERPRINT-A';
    });

    expect(spy.mock.calls.length).toBe(2);
    const written = JSON.parse(
      readFileSync(join(dir, 'license-state.json'), 'utf8'),
    );
    expect(written.state.publicKeyFingerprint).toBe('FINGERPRINT-A');
    expect(new LicenseStore(dir).current.publicKeyFingerprint).toBe(
      'FINGERPRINT-A',
    );
  });

  it('still saves the state when the rename is refused every time', () => {
    const store = new LicenseStore(dir);
    jest
      .spyOn(realFs, 'renameSync')
      .mockImplementation((() => {
        throw lockedError();
      }) as typeof realFs.renameSync);

    expect(() =>
      store.update((state) => {
        state.publicKeyFingerprint = 'FINGERPRINT-B';
      }),
    ).not.toThrow();

    expect(new LicenseStore(dir).current.publicKeyFingerprint).toBe(
      'FINGERPRINT-B',
    );
  });

  it('keeps the installed key when only the fingerprint note cannot be saved', async () => {
    const h = harness();
    try {
      writeFileSync(join(h.dir, 'public-key.pem'), PUBLIC_PEM);
      const original = h.store.update.bind(h.store);
      let refusals = 1;
      type UpdateChange = Parameters<LicenseStore['update']>[0];
      jest.spyOn(h.store, 'update').mockImplementation(((change: UpdateChange) => {
        const probe = JSON.parse(
          JSON.stringify(h.store.current),
        ) as LicenseTrustState;
        change(probe);
        const touchesFingerprint =
          probe.publicKeyFingerprint !== h.store.current.publicKeyFingerprint;
        if (touchesFingerprint && refusals > 0) {
          refusals -= 1;
          throw new LicenseStateError(
            'The licence state could not be written to license-state.json: EPERM: operation not permitted, rename',
            'WRITE_FAILED',
          );
        }
        return original(change);
      }) as typeof h.store.update);

      const service = new LicensingService(h.db as any, {} as any, {
        installedDirectory: h.dir,
        machineId: MACHINE,
        clock: () => new Date('2026-05-01T09:00:00.000Z'),
        trustStore: h.store,
      });
      await service.onModuleInit();

      // The key file is valid and nothing contradicts it, so the installation
      // must stay usable: a refused note is not a rejected key.
      expect(service.licenseSummary().configured).toBe(true);
      const status = await service.status({ fresh: true });
      expect(status.configured).toBe(true);
    } finally {
      h.dispose();
    }
  });
});
