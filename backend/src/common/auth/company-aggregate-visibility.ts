import { Injectable, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import { map, type Observable } from 'rxjs';

export interface AggregateVisibilityPrincipal {
  isSuperAdmin?: boolean;
  roles?: string[] | null;
  permissions?: string[] | null;
}

/** The permission that lets a person see company-wide totals on reports and lists. A role is only a bundle of
 * permissions: giving or taking this one is how an administrator decides who sees totals, for any role. */
export const COMPANY_TOTALS_PERMISSION = 'company.totals.read';

/** Who may receive cross-record aggregates (totals, counts, statistics): holders of the permission. */
export function mayReadCompanyAggregates(user: AggregateVisibilityPrincipal): boolean {
  return Boolean(user.isSuperAdmin) || (user.permissions ?? []).includes(COMPANY_TOTALS_PERMISSION);
}

/** Dashboard statistics follow the same permission as report totals; each section still needs its own
 * dashboard permission (see dashboard-permissions.ts). */
export function mayReadDashboardStatistics(user: AggregateVisibilityPrincipal): boolean {
  return mayReadCompanyAggregates(user) || Boolean(user.isSuperAdmin);
}

const AGGREGATE_KEYS = new Set([
  'totals', 'summary', 'statistics', 'aggregates', 'metrics',
  'grandtotal', 'overalltotal', 'hasdata', 'documentsinperiod',
]);
const ROOT_AGGREGATE_KEYS = new Set(['total', 'count', 'counts']);

/** Remove aggregate payloads without hiding the individual records a caller may read. */
export function redactCompanyAggregates<T>(value: T): T {
  function visit(current: unknown, root = false): unknown {
    if (Array.isArray(current)) return current.map((item) => visit(item));
    if (current === null || typeof current !== 'object' || current instanceof Date || Buffer.isBuffer(current)) {
      return current;
    }
    const prototype = Object.getPrototypeOf(current);
    if (prototype !== Object.prototype && prototype !== null) return current;
    const result: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(current)) {
      const normalized = key.toLowerCase();
      if (AGGREGATE_KEYS.has(normalized) || (root && ROOT_AGGREGATE_KEYS.has(normalized))) continue;
      result[key] = visit(child);
    }
    return result;
  }
  return visit(value, true) as T;
}

@Injectable()
export class CompanyAggregateVisibilityInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const user = context.switchToHttp().getRequest<{ user?: AggregateVisibilityPrincipal }>().user;
    if (!user || mayReadCompanyAggregates(user)) return next.handle();
    return next.handle().pipe(map((value) => redactCompanyAggregates(value)));
  }
}
