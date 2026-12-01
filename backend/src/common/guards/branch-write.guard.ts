import { CanActivate, ExecutionContext, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';

import { Prisma } from '@prisma/client';

import { branchReadScope } from '../auth/branch-read-scope';
import type { AuthUser } from '../decorators/current-user.decorator';
import { PrismaService } from '../prisma/prisma.service';

/// Documents that belong to one branch, by the route prefix that addresses
/// them by id. A change (post, reverse, cancel, edit, delete ...) to one of
/// them must come from someone assigned to that branch.
const BRANCH_OWNED: Array<{ prefix: RegExp; model: string }> = [
  { prefix: /^\/api\/v1\/sales\/invoices\/([0-9a-f-]{36})(\/|$)/i, model: 'salesInvoice' },
  { prefix: /^\/api\/v1\/purchases\/invoices\/([0-9a-f-]{36})(\/|$)/i, model: 'purchaseInvoice' },
  { prefix: /^\/api\/v1\/accounting\/journal-entries\/([0-9a-f-]{36})(\/|$)/i, model: 'journalEntry' },
  { prefix: /^\/api\/v1\/sales\/orders\/([0-9a-f-]{36})(\/|$)/i, model: 'salesOrder' },
  { prefix: /^\/api\/v1\/purchases\/orders\/([0-9a-f-]{36})(\/|$)/i, model: 'purchaseOrder' },
  { prefix: /^\/api\/v1\/sales\/quotations\/([0-9a-f-]{36})(\/|$)/i, model: 'quotation' },
  { prefix: /^\/api\/v1\/cash\/vouchers\/([0-9a-f-]{36})(\/|$)/i, model: 'cashVoucher' },
  { prefix: /^\/api\/v1\/cash\/transfers\/([0-9a-f-]{36})(\/|$)/i, model: 'cashTransfer' },
  { prefix: /^\/api\/v1\/fixed-assets\/([0-9a-f-]{36})(\/|$)/i, model: 'fixedAsset' },
  { prefix: /^\/api\/v1\/returns\/sales\/([0-9a-f-]{36})(\/|$)/i, model: 'salesInvoice' },
  { prefix: /^\/api\/v1\/returns\/purchases\/([0-9a-f-]{36})(\/|$)/i, model: 'purchaseInvoice' },
  { prefix: /^\/api\/v1\/inventory\/stock-documents\/(?:vouchers\/)?([0-9a-f-]{36})(\/|$)/i, model: 'stockDocument' },
  { prefix: /^\/api\/v1\/cash\/accounts\/([0-9a-f-]{36})(\/|$)/i, model: 'cashAccount' },
];

/**
 * The path as the router sees it. Express decodes percent-escapes and ignores repeated slashes before it
 * matches a route, so an id written as %61bc... or a path with // still reaches the handler. The patterns
 * above must see the same text, otherwise such a request would skip the branch check. A path that cannot be
 * decoded is refused outright.
 */
export function routePathOf(rawUrl: string): string {
  const raw = rawUrl.split('?')[0].split('#')[0];
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    throw new NotFoundException({ code: 'BRANCH_WRITE_CAN_ACTIVATE_E004', message: 'Not found' });
  }
  return decoded.replace(/\/{2,}/g, '/');
}

/**
 * Owner policy: a branch employee works on their own branch only. Reads are
 * filtered in the services; this guard covers every state-changing request
 * that names a branch document by id. Super administrators and accounts with
 * no branch assignment are company-wide and pass.
 */
@Injectable()
export class BranchWriteGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<{
      method: string;
      originalUrl?: string;
      url: string;
      user?: AuthUser;
      body?: unknown;
    }>();
    const method = request.method.toUpperCase();
    if (['HEAD', 'OPTIONS'].includes(method)) return true;
    const user = request.user;
    if (!user) return true;
    const scope = branchReadScope(user);
    if (scope === null) return true;
    // Reading one stock document by id is branch-confined too (lists already
    // are); other reads are filtered inside their services.
    if (method === 'GET' && !/\/inventory\/stock-documents\//.test(routePathOf(request.originalUrl ?? request.url))) return true;

    // Creating stock documents: the branch and warehouses named in the body
    // must be inside the caller's scope.
    if (method === 'POST' && /\/inventory\/stock-documents\/?(vouchers\/?)?$/.test(routePathOf(request.originalUrl ?? request.url))) {
      const body = (request.body ?? {}) as Record<string, unknown>;
      for (const key of ['branchId', 'toBranchId', 'fromBranchId']) {
        const v = body[key];
        if (typeof v === 'string' && v && !scope.includes(v)) throw new ForbiddenException({ code: 'BRANCH_OUTSIDE_ASSIGNMENT', message: 'This branch is outside your assignment.' });
      }
      for (const key of ['toWarehouseId', 'fromWarehouseId', 'warehouseId']) {
        const v = body[key];
        if (typeof v !== 'string' || !v) continue;
        const wh = await (this.prisma as unknown as { warehouse: { findFirst(a: unknown): Promise<{ branchId: string } | null> } })
          .warehouse.findFirst({ where: { id: v, companyId: user.companyId }, select: { branchId: true } });
        if (wh && !scope.includes(wh.branchId)) throw new ForbiddenException({ code: 'WAREHOUSE_OUTSIDE_ASSIGNMENT', message: 'This warehouse is outside your assignment.' });
      }
      return true;
    }

    const path = routePathOf(request.originalUrl ?? request.url);
    for (const { prefix, model } of BRANCH_OWNED) {
      const match = prefix.exec(path);
      if (!match) continue;
      const delegate = (this.prisma as unknown as Record<string, {
        findFirst(args: unknown): Promise<{ branchId: string | null; fromBranchId?: string | null } | null>;
      }>)[model];
      const row = await delegate.findFirst({
        where: { id: match[1], companyId: user.companyId },
        // A transfer document draws stock from its source branch, so the
        // writer must be assigned to both ends, not only to the receiving
        // branch stored on the row. Only stock documents carry fromBranchId.
        select: model === 'stockDocument'
          ? { branchId: true, fromBranchId: true }
          : { branchId: true },
      });
      // Unknown ids fall through to the route's own 404. A document with no
      // branch is company-level and is not made writable to branch staff.
      if (row && (row.branchId === null || !scope.includes(row.branchId))) {
        throw new NotFoundException({ code: 'BRANCH_WRITE_CAN_ACTIVATE_E004', message: 'Not found' });
      }
      if (row?.fromBranchId && !scope.includes(row.fromBranchId)) {
        throw new NotFoundException({ code: 'BRANCH_WRITE_CAN_ACTIVATE_E004', message: 'Not found' });
      }
      return true;
    }
    // Cheques live in a raw-SQL table, so they are looked up directly.
    const cheque = /^\/api\/v1\/cheques\/([0-9a-f-]{36})(\/|$)/i.exec(path);
    if (cheque) {
      const rows = await (this.prisma as unknown as {
        $queryRaw(query: Prisma.Sql): Promise<Array<{ branchId: string | null }>>;
      }).$queryRaw(Prisma.sql`SELECT "branchId" FROM cheques WHERE id = ${cheque[1]}::uuid AND "companyId" = ${user.companyId}::uuid`);
      const row = rows[0];
      if (row && (row.branchId === null || !scope.includes(row.branchId))) {
        throw new NotFoundException({ code: 'BRANCH_WRITE_CAN_ACTIVATE_E004', message: 'Not found' });
      }
    }
    return true;
  }
}
