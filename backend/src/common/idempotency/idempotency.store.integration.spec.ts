import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { pglitePrisma } from '../../testing/pglite-adapter';
import { IdempotencyStore } from './idempotency.store';

const migrationsDir = join(process.cwd(), 'prisma', 'migrations');
const C = '11111111-1111-4111-8111-111111111111';
const U = '33333333-3333-4333-8333-333333333331';
jest.setTimeout(180_000);
const vmReady =
  process.execArgv.includes('--experimental-vm-modules') ||
  (process.env.NODE_OPTIONS ?? '').includes('--experimental-vm-modules');

(vmReady ? describe : describe.skip)('idempotency store on PostgreSQL', () => {
  it('claims once, stores the answer, takes over a stale claim, releases and purges', async () => {
    const db = new PGlite();
    for (const dir of readdirSync(migrationsDir, { withFileTypes: true }).filter((x) => x.isDirectory()).map((x) => x.name).sort()) {
      try { await db.exec(readFileSync(join(migrationsDir, dir, 'migration.sql'), 'utf8')); }
      catch (e) { if (!(e instanceof Error) || !e.message.includes('already exists')) throw e; }
    }
    const store = new IdempotencyStore(pglitePrisma(db) as never);
    expect(await store.claim(C, U, 'k-123456789', '/sales/invoices', 'h1')).toBe(true);
    expect(await store.claim(C, U, 'k-123456789', '/sales/invoices', 'h1')).toBe(false);
    expect((await store.find(C, U, 'k-123456789'))?.state).toBe('IN_PROGRESS');
    expect(await store.takeOver(C, U, 'k-123456789', '/sales/invoices', 'h1', 300)).toBe(false);
    await db.exec(`UPDATE idempotency_records SET "createdAt" = now() - interval '10 minutes'`);
    expect(await store.takeOver(C, U, 'k-123456789', '/sales/invoices', 'h1', 300)).toBe(true);
    await store.complete(C, U, 'k-123456789', 201, { id: 'x', total: '10.00' });
    const done = await store.find(C, U, 'k-123456789');
    expect(done).toMatchObject({ state: 'DONE', responseCode: 201, responseBody: { id: 'x', total: '10.00' } });
    await db.exec(`UPDATE idempotency_records SET "createdAt" = now() - interval '25 hours'`);
    expect(await store.claim(C, U, 'k-123456789', '/sales/invoices', 'h2')).toBe(true);
    await store.release(C, U, 'k-123456789');
    expect(await store.find(C, U, 'k-123456789')).toBeNull();
    await store.claim(C, U, 'old-123456789', '/x', 'h');
    await db.exec(`UPDATE idempotency_records SET "createdAt" = now() - interval '2 days'`);
    await store.purge(10);
    expect(await store.find(C, U, 'old-123456789')).toBeNull();
  });
});
