import { PluginFailure, PluginRoute } from './plugin-runtime';
import { PluginMonthlyScheduler } from './plugin-monthly.scheduler';

/**
 * The monthly pass, without a database or a running API.
 *
 * What has to be true of a schedule nobody watches: it writes the month's entry
 * once, it writes it again the next month, and every reason it did nothing is a
 * line in the log rather than a silent gap.
 */
describe('the monthly add-on entries', () => {
  interface Call {
    pluginId: string;
    companyId: string;
    body: Record<string, unknown>;
  }

  const route: PluginRoute = {
    method: 'POST',
    path: 'overhead/apply',
    permission: 'plugin.agriculture.expenses.manage',
    handler: async () => ({ item: {} }),
  };

  function harness(options: {
    companies?: { companyId: string; expiresAt?: Date | null }[];
    admin?: { id: string; username: string } | null;
    branch?: { id: string } | null;
    hasRoute?: boolean;
    invoke?: (call: Call) => Promise<unknown>;
  } = {}) {
    const calls: Call[] = [];
    const logs: string[] = [];
    const prisma = {
      pluginCompany: {
        findMany: async () => options.companies ?? [{ companyId: 'company-a', expiresAt: null }],
      },
      user: { findFirst: async () => (options.admin === undefined ? { id: 'user-1', username: 'admin' } : options.admin) },
      branch: { findFirst: async () => (options.branch === undefined ? { id: 'branch-1' } : options.branch) },
      $queryRaw: async () => [{ timezone: 'Africa/Cairo' }],
    };
    const runtime = {
      match: (pluginId: string, method: string, segments: string[]) =>
        options.hasRoute === false || method !== 'POST' || segments.join('/') !== 'overhead/apply'
          ? null
          : { route, params: {} },
      invoke: async (pluginId: string, _route: PluginRoute, context: { companyId: string; body: Record<string, unknown> }) => {
        const call = { pluginId, companyId: context.companyId, body: context.body };
        calls.push(call);
        if (options.invoke) return options.invoke(call);
        return { item: { journalNumber: `JV-${calls.length}` } };
      },
    };
    const scheduler = new PluginMonthlyScheduler(prisma as never, runtime as never);
    // The logger writes to the console; keep the lines so the case can read them.
    const logger = (scheduler as unknown as { logger: { log: (m: string) => void; warn: (m: string) => void; error: (m: string) => void } }).logger;
    logger.log = (message: string) => logs.push(message);
    logger.warn = (message: string) => logs.push(message);
    logger.error = (message: string) => logs.push(message);
    return { scheduler, calls, logs };
  }

  it('writes the month once, in the company\'s own month, without anybody opening a screen', async () => {
    const { scheduler, calls, logs } = harness();
    const result = await scheduler.runOnce(new Date('2026-12-01T05:00:00Z'));

    expect(result).toEqual({ posted: 1, skipped: 0 });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ pluginId: 'agriculture', companyId: 'company-a' });
    expect(calls[0].body).toEqual({ periodMonth: '2026-12' });
    expect(logs.some((line) => line.includes('Posted the 2026-12 entry'))).toBe(true);
  });

  it('does nothing for the same month twice, and writes the next month on its own', async () => {
    const posted = new Set<string>();
    const { scheduler, calls, logs } = harness({
      invoke: async (call) => {
        const month = String(call.body.periodMonth);
        if (posted.has(month)) {
          throw new PluginFailure(400, `مصاريف شهر ${month} اتعمل قيدها بالفعل (قيد JV-1).`);
        }
        posted.add(month);
        return { item: { journalNumber: 'JV-1' } };
      },
    });

    const first = await scheduler.runOnce(new Date('2026-12-01T05:00:00Z'));
    const again = await scheduler.runOnce(new Date('2026-12-20T05:00:00Z'));
    const nextMonth = await scheduler.runOnce(new Date('2027-01-02T05:00:00Z'));

    expect(first).toEqual({ posted: 1, skipped: 0 });
    // The second pass in the same month asks, is told it is already posted, and
    // leaves it alone: the add-on's own record is the idempotency key.
    expect(again).toEqual({ posted: 0, skipped: 1 });
    expect(logs.some((line) => line.includes('is already posted'))).toBe(true);
    expect(nextMonth).toEqual({ posted: 1, skipped: 0 });
    expect(calls.map((call) => call.body.periodMonth)).toEqual(['2026-12', '2026-12', '2027-01']);
    expect(posted.size).toBe(2);
  });

  it('skips with a logged reason when the farm has nothing to post', async () => {
    const { scheduler, logs } = harness({
      invoke: async () => {
        throw new PluginFailure(400, 'مفيش مصاريف عامة محددة في الإعدادات، فمفيش قيد.');
      },
    });
    const result = await scheduler.runOnce(new Date('2026-12-01T05:00:00Z'));

    expect(result).toEqual({ posted: 0, skipped: 1 });
    expect(logs.some((line) => line.includes('مفيش مصاريف عامة محددة'))).toBe(true);
  });

  it('skips a company with no administrator or no branch instead of posting unsigned', async () => {
    const noAdmin = harness({ admin: null });
    expect(await noAdmin.scheduler.runOnce()).toEqual({ posted: 0, skipped: 1 });
    expect(noAdmin.calls).toHaveLength(0);
    expect(noAdmin.logs.some((line) => line.includes('no active administrator'))).toBe(true);

    const noBranch = harness({ branch: null });
    expect(await noBranch.scheduler.runOnce()).toEqual({ posted: 0, skipped: 1 });
    expect(noBranch.calls).toHaveLength(0);
  });

  it('skips an add-on that is switched off for the company, and one with no such route', async () => {
    const off = harness({ companies: [] });
    expect(await off.scheduler.runOnce()).toEqual({ posted: 0, skipped: 0 });
    expect(off.calls).toHaveLength(0);

    const expired = harness({ companies: [{ companyId: 'company-b', expiresAt: new Date('2026-01-01T00:00:00Z') }] });
    expect(await expired.scheduler.runOnce()).toEqual({ posted: 0, skipped: 0 });

    const missing = harness({ hasRoute: false });
    expect(await missing.scheduler.runOnce()).toEqual({ posted: 0, skipped: 1 });
    expect(missing.logs.some((line) => line.includes('no route overhead/apply'))).toBe(true);
  });

  it('drops a tick that arrives while the previous pass is still working', async () => {
    let release = () => undefined as void;
    const gate = new Promise<void>((resolve) => {
      release = () => resolve();
    });
    const { scheduler } = harness({
      invoke: async () => {
        await gate;
        return { item: { journalNumber: 'JV-1' } };
      },
    });

    const first = scheduler.runOnce(new Date('2026-12-01T05:00:00Z'));
    const second = await scheduler.runOnce(new Date('2026-12-01T05:01:00Z'));
    expect(second).toEqual({ posted: 0, skipped: 0 });
    release();
    expect(await first).toEqual({ posted: 1, skipped: 0 });
  });
});
