import { timingSafeEqual } from 'node:crypto';

import { ForbiddenException } from '@nestjs/common';

/// Who may run the first-run setup while the installation has no company.
///
/// The route is public because nobody can sign in yet, but "public" must not
/// mean "whoever finds the server first becomes its administrator". Setup is
/// therefore allowed only from the machine itself, or from anywhere when the
/// operator has chosen a one-time token (KAYAN_SETUP_TOKEN) and the caller
/// sends the same value in the `x-setup-token` header.
///
/// "From the machine itself" is judged on the socket, never on a header: a
/// forwarded request has a loopback socket address too (the proxy is local),
/// so any X-Forwarded-For / Forwarded header means the caller is not local.
export interface SetupCaller {
  socket?: { remoteAddress?: string };
  headers: Record<string, string | string[] | undefined>;
}

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function sameSecret(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function mayRunSetup(
  request: SetupCaller,
  configuredToken: string | undefined,
): boolean {
  const token = (configuredToken ?? '').trim();
  if (token.length > 0) {
    const sent = request.headers['x-setup-token'];
    const value = Array.isArray(sent) ? sent[0] : sent;
    if (value && sameSecret(value.trim(), token)) return true;
  }
  const forwarded =
    request.headers['x-forwarded-for'] ??
    request.headers['forwarded'] ??
    request.headers['x-real-ip'];
  if (forwarded !== undefined) return false;
  return LOOPBACK.has(request.socket?.remoteAddress ?? '');
}

export function assertMayRunSetup(
  request: SetupCaller,
  configuredToken: string | undefined,
): void {
  if (mayRunSetup(request, configuredToken)) return;
  throw new ForbiddenException(
    'First-time setup can only be started from the server itself, or with the setup token (KAYAN_SETUP_TOKEN).',
  );
}
