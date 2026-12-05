import type { Type } from '@nestjs/common';

/// Point of sale is an add-on. A KAYAN-only install must behave exactly as it
/// did before the till existed, so the module (its routes, its service, its
/// notification jobs) is only loaded when the installation turns it on with
/// `POS_ENABLED=true`. Off is the default: no /pos route exists, nothing runs.
export function isPosEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return String(env.POS_ENABLED ?? '').trim().toLowerCase() === 'true';
}

export function posModules(env: NodeJS.ProcessEnv = process.env): Type<unknown>[] {
  if (!isPosEnabled(env)) return [];
  // Required lazily so an install with the add-on off never even loads it.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return [(require('./pos.module') as typeof import('./pos.module')).PosModule];
}
