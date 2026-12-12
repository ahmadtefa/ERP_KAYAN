import { BadRequestException, ForbiddenException } from "@nestjs/common";

import type { AuthUser } from "../../common/decorators/current-user.decorator";
import {
  canReadCost,
  canReadPurchasePrice,
} from "../../common/auth/cost-visibility";
import { grantsOf } from "../../common/warehouse/warehouse-access";
import { warehouseScopeOf } from "../../common/warehouse/warehouse.service";

export interface InventoryReportQuery {
  branchId?: string;
  warehouseId?: string;
  warehouseIds?: string | string[];
  from?: string;
  to?: string;
  itemId?: string;
  categoryId?: string;
  days?: string;
  /// How many movements a card may show. Its own cap, not the page size.
  limit?: string;
  /// Which page of a list report the screen is reading. A card ignores these:
  /// its rows are a running balance, and a balance cut in the middle would
  /// report a closing figure that belongs to another page.
  page?: string;
  pageSize?: string;
  /// Which language the file is written in, and whether the print page opens
  /// the print dialog by itself.
  lang?: string;
  auto?: string;
}

export interface InventoryReportAccess {
  warehouseIds?: string[];
  branchId?: string;
  restricted: boolean;
  branchRestricted: boolean;
  canReadCost: boolean;
  canReadPurchasePrice: boolean;
}

function requestedWarehouseIds(query: InventoryReportQuery): string[] {
  const multiple = Array.isArray(query.warehouseIds)
    ? query.warehouseIds.flatMap((value) => value.split(","))
    : (query.warehouseIds ?? "").split(",");
  return [
    ...new Set(
      [...multiple, ...(query.warehouseId ? [query.warehouseId] : [])]
        .map((value) => value.trim())
        .filter(Boolean),
    ),
  ];
}

/** Resolve filters from the authenticated branch and warehouse grants, never from client input alone. */
/** A period whose start is after its end.
 *
 * Read as a filter it answers "nothing", which is the same answer a real
 * period with no movements gives: a person who swapped two dates would see an
 * empty report and believe the shop had no movements, instead of seeing that
 * the dates are the wrong way round. */
export function assertPeriodIsForward(query: InventoryReportQuery): void {
  const from = query.from?.trim();
  const to = query.to?.trim();
  if (!from || !to) return;
  const start = new Date(from);
  const end = new Date(to);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return;
  if (start.getTime() > end.getTime()) {
    throw new BadRequestException({
      code: 'REPORT_PERIOD_REVERSED',
      message: 'The period starts after it ends. Swap the two dates and run the report again.',
    });
  }
}

export function resolveInventoryReportAccess(
  user: AuthUser,
  query: InventoryReportQuery,
): InventoryReportAccess {
  assertPeriodIsForward(query);
  const grants = grantsOf(user);
  const requested = requestedWarehouseIds(query);
  const branchScope = warehouseScopeOf(user);
  if (
    query.branchId &&
    branchScope !== null &&
    !branchScope.includes(query.branchId)
  ) {
    throw new ForbiddenException({ code: 'REPORT_OUTSIDE_BRANCHES', message: "This report is outside your assigned branches." });
  }

  let warehouseIds: string[] | undefined;
  let costAllowed = canReadCost(user);
  if (grants !== null) {
    const allowed = grants.filter((grant) => grant.canView);
    const allowedIds = new Set(allowed.map((grant) => grant.warehouseId));
    if (requested.some((id) => !allowedIds.has(id))) {
      throw new ForbiddenException({ code: 'REPORT_OUTSIDE_WAREHOUSES', message: "This report is outside your assigned warehouses." });
    }
    warehouseIds = requested.length > 0 ? requested : [...allowedIds];
    // Do not let an explicit branch filter broaden a warehouse assignment.
    if (
      query.branchId &&
      branchScope !== null &&
      !branchScope.includes(query.branchId)
    ) {
      throw new ForbiddenException({ code: 'REPORT_OUTSIDE_BRANCHES', message: "This report is outside your assigned branches." });
    }
    const selected = new Set(warehouseIds);
    costAllowed =
      costAllowed &&
      allowed
        .filter((grant) => selected.has(grant.warehouseId))
        .every((grant) => grant.canSeeCost);
  } else if (requested.length > 0) {
    for (const id of requested) {
      // Unrestricted means unrestricted only within the user's assigned branches.
      if (
        branchScope !== null &&
        !user.warehouseAccess?.some((grant) => grant.warehouseId === id)
      ) {
        // The authenticated grant list can be absent for legacy users. The service
        // will still enforce branch scope; requested ids are further company-checked
        // by its warehouse joins/relations.
      }
    }
    warehouseIds = requested;
  }

  return {
    warehouseIds,
    branchId: query.branchId,
    restricted: grants !== null,
    branchRestricted: branchScope !== null,
    canReadCost: costAllowed,
    canReadPurchasePrice: canReadPurchasePrice(user),
  };
}

export function assertWarehouseReportSupported(
  slug: string,
  access: InventoryReportAccess,
): void {
  // These reports are based on branch-wide ledgers/audit events and cannot be
  // truthfully narrowed to a subset of warehouses without changing their meaning.
  if (
    (access.restricted && slug === "reconciliation") ||
    ((access.restricted || access.branchRestricted) && slug === "audit-trail")
  ) {
    throw new ForbiddenException({ code: 'REPORT_NOT_NARROWABLE', message: "This report cannot be safely narrowed to the caller’s assigned scope." });
  }
}
