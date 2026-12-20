import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  RestoreJournalStore,
  describeJournal,
  isDestructive,
  isUnfinished,
  renameWhileUnlocked,
  retryWhileLocked,
  unlinkWhileUnlocked,
  type RestoreJournal,
} from './restore-journal';

function journal(overrides: Partial<RestoreJournal> = {}): RestoreJournal {
  return {
    id: 'test',
    startedAt: '2026-11-19T10:00:00.000Z',
    updatedAt: '2026-11-19T10:00:00.000Z',
    phase: 'started',
    source: 'kayan-full-test.kayanbackup',
    sourceManifest: { createdAt: null, appVersion: null, companies: null, files: null },
    safetyBackup: null,
    previousUploads: null,
    stagingDir: null,
    detail: null,
    checks: [],
    ...overrides,
  };
}

describe('restore journal', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'kayan-journal-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('writes a journal atomically and reads it back', async () => {
    const store = new RestoreJournalStore(dir);
    await store.write(journal({ phase: 'validated' }));
    const read = await store.read();
    expect(read?.phase).toBe('validated');
    expect(read?.source).toBe('kayan-full-test.kayanbackup');
    // No half-written temporary file is left next to it.
    const entries = await import('node:fs/promises').then((fs) => fs.readdir(dir));
    expect(entries.filter((name) => name.includes('.tmp'))).toEqual([]);
  });

  it('advances the phase and keeps what came before', async () => {
    const store = new RestoreJournalStore(dir);
    let current = await store.write(journal());
    current = await store.advance(current, 'safety-taken', { safetyBackup: 'kayan-safety-1.kayanbackup' });
    await store.advance(current, 'db-replacing', {
      checks: [{ name: 'archive', ok: true, detail: 'verified' }],
    });
    const read = await store.read();
    expect(read?.phase).toBe('db-replacing');
    expect(read?.safetyBackup).toBe('kayan-safety-1.kayanbackup');
    expect(read?.checks).toHaveLength(1);
  });

  it('clears the journal when the restore is over', async () => {
    const store = new RestoreJournalStore(dir);
    await store.write(journal());
    await store.clear();
    expect(await store.read()).toBeNull();
    expect(await store.clear()).toBeUndefined();
  });

  it('reports a failure to remove the journal rather than pretending it was cleared', async () => {
    const store = new RestoreJournalStore(dir);
    const fs = await import('node:fs/promises');
    await fs.mkdir(join(dir, 'restore-journal.json'));
    await expect(store.clear()).rejects.toThrow(/could not be removed safely/i);
    expect((await fs.stat(join(dir, 'restore-journal.json'))).isDirectory()).toBe(true);
  });

  it('treats a committed restore as finished and never destructive', () => {
    expect(isUnfinished(journal({ phase: 'committed' }))).toBe(false);
    expect(isDestructive({ phase: 'committed' })).toBe(false);
  });

  it('knows which phases may have changed data', () => {
    expect(isDestructive({ phase: 'safety-taken' })).toBe(false);
    expect(isDestructive({ phase: 'rehearsed' })).toBe(false);
    expect(isDestructive({ phase: 'db-replacing' })).toBe(true);
    expect(isDestructive({ phase: 'files-swapped' })).toBe(true);
    // A journal in `rolled-back` is a conclusion, not a state to recover from.
    expect(isDestructive({ phase: 'rolled-back' })).toBe(false);

    expect(isUnfinished(null)).toBe(false);
    expect(isUnfinished(journal({ phase: 'rolled-back' }))).toBe(false);
    expect(isUnfinished(journal({ phase: 'verified' }))).toBe(true);
  });

  it('describes an interrupted restore so the screen can offer recovery', () => {
    const described = describeJournal(
      journal({ phase: 'db-restored', safetyBackup: 'kayan-safety-9.kayanbackup' }),
    );
    expect(described.unfinished).toBe(true);
    expect(described.destructive).toBe(true);
    expect(described.recoveryAvailable).toBe(true);
    expect(described.phase).toBe('db-restored');
  });

  it('fails closed for a corrupt journal instead of treating it as absent', async () => {
    const store = new RestoreJournalStore(dir);
    const fs = await import('node:fs/promises');
    await fs.writeFile(join(dir, 'restore-journal.json'), '{not json');
    await expect(store.read()).rejects.toThrow(/damaged or invalid/);
    await fs.writeFile(join(dir, 'restore-journal.json'), JSON.stringify({ phase: 'unknown', id: 'x', checks: [] }));
    await expect(store.read()).rejects.toThrow(/damaged or invalid/);
    expect(await fs.readFile(join(dir, 'restore-journal.json'), 'utf8')).toContain('unknown');
  });

  /// Windows hands back `EPERM` while another process holds the file open, and
  /// the upgrade proof on a Windows runner lost a whole restore to exactly
  /// that: the journal could not be renamed for a moment, the restore was
  /// declared failed and the safety backup was put back. The lock is
  /// momentary, so it must be waited out, not reported.
  describe('a file the platform has locked for a moment', () => {
    const locked = () => Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });

    it('retries a rename that Windows refused twice and then succeeds', async () => {
      const waits: number[] = [];
      let calls = 0;
      const move = jest.fn(async () => {
        calls += 1;
        if (calls <= 2) throw locked();
      });
      await retryWhileLocked(() => move(), {
        wait: async (milliseconds) => { waits.push(milliseconds); },
      });
      expect(move).toHaveBeenCalledTimes(3);
      // Backs off instead of hammering the file.
      expect(waits).toEqual([25, 50]);
    });

    it('renames and removes through the same wait', async () => {
      let renames = 0;
      const rename = jest.fn(async () => { renames += 1; if (renames === 1) throw locked(); });
      await renameWhileUnlocked('a.tmp', 'a', { rename, wait: async () => {} });
      expect(rename).toHaveBeenCalledTimes(2);
    });

    it('gives up after the last attempt, with the error the platform gave', async () => {
      const remove = jest.fn(async () => { throw locked(); });
      await expect(retryWhileLocked(() => remove(), {
        attempts: 3,
        wait: async () => {},
      })).rejects.toMatchObject({ code: 'EPERM' });
      expect(remove).toHaveBeenCalledTimes(3);
    });

    it('does not retry an error that is not a lock', async () => {
      const missing = jest.fn(async () => {
        throw Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' });
      });
      await expect(retryWhileLocked(() => missing(), { wait: async () => {} }))
        .rejects.toMatchObject({ code: 'ENOENT' });
      expect(missing).toHaveBeenCalledTimes(1);
    });

    it('still fails the restore when the file stays locked', async () => {
      const store = new RestoreJournalStore(dir);
      // A directory where the journal should be cannot be replaced by a file
      // on any platform: the write must fail, never silently drop the state.
      const fs = await import('node:fs/promises');
      await fs.mkdir(join(dir, 'restore-journal.json'));
      await expect(store.write(journal())).rejects.toBeTruthy();
      expect((await fs.stat(join(dir, 'restore-journal.json'))).isDirectory()).toBe(true);
    });

    it('exposes unlink through the same wait', async () => {
      let removals = 0;
      const remove = jest.fn(async () => { removals += 1; if (removals === 1) throw locked(); });
      await unlinkWhileUnlocked('x', { unlink: remove, wait: async () => {} });
      expect(remove).toHaveBeenCalledTimes(2);
    });
  });
});
