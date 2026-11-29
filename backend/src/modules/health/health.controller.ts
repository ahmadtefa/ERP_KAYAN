import { Controller, Get, Logger, Optional, Req } from '@nestjs/common';
import { Request } from 'express';
import { networkInterfaces } from 'node:os';
import { Public } from '../../common/decorators/public.decorator';
import { advertisedHost, tlsTerminatedByProxy } from '../../common/security/exposure';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { PrismaService } from '../../common/prisma/prisma.service';
import { LicensingService } from '../licensing/licensing.service';

@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    // Optional so the controller can still be built in a unit test that only
    // cares about the database half of the answer.
    @Optional() private readonly licensing?: LicensingService,
  ) {}

  /**
   * Liveness plus a real database round-trip.
   *
   * The setup/count and database-name details are deliberately bounded. A
   * health endpoint is itself used by the Windows repair runtime to prove that
   * the server is alive. A slow metadata query must never make that probe hang
   * for the entire repair timeout while the HTTP server is already listening.
   * A timeout is therefore treated as "database details unknown" rather than
   * inventing a first-run database or reporting a working database as dead.
   */
  @Public()
  @Get()
  async check() {
    let database = 'up';
    let needsSetup = false;
    let recoveryRequired = false;
    try {
      await this.withTimeout(
        this.prisma.$queryRaw`SELECT 1`,
        HealthController.DATABASE_PROBE_TIMEOUT_MS,
        'database liveness query',
      );
      try {
        const counts = await this.withTimeout(
          Promise.all([
            // Live companies only, matching /setup/status: a reset retires the
            // company on purpose so setup can be completed again.
            this.prisma.company.count({ where: { deletedAt: null } }),
            this.prisma.user.count(),
            this.prisma.user.count({ where: { deletedAt: null, isActive: true, company: { deletedAt: null } } }),
            this.prisma.company.findFirst({
              where: { deletedAt: { not: null } },
              orderBy: { deletedAt: 'desc' },
              select: { id: true },
            }),
          ]),
          HealthController.DATABASE_DETAILS_TIMEOUT_MS,
          'database setup-state query',
        );
        const [companies, users, active, retired] = counts;
        // Same states as /setup/status, so the shell and the login screen
        // never disagree: setup only on a pristine installation; user rows
        // with no live company, or a live company that lost every usable
        // account, is recovery.
        needsSetup = companies === 0 && users === 0 && retired === null;
        recoveryRequired = companies === 0 ? users > 0 : active === 0;
      } catch (error) {
        HealthController.logger.warn(
          `Database is reachable but setup-state details were not ready: ${(error as Error).message}`,
        );
        // Fail closed for first-run setup: an unknown state must never make an
        // existing database look empty and trigger another administrator setup.
        needsSetup = false;
      }
    } catch {
      database = 'down';
    }

    const databaseName = database === 'up' ? await this.readDatabaseName() : null;
    const license = this.licensing?.licenseSummary() ?? null;
    const sourceCommit = process.env.KAYAN_SOURCE_COMMIT?.trim() ?? '';
    const sourceDirty = process.env.KAYAN_SOURCE_DIRTY?.trim() ?? '';
    const appVersion = process.env.KAYAN_APP_VERSION?.trim() ?? '';
    return {
      status: database === 'up' ? 'ok' : 'degraded',
      database,
      databaseName,
      needsSetup,
      recoveryRequired,
      license,
      appVersion: /^[0-9A-Za-z.+-]{1,40}$/.test(appVersion) ? appVersion : 'unknown',
      // The oldest program version this server accepts as a client; empty means any.
      minClientVersion: /^[0-9A-Za-z.+-]{1,40}$/.test(process.env.KAYAN_MIN_CLIENT_VERSION?.trim() ?? '') ? process.env.KAYAN_MIN_CLIENT_VERSION!.trim() : '',
      sourceCommit: /^[0-9a-f]{40}$/i.test(sourceCommit) ? sourceCommit : 'unknown',
      sourceDirty: ['true', 'false'].includes(sourceDirty.toLowerCase())
        ? sourceDirty.toLowerCase()
        : 'unknown',
      timestamp: new Date().toISOString(),
    };
  }

  /** The database this process is really connected to, or null if unreadable. */
  private async readDatabaseName(): Promise<string | null> {
    try {
      const rows = await this.withTimeout(
        this.prisma.$queryRaw<Array<{ name: string }>>`
          SELECT current_database()::text AS name
        `,
        HealthController.DATABASE_DETAILS_TIMEOUT_MS,
        'database-name query',
      );
      return rows.length > 0 && rows[0]?.name ? rows[0].name : null;
    } catch (error) {
      HealthController.logger.warn(
        `The database answered, but its name could not be read: ${(error as Error).message}`,
      );
      return null;
    }
  }

  private async withTimeout<T>(
    operation: Promise<T>,
    timeoutMs: number,
    label: string,
  ): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        operation,
        new Promise<T>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`${label} timed out after ${timeoutMs}ms`)),
            timeoutMs,
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private static readonly DATABASE_PROBE_TIMEOUT_MS = 5000;
  private static readonly DATABASE_DETAILS_TIMEOUT_MS = 5000;

  /**
   * The same answer plus the facts a support call needs. It is not public:
   * the mode (production/development) and the exact uptime tell an outsider
   * which kind of installation this is, and they are never needed to render
   * any screen.
   */
  @RequirePermissions('reports.read')
  @Get('details')
  async details() {
    const base = await this.check();
    return {
      ...base,
      mode: process.env.NODE_ENV ?? 'development',
      uptimeSeconds: Math.floor(process.uptime()),
      nodeVersion: process.version,
      tlsTerminatedByProxy: tlsTerminatedByProxy(),
    };
  }

  /**
   * Discovers all available IPv4 LAN addresses and the active listening port
   * so other devices on the same local network can easily connect.
   */
  /**
   * What an unauthenticated visitor may learn: whether the connection is secure and how the
   * session is stored. No addresses, interface names, host or port: those help only someone
   * already trusted (see `network`, administrators only).
   */
  @Public()
  @Get('network/probe')
  networkProbe(@Req() request: Request) {
    const host = process.env.HOST ?? '0.0.0.0';
    const arrivedAt = advertisedHost(
      host,
      request.headers as unknown as Record<string, unknown>,
      request.socket?.localAddress,
    );
    const secure = request.secure || tlsTerminatedByProxy();
    return {
      secureContext: secure,
      sessionStorage: secure || isLoopbackHost(arrivedAt) ? 'durable' : 'memory-only',
      apiBasePath: '/api/v1',
      serverTime: new Date().toISOString(),
    };
  }

  /// The full report (LAN addresses and interfaces) is for an administrator: it maps the
  /// server's network and was open to anyone who could reach the port.
  @RequirePermissions('admin.company.manage')
  @Get('network')
  async network(@Req() request: Request) {
    const port = Number(process.env.PORT ?? 3000);
    const host = process.env.HOST ?? '0.0.0.0';
    const addresses: Array<{
      interface: string;
      address: string;
      url: string;
      isPrivate: boolean;
    }> = [];

    const networkSnapshot = networkInterfaces();
    for (const name of Object.keys(networkSnapshot)) {
      for (const net of networkSnapshot[name] ?? []) {
        // Loopback and internal interfaces are never offered as a way in: they
        // cannot be reached from another machine, and a link that cannot open
        // is worse than no link.
        if (net.family === 'IPv4' && !net.internal) {
          addresses.push({
            interface: name,
            address: net.address,
            url: `http://${net.address}:${port}`,
            isPrivate: isPrivateIpv4(net.address),
          });
        }
      }
    }

    let database = 'up';
    try {
      await this.withTimeout(
        this.prisma.$queryRaw`SELECT 1`,
        HealthController.DATABASE_PROBE_TIMEOUT_MS,
        'network database liveness query',
      );
    } catch {
      database = 'down';
    }

    // The address this request actually arrived on. `0.0.0.0` is a wildcard,
    // not somewhere a browser can go, so reporting it as the host would show
    // a link that cannot open.
    const arrivedAt = advertisedHost(
      host,
      request.headers as unknown as Record<string, unknown>,
      request.socket?.localAddress,
    );
    // Only promise an address that is actually listening. A copy that binds to
    // 127.0.0.1 hands out the local address, because that is the one that
    // works; the reason is stated instead of silently hiding the interfaces.
    const bindAllInterfaces = host === '0.0.0.0' || host === '::';
    // A public IPv4 interface is not a private LAN candidate, even if the
    // backend happens to bind to it. Filtering the advertised candidates does
    // not change the listener or firewall; reachability still needs a real
    // client-to-host test on the intended network.
    const privateAddresses = addresses.filter((address) => address.isPrivate);
    const lanAddresses = bindAllInterfaces ? privateAddresses : [];
    const secure = request.secure || tlsTerminatedByProxy();
    const scheme = secure ? 'https' : 'http';
    const primary = lanAddresses[0]?.url ?? `${scheme}://localhost:${port}`;
    return {
      port,
      host,
      reachedAtHost: arrivedAt,
      bindAllInterfaces,
      secureContext: secure,
      sessionStorage:
        secure || isLoopbackHost(arrivedAt) ? 'durable' : 'memory-only',
      isLanAccessible: bindAllInterfaces && lanAddresses.length > 0,
      addresses: lanAddresses,
      interfaces: privateAddresses,
      primaryUrl: primary,
      localUrl: `${scheme}://localhost:${port}`,
      apiBasePath: '/api/v1',
      database,
      serverTime: new Date().toISOString(),
    };
  }

  @Get('public-ip')
  @RequirePermissions('reports.read')
  async publicIp(@CurrentUser() user: AuthUser) {
    const checkedAt = new Date().toISOString();
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4000);
      const response = await fetch('https://api.ipify.org?format=json', {
        signal: controller.signal,
        headers: { accept: 'application/json' },
      });
      clearTimeout(timer);
      if (!response.ok) {
        return {
          ok: false,
          checkedAt,
          publicIp: null,
          message: `The address service answered ${response.status}`,
        };
      }
      const body = (await response.json()) as { ip?: string };
      const ip = typeof body.ip === 'string' ? body.ip.trim() : '';
      if (!/^[0-9a-fA-F:.]{3,45}$/.test(ip)) {
        return { ok: false, checkedAt, publicIp: null, message: 'The address service answered with something that is not an address' };
      }
      HealthController.logger.log(
        `Public address detected for company ${user.companyId}: ${ip}`,
      );
      return {
        ok: true,
        checkedAt,
        publicIp: ip,
        message:
          'The address was detected. It does not by itself prove that incoming connections reach this computer.',
      };
    } catch {
      return {
        ok: false,
        checkedAt,
        publicIp: null,
        message: 'The public address could not be detected (no internet route or the service did not answer).',
      };
    }
  }

  private static readonly logger = new Logger('Health');
}

function isPrivateIpv4(address: string): boolean {
  const parts = address.split('.').map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  if (parts[0] === 10) return true;
  if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
  if (parts[0] === 192 && parts[1] === 168) return true;
  if (parts[0] === 169 && parts[1] === 254) return true;
  return false;
}

function isLoopbackHost(host: string): boolean {
  const name = host.split(':')[0].toLowerCase();
  return name === 'localhost' || name === '127.0.0.1' || name === '[::1]' || name === '::1';
}
