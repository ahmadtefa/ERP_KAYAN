import { lastValueFrom, of, throwError } from 'rxjs';
import { IdempotencyInterceptor } from './idempotency.interceptor';
import { IdempotencyRow, IdempotencyStorage } from './idempotency.store';

class MemoryStore implements IdempotencyStorage {
  rows = new Map<string, IdempotencyRow & { age: number }>();
  k = (c: string, u: string, key: string) => `${c}|${u}|${key}`;
  async claim(c: string, u: string, key: string, route: string, hash: string) {
    if (this.rows.has(this.k(c, u, key))) return false;
    this.rows.set(this.k(c, u, key), { route, requestHash: hash, state: 'IN_PROGRESS', responseCode: null, responseBody: null, ageSeconds: 0, age: 0 });
    return true;
  }
  async find(c: string, u: string, key: string) { return this.rows.get(this.k(c, u, key)) ?? null; }
  async takeOver(c: string, u: string, key: string) {
    const row = this.rows.get(this.k(c, u, key));
    if (!row || row.state !== 'IN_PROGRESS') return false;
    row.ageSeconds = 0;
    return true;
  }
  async complete(c: string, u: string, key: string, code: number, body: unknown) {
    const row = this.rows.get(this.k(c, u, key))!;
    row.state = 'DONE'; row.responseCode = code; row.responseBody = body;
  }
  async release(c: string, u: string, key: string) { this.rows.delete(this.k(c, u, key)); }
  async purge() {}
}

const KEY = 'key-1234567890';
function ctx(opts: { body?: unknown; key?: string | null; path?: string; user?: unknown; method?: string }) {
  const res = { statusCode: 201, status(code: number) { this.statusCode = code; return this; } };
  const req = {
    method: opts.method ?? 'POST',
    path: opts.path ?? '/api/v1/sales/invoices',
    headers: opts.key === null ? {} : { 'idempotency-key': opts.key ?? KEY },
    body: opts.body ?? { total: '10.00' },
    user: opts.user === undefined ? { companyId: 'c1', userId: 'u1' } : opts.user,
  };
  return { res, context: { getType: () => 'http', switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }) } as never };
}

describe('IdempotencyInterceptor', () => {
  const run = (store: MemoryStore, c: ReturnType<typeof ctx>, handler: () => unknown) =>
    lastValueFrom(new IdempotencyInterceptor(null as never).handle(c.context, { handle: () => of(handler()) as never }, store));

  it('runs the operation once and replays the first answer on a double submit', async () => {
    const store = new MemoryStore();
    let runs = 0;
    const first = await run(store, ctx({}), () => ({ id: 'inv-1', n: ++runs }));
    const second = await run(store, ctx({}), () => ({ id: 'inv-2', n: ++runs }));
    expect(runs).toBe(1);
    expect(second).toEqual(first);
  });

  it('replays the original status code', async () => {
    const store = new MemoryStore();
    await run(store, ctx({}), () => ({ id: 'a' }));
    const again = ctx({});
    again.res.statusCode = 200;
    await run(store, again, () => ({ id: 'b' }));
    expect(again.res.statusCode).toBe(201);
  });

  it('refuses the same key with a different body or route', async () => {
    const store = new MemoryStore();
    await run(store, ctx({}), () => ({ id: 'a' }));
    await expect(run(store, ctx({ body: { total: '99.00' } }), () => ({}))).rejects.toMatchObject({ response: { code: 'REQUEST_KEY_REUSED' } });
    await expect(run(store, ctx({ path: '/api/v1/cash/vouchers' }), () => ({}))).rejects.toMatchObject({ response: { code: 'REQUEST_KEY_REUSED' } });
  });

  it('answers 409 while the first attempt is still running, and takes over a stale one', async () => {
    const store = new MemoryStore();
    await store.claim('c1', 'u1', KEY, '/sales/invoices', 'x');
    const hash = (store.rows.get('c1|u1|' + KEY)!);
    // same route and hash needed: run once to learn the hash, then mark in progress
    const store2 = new MemoryStore();
    await run(store2, ctx({}), () => ({ id: 'a' }));
    const row = store2.rows.get('c1|u1|' + KEY)!;
    row.state = 'IN_PROGRESS'; row.ageSeconds = 10;
    await expect(run(store2, ctx({}), () => ({}))).rejects.toMatchObject({ response: { code: 'IDEMPOTENT_REQUEST_IN_PROGRESS' } });
    row.ageSeconds = 600;
    await expect(run(store2, ctx({}), () => ({ id: 'again' }))).resolves.toEqual({ id: 'again' });
    expect(hash).toBeDefined();
  });

  it('a failed first attempt leaves no record, so the retry runs', async () => {
    const store = new MemoryStore();
    const failing = new IdempotencyInterceptor(null as never).handle(ctx({}).context, { handle: () => throwError(() => new Error('boom')) }, store);
    await expect(lastValueFrom(failing)).rejects.toThrow('boom');
    expect(store.rows.size).toBe(0);
    await expect(run(store, ctx({}), () => ({ id: 'ok' }))).resolves.toEqual({ id: 'ok' });
  });

  it('keys are per user and company, and ignored on reads, no key, exempt paths and files', async () => {
    const store = new MemoryStore();
    let runs = 0;
    await run(store, ctx({}), () => ({ n: ++runs }));
    await run(store, ctx({ user: { companyId: 'c1', userId: 'u2' } }), () => ({ n: ++runs }));
    await run(store, ctx({ user: { companyId: 'c2', userId: 'u1' } }), () => ({ n: ++runs }));
    expect(runs).toBe(3);
    await run(store, ctx({ key: null }), () => ({ n: ++runs }));
    await run(store, ctx({ key: null }), () => ({ n: ++runs }));
    await run(store, ctx({ method: 'GET' }), () => ({ n: ++runs }));
    await run(store, ctx({ method: 'GET' }), () => ({ n: ++runs }));
    await run(store, ctx({ path: '/api/v1/auth/login' }), () => ({ n: ++runs }));
    await run(store, ctx({ path: '/api/v1/auth/login' }), () => ({ n: ++runs }));
    expect(runs).toBe(9);
    const sizeBefore = store.rows.size;
    await run(store, ctx({ key: 'file-key-123456', path: '/api/v1/reports/x' }), () => Buffer.from('pdf'));
    expect(store.rows.size).toBe(sizeBefore);
  });

  it('rejects a key with a slash and accepts the keys the transfer screen builds for every action', () => {
    const handle = (key: string) => new IdempotencyInterceptor(null as never).handle(ctx({ key }).context, { handle: () => of(1) }, new MemoryStore());
    expect(() => handle('settle/approve-1796007881026000')).toThrow();
    for (const action of ['dispatch', 'receive', 'settle', 'settle/approve', 'reject', 'return', 'cancel']) {
      const key = `${action.replaceAll('/', '-')}-1796007881026000`;
      expect(() => handle(key)).not.toThrow();
    }
  });

  it('rejects a malformed key', () => {
    expect(() => new IdempotencyInterceptor(null as never).handle(ctx({ key: 'a b' }).context, { handle: () => of(1) }, new MemoryStore())).toThrow();
  });
});

describe('IdempotencyStore start-up', () => {
  it('releases unfinished request keys when the server starts, and survives a missing table', async () => {
    const { IdempotencyStore } = require('./idempotency.store');
    const calls: string[] = [];
    const ok = new IdempotencyStore({ $queryRaw: jest.fn(async (q: { sql?: string; strings?: string[] }) => { calls.push(JSON.stringify(q)); return []; }) });
    await ok.onApplicationBootstrap();
    expect(calls.join(' ')).toContain('IN_PROGRESS');
    const broken = new IdempotencyStore({ $queryRaw: jest.fn(async () => { throw new Error('no table'); }) });
    await expect(broken.onApplicationBootstrap()).resolves.toBeUndefined();
  });
});
