import { Logger } from '@nestjs/common';

import { SearchIndexStatusService } from './search-index-status.service';

/// The search boxes are fast only where the trigram indexes actually exist.
/// The migration that creates them skips them when the database has no
/// pg_trgm, which keeps the schema installable but makes the installation
/// silently slower - so the installation has to be able to say which of the
/// two it is. These cases are that answer, and the log line that goes with it.

const serviceWith = (row: unknown) => {
  const prisma = { $queryRaw: jest.fn().mockResolvedValue(row === undefined ? [] : [row]) };
  return { service: new SearchIndexStatusService(prisma as never), prisma };
};

describe('search index status', () => {
  let logged: string[];
  let warned: string[];

  beforeEach(() => {
    logged = [];
    warned = [];
    jest.spyOn(Logger.prototype, 'log').mockImplementation((message: unknown) => { logged.push(String(message)); });
    jest.spyOn(Logger.prototype, 'warn').mockImplementation((message: unknown) => { warned.push(String(message)); });
  });
  afterEach(() => jest.restoreAllMocks());

  it('reports ready when the extension and the trigram indexes are both there', async () => {
    const { service } = serviceWith({ trigram: true, indexes: 14 });
    await expect(service.read()).resolves.toEqual({ trigram: true, indexes: 14, ready: true });

    await service.onApplicationBootstrap();
    expect(logged.join(' ')).toContain('enabled');
    expect(logged.join(' ')).toContain('14 trigram indexes');
    expect(warned).toEqual([]);
  });

  it('reports not ready, and names the cause, when the database has no pg_trgm', async () => {
    const { service } = serviceWith({ trigram: false, indexes: 0 });
    await expect(service.read()).resolves.toEqual({ trigram: false, indexes: 0, ready: false });

    await service.onApplicationBootstrap();
    const line = warned.join(' ');
    expect(line).toContain('NOT enabled');
    expect(line).toContain('contrib');
    expect(logged).toEqual([]);
  });

  it('reports not ready when the extension exists but the indexes were never created', async () => {
    const { service } = serviceWith({ trigram: true, indexes: 0 });
    await expect(service.read()).resolves.toEqual({ trigram: true, indexes: 0, ready: false });

    await service.onApplicationBootstrap();
    expect(warned.join(' ')).toContain('Re-run the database migrations');
  });

  it('never stops the server when the catalogue cannot be read', async () => {
    const prisma = { $queryRaw: jest.fn().mockRejectedValue(new Error('connection refused')) };
    const service = new SearchIndexStatusService(prisma as never);
    await expect(service.onApplicationBootstrap()).resolves.toBeUndefined();
    expect(warned.join(' ')).toContain('could not be read');
    expect(warned.join(' ')).toContain('connection refused');
  });
});
