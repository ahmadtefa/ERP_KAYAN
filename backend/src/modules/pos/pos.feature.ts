import type { Type } from '@nestjs/common';

/// Point of sale ships on. The till screen is part of the office menu, so the
/// routes behind it have to exist: a menu item that answers 404 is worse than a
/// route nobody opened. An installation that wants KAYAN without the till says
/// `POS_ENABLED=false`, and then no /pos route exists and nothing runs.
export function isPosEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const flag = String(env.POS_ENABLED ?? '').trim().toLowerCase();
  return !(flag === 'false' || flag === '0' || flag === 'off' || flag === 'no');
}

export function posModules(env: NodeJS.ProcessEnv = process.env): Type<unknown>[] {
  if (!isPosEnabled(env)) return [];
  // Required lazily so an install with the add-on off never even loads it.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return [(require('./pos.module') as typeof import('./pos.module')).PosModule];
}
