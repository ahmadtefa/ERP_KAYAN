import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';

import { AuthUser } from '../common/decorators/current-user.decorator';
import { PrismaService } from '../common/prisma/prisma.service';
import { companyZone, dayInZone } from '../common/time/company-today';
import { PluginFailure, PluginRuntime } from './plugin-runtime';

/// How often the timer looks at the calendar. The entries themselves are
/// monthly, so this only decides how soon after midnight on the 1st the month's
/// entry is written - a few hours late is still the same month.
const TICK_HOURS = 6;

/// The switch that keeps the timer out of tests and one-off commands.
export const SCHEDULER_OFF_FLAG = 'KAYAN_DISABLE_PLUGIN_MONTHLY_SCHEDULE';

/**
 * An entry an add-on owes every month without anybody opening a screen.
 *
 * The add-on itself knows how to compute and post the entry; what it cannot do
 * is decide that a new month has started while nobody is looking at it. This is
 * the reason to run: one call per company per month, into the route the add-on
 * already exposes.
 */
interface MonthlyEntry {
  pluginId: string;
  /// The route, split the way the runtime matches it.
  route: string[];
  /// What the add-on says when that month is already posted. A second call is a
  /// no-op, not a failure: the add-on's own record is the idempotency key.
  alreadyPosted: RegExp;
}

const MONTHLY_ENTRIES: MonthlyEntry[] = [
  {
    pluginId: 'agriculture',
    route: ['overhead', 'apply'],
    alreadyPosted: /اتعمل قيدها بالفعل/,
  },
];

/**
 * Writes the add-ons' monthly entries even when nobody opens the screen.
 *
 * A farm's general expenses are a monthly fact: they accrue whether or not
 * somebody remembers to press the button, and a month nobody pressed it leaves
 * the cycle's cost short and the profit overstated. Three properties make this
 * safe to leave running on a real installation:
 *
 *   * **the add-on decides, not the timer.** This only calls the route the
 *     add-on already has; the amounts, the accounts and the guard against a
 *     second posting of the same month all stay inside the add-on.
 *   * **a skip is a logged reason, never a failure.** No add-on for the company,
 *     no general expenses configured, no accrual account picked, the month
 *     already posted: each is written to the log and the next company is tried.
 *   * **one pass at a time.** A tick that arrives while the previous pass is
 *     still working is dropped rather than queued.
 */
@Injectable()
export class PluginMonthlyScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PluginMonthlyScheduler.name);
  private timer: NodeJS.Timeout | null = null;
  private startup: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly runtime: PluginRuntime,
  ) {}

  onModuleInit(): void {
    if (process.env[SCHEDULER_OFF_FLAG] === '1') {
      this.logger.log(`Monthly add-on entries are off (${SCHEDULER_OFF_FLAG}=1).`);
      return;
    }
    // Shortly after start-up, not during it: a machine that was switched off
    // over the 1st still writes the month's entry as soon as it is back.
    this.startup = setTimeout(() => void this.runOnce(), 60_000);
    this.startup.unref?.();
    this.timer = setInterval(() => void this.runOnce(), TICK_HOURS * 60 * 60 * 1000);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.startup) clearTimeout(this.startup);
    if (this.timer) clearInterval(this.timer);
    this.startup = null;
    this.timer = null;
  }

  /** One pass over every company that has a monthly entry to write. */
  async runOnce(now: Date = new Date()): Promise<{ posted: number; skipped: number }> {
    if (this.running) {
      this.logger.warn('A monthly pass is still running; this tick is dropped.');
      return { posted: 0, skipped: 0 };
    }
    this.running = true;
    let posted = 0;
    let skipped = 0;
    try {
      for (const entry of MONTHLY_ENTRIES) {
        const companies = await this.companiesFor(entry.pluginId);
        for (const companyId of companies) {
          const outcome = await this.runFor(entry, companyId, now);
          if (outcome === 'posted') posted += 1;
          else skipped += 1;
        }
      }
    } catch (error) {
      // Nothing here may take down the API the rest of the company is using.
      this.logger.error(`The monthly pass stopped: ${messageOf(error)}`);
    } finally {
      this.running = false;
    }
    return { posted, skipped };
  }

  /** The companies the add-on is switched on for, and not expired. */
  private async companiesFor(pluginId: string): Promise<string[]> {
    const rows = await this.prisma.pluginCompany.findMany({
      where: { pluginId, enabled: true },
      select: { companyId: true, expiresAt: true },
    });
    const now = Date.now();
    return rows
      .filter((row) => !row.expiresAt || row.expiresAt.getTime() >= now)
      .map((row) => row.companyId);
  }

  private async runFor(entry: MonthlyEntry, companyId: string, now: Date): Promise<'posted' | 'skipped'> {
    const match = this.runtime.match(entry.pluginId, 'POST', entry.route);
    if (!match) {
      this.logger.warn(
        `Skipping ${entry.pluginId} for company ${companyId}: the add-on has no route ${entry.route.join('/')}.`,
      );
      return 'skipped';
    }
    // The company's own month, not the server's: a Cairo company on the 1st is
    // not still in the previous month because the server is on UTC.
    const zone = await companyZone(this.prisma as never, companyId);
    const month = dayInZone(zone, now).slice(0, 7);
    const user = await this.systemUser(companyId);
    if (!user) {
      this.logger.warn(
        `Skipping ${entry.pluginId} for company ${companyId}: no active administrator to attribute the entry to.`,
      );
      return 'skipped';
    }
    try {
      const result = (await this.runtime.invoke(entry.pluginId, match.route, {
        user,
        companyId,
        params: {},
        query: {},
        body: { periodMonth: month },
      })) as { item?: { journalNumber?: string } } | null;
      const number = result?.item?.journalNumber ?? '';
      this.logger.log(
        `Posted the ${month} entry for ${entry.pluginId} in company ${companyId}${number ? ` (entry ${number})` : ''}.`,
      );
      return 'posted';
    } catch (error) {
      if (error instanceof PluginFailure && entry.alreadyPosted.test(error.message)) {
        this.logger.log(
          `The ${month} entry for ${entry.pluginId} in company ${companyId} is already posted; nothing to do.`,
        );
        return 'skipped';
      }
      // A month with no general expenses configured, or an account the farm has
      // not picked yet, is a reason to skip - and it belongs in the log.
      this.logger.warn(`Skipping the ${month} entry for ${entry.pluginId} in company ${companyId}: ${messageOf(error)}`);
      return 'skipped';
    }
  }

  /**
   * The person a scheduled entry is written as.
   *
   * A posting needs an author and a branch, and the add-on's own journal door
   * uses both. The company's administrator is the honest answer: the entry was
   * written on their company's behalf, by a schedule they can see in the log.
   */
  private async systemUser(companyId: string): Promise<AuthUser | null> {
    const admin = await this.prisma.user.findFirst({
      where: { companyId, isSuperAdmin: true, isActive: true, deletedAt: null },
      select: { id: true, username: true },
    });
    if (!admin) return null;
    const branch = await this.prisma.branch.findFirst({
      where: { companyId, isActive: true, deletedAt: null },
      orderBy: { code: 'asc' },
      select: { id: true },
    });
    if (!branch) return null;
    return {
      userId: admin.id,
      username: admin.username,
      companyId,
      branchId: branch.id,
      branchIds: [branch.id],
      isSuperAdmin: true,
      permissions: ['accounting.journal.create'],
    };
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
