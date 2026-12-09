import { Body, Controller, ForbiddenException, Get, Post, Req } from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';

import { Public } from '../../common/decorators/public.decorator';
import { InitialSetupDto } from './dto/company.dto';
import { SetupService } from './setup.service';

/// The first-run status and initialization flow.
///
/// Both routes are public because a pristine installation has no account to
/// authenticate with. The service enforces a stricter invariant for the
/// mutation: any company row (including soft-deleted rows) or any user row
/// permanently closes public initial setup. Recovery is a separate,
/// authenticated/verified workflow and must never reuse this endpoint.
@Controller('setup')
export class SetupController {
  constructor(private readonly service: SetupService) {}

  @Public()
  @Get('status')
  status() {
    return this.service.status();
  }

  @Public()
  @Post('initial')
  initial(@Body() dto: InitialSetupDto, @Req() req: Request) {
    assertMaySetUp(req);
    return this.service.initialSetup(
      dto,
      req.ip ?? undefined,
      req.headers['user-agent'] ?? undefined,
    );
  }
}

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/// Headers that mean "a proxy passed this request on". With KAYAN_TRUST_PROXY set, Express builds `req.ip`
/// from these, so on its own `req.ip` cannot tell the server's own keyboard from a stranger who typed
/// `X-Forwarded-For: 127.0.0.1`. A request carrying any of them is treated as arriving through a proxy.
const FORWARDING_HEADERS = ['x-forwarded-for', 'forwarded', 'x-real-ip'];

/// A fresh installation has no account yet, so the first request would otherwise become the administrator,
/// whoever sends it. The first setup is accepted from the server computer itself, or from anywhere when the
/// person who installed the server put a secret in KAYAN_SETUP_TOKEN and the request carries it, or when
/// KAYAN_ALLOW_REMOTE_SETUP=true is set on purpose (a container or test rig).
///
/// "The server computer itself" means the connection itself came from this machine and nothing forwarded it:
/// the TCP peer address is loopback and the request carries no forwarding header. A request that arrives
/// through a reverse proxy on this machine is therefore not local, whatever address the header claims, and
/// needs the installer secret like any other remote caller.
export function assertMaySetUp(
  req: Pick<Request, 'ip' | 'headers'> & { socket?: { remoteAddress?: string | null } },
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (env.KAYAN_ALLOW_REMOTE_SETUP === 'true') return;
  const forwarded = FORWARDING_HEADERS.some((name) => {
    const value = req.headers?.[name];
    return (Array.isArray(value) ? value.join(',') : String(value ?? '')).trim() !== '';
  });
  const peer = req.socket?.remoteAddress ?? req.ip;
  if (!forwarded && peer && LOOPBACK.has(peer)) return;
  const expected = (env.KAYAN_SETUP_TOKEN ?? '').trim();
  const given = req.headers['x-setup-token'];
  if (expected.length >= 16 && typeof given === 'string') {
    const a = Buffer.from(given);
    const b = Buffer.from(expected);
    if (a.length === b.length && timingSafeEqual(a, b)) return;
  }
  throw new ForbiddenException({
    code: 'SETUP_LOCAL_ONLY',
    message: 'The first setup can only be done from the server computer itself',
  });
}
