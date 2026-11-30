import { posix } from 'node:path';

import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';

import type { AuthUser } from '../decorators/current-user.decorator';
import { PrismaService } from '../prisma/prisma.service';
import { routePathOf } from '../guards/branch-write.guard';

export const EDITION_MODES = ['FULL', 'WAREHOUSE_ONLY'] as const;
export type EditionMode = (typeof EDITION_MODES)[number];

/**
 * Route prefixes that stay open when a company runs the warehouse-only
 * edition. This is an allow-list on purpose: a module added later is closed
 * until somebody decides it belongs to a warehouse, instead of being open by
 * accident.
 *
 * Open: sign-in and session, health, first-run setup, the licence, backups,
 * everything under /inventory and /serials, suppliers (stock comes in from
 * them), the unit/currency tables, administration (users, roles, audit),
 * company profile, notifications and the company settings (that is where the
 * switch lives).
 *
 * Closed: sales, purchases, returns, accounting, cash, cheques, payroll,
 * installments, commissions, contracts, withholding, fixed assets, customers,
 * the dashboard and cross-module reports and search.
 */
const OPEN_PREFIXES = [
  '/auth',
  '/health',
  '/setup',
  '/license',
  '/backup',
  '/inventory',
  '/serials',
  '/parties/suppliers',
  '/currencies',
  '/admin',
  '/company',
  '/companies',
  '/profile',
  '/notifications',
  '/master-data-backups',
  '/accounting/settings',
] as const;

/** Spreadsheet and print exports that are about stock only. */
const OPEN_EXPORT_DOCUMENTS = new Set(['stock-voucher']);
const OPEN_EXPORT_LISTS = new Set([
  'items',
  'stock',
  'stock-ledger',
  'suppliers',
  'users',
  'roles',
  'audit-trail',
]);
const OPEN_IMPORT_KINDS = new Set(['items', 'suppliers']);

function under(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`);
}

/** The path without the /api/v1 prefix, decoded the way the router sees it. */
export function apiPathOf(rawUrl: string): string {
  // Dot segments are resolved so that /inventory/../sales cannot pass for an inventory path.
  const path = posix.normalize(routePathOf(rawUrl)).replace(/^\/api\/v1(?=\/|$)/, '');
  return (path === '' ? '/' : path).replace(/\/+$/, '') || '/';
}

/** True when a warehouse-only company may call this path. */
export function warehouseOnlyAllows(path: string): boolean {
  const lower = path.toLowerCase();
  if (under(lower, '/exports')) {
    const parts = lower.split('/').filter(Boolean); // exports, kind, slug, ...
    if (parts[1] === 'capabilities') return true;
    if (parts[1] === 'documents') return OPEN_EXPORT_DOCUMENTS.has(parts[2] ?? '');
    if (parts[1] === 'lists') {
      return parts[2] === undefined || OPEN_EXPORT_LISTS.has(parts[2]);
    }
    return false;
  }
  if (under(lower, '/import')) {
    const parts = lower.split('/').filter(Boolean); // import, [templates], kind
    const kind = parts[1] === 'templates' ? parts[2] : parts[1];
    return kind !== undefined && OPEN_IMPORT_KINDS.has(kind);
  }
  // /accounting/settings is open, the rest of /accounting is not.
  return OPEN_PREFIXES.some((prefix) => under(lower, prefix));
}

/// Reads and caches the company's edition. The cache is short because the
/// guard runs on every request; a change made through the settings screen
/// clears it at once in this process, and other workers see it within the TTL.
@Injectable()
export class EditionModeService {
  private static readonly TTL_MS = 5000;
  private readonly cache = new Map<string, { mode: EditionMode; until: number }>();

  constructor(private readonly prisma: PrismaService) {}

  async modeOf(companyId: string): Promise<EditionMode> {
    const hit = this.cache.get(companyId);
    if (hit && hit.until > Date.now()) return hit.mode;
    const row = await this.prisma.companySetting.findUnique({
      where: { companyId },
      select: { editionMode: true },
    });
    const mode: EditionMode =
      row?.editionMode === 'WAREHOUSE_ONLY' ? 'WAREHOUSE_ONLY' : 'FULL';
    this.cache.set(companyId, { mode, until: Date.now() + EditionModeService.TTL_MS });
    return mode;
  }

  forget(companyId?: string): void {
    if (companyId) this.cache.delete(companyId);
    else this.cache.clear();
  }
}

/// Closes every route a warehouse-only company does not use. This is the
/// server-side rule; hiding the menu in the app is only a courtesy.
@Injectable()
export class EditionGuard implements CanActivate {
  constructor(private readonly edition: EditionModeService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<{
      originalUrl?: string;
      url: string;
      user?: AuthUser;
    }>();
    const companyId = request.user?.companyId;
    // No signed-in company (public routes such as sign-in and health): nothing
    // to decide here, authentication has already made its own decision.
    if (!companyId) return true;
    const path = apiPathOf(request.originalUrl ?? request.url);
    if (warehouseOnlyAllows(path)) return true;
    if ((await this.edition.modeOf(companyId)) !== 'WAREHOUSE_ONLY') return true;
    throw new ForbiddenException({
      code: 'EDITION_MODULE_DISABLED',
      message:
        'This part of the program is not part of the warehouse-only edition. An administrator can switch the company back to the full edition in the company settings.',
    });
  }
}
