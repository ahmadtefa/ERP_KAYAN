import {
  Controller,
  ForbiddenException,
  Get,
  Param,
  Query,
  Res,
} from "@nestjs/common";
import type { Response } from "express";

import { AllowQueryToken } from "../../common/decorators/allow-query-token.decorator";
import {
  AuthUser,
  CurrentUser,
} from "../../common/decorators/current-user.decorator";
import { warehouseScopeOf } from "../../common/warehouse/warehouse.service";
import { redactPriceFields } from "../../common/auth/price-redaction";
import {
  mayReadCompanyAggregates,
  redactCompanyAggregates,
} from "../../common/auth/company-aggregate-visibility";
import {
  InventoryAnalysisService,
  ReportFilter,
} from "./inventory-analysis.service";
import {
  assertWarehouseReportSupported,
  resolveInventoryReportAccess,
  type InventoryReportQuery,
} from "./inventory-report-access";

/** Cost-named columns that only some inventory reports produce. They are
 * added to the shared cost set, which already covers unitCost, averageCost,
 * valuation and the stock-value family. */
const REPORT_COST_KEYS = [
  "totalCost",
  "value",
  "balanceValue",
  "varianceValue",
  "valueIn",
  "valueOut",
  "netValue",
  "ledgerValue",
  "difference",
  "estimatedOrderCost",
] as const;

/** Purchase-price columns in reports that predate the shared `estimatedOrderCost`
 * cost entry. Kept explicit so a purchase-price denial cannot silently widen. */
const REPORT_PURCHASE_PRICE_KEYS = ["purchasePrice", "estimatedOrderCost"] as const;

/** The Arabic heading for each column the inventory reports send. A key with no
 * entry keeps its own name rather than inventing one. */
const REPORT_HEADINGS_AR: Record<string, string> = {
  date: "التاريخ",
  reference: "المرجع",
  type: "نوع المستند",
  direction: "الاتجاه",
  warehouse: "المخزن",
  warehouseCode: "كود المخزن",
  warehouseName: "المخزن",
  warehouseNameAr: "المخزن",
  warehouseNameEn: "المخزن",
  batchNumber: "رقم الدفعة",
  quantity: "الكمية",
  quantityIn: "الكمية الداخلة",
  quantityOut: "الكمية الخارجة",
  balanceQuantity: "الرصيد الجاري",
  balanceValue: "قيمة الرصيد",
  unitCost: "تكلفة الوحدة",
  avgCost: "متوسط التكلفة",
  value: "القيمة",
  totalValue: "إجمالي القيمة",
  costEstimated: "تكلفة تقديرية",
  itemCode: "كود الصنف",
  itemName: "الصنف",
  itemNameAr: "اسم الصنف",
  itemNameEn: "اسم الصنف",
  itemCount: "عدد الأصناف",
  expiryDate: "تاريخ الانتهاء",
  status: "الحالة",
  kind: "المشكلة",
};

@Controller("inventory/reports")
export class InventoryAnalysisController {
  constructor(private readonly service: InventoryAnalysisService) {}

  @Get()
  catalogue(@CurrentUser() user: AuthUser) {
    const access = resolveInventoryReportAccess(user, {});
    const result = this.service.catalogue();
    return {
      ...result,
      reports: result.reports.filter((report) => {
        if (!this.hasReportPermission(user, report.slug)) return false;
        try {
          assertWarehouseReportSupported(report.slug, access);
          return true;
        } catch {
          return false;
        }
      }),
    };
  }

  @Get(":slug/export")
  @AllowQueryToken()
  async exportCsv(
    @CurrentUser() user: AuthUser,
    @Param("slug") slug: string,
    @Query() query: InventoryReportQuery,
    @Res() response: Response,
  ) {
    this.assertReportPermission(user, slug);
    if (!user.isSuperAdmin && !user.permissions.includes('inventory.export')) {
      throw new ForbiddenException({ code: 'INVENTORY_EXPORT_PERMISSION', message: 'Missing permission: inventory.export' });
    }
    const report = await this.runAll(user, slug, query);
    const rows =
      (report as { rows?: Array<Record<string, unknown>> }).rows ?? [];
    // The column list is every key any row carries, in first-seen order: a
    // first row missing a key used to drop that column from the whole file.
    const keys: string[] = [];
    for (const row of rows) {
      for (const key of Object.keys(row)) {
        if (!keys.includes(key)) keys.push(key);
      }
    }
    // The file is read by the shop, so its headings are the shop's words: a
    // column called quantityIn over Arabic figures is a file nobody can read.
    const header = keys.map((key) => REPORT_HEADINGS_AR[key] ?? key);
    const escape = (value: unknown) => {
      if (value === null || value === undefined) return "";
      let text =
        value instanceof Date
          ? value.toISOString().slice(0, 10)
          : String(value);
      // A cell a spreadsheet would read as a formula (=, +, -, @) or a field
      // break (tab, newline at the start) is data, not a command: quote it.
      if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
      return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    };
    const csv = [
      header.join(","),
      ...rows.map((row) => keys.map((key) => escape(row[key])).join(",")),
    ].join("\r\n");
    response.setHeader("Content-Type", "text/csv; charset=utf-8");
    response.setHeader(
      "Content-Disposition",
      `attachment; filename="kayan-${slug}-${new Date().toISOString().slice(0, 10)}.csv"`,
    );
    response.send(`\ufeff${csv}`);
    return undefined;
  }

  @Get(":slug")
  run(
    @CurrentUser() user: AuthUser,
    @Param("slug") slug: string,
    @Query() query: InventoryReportQuery,
  ) {
    const { filter, scope, access } = this.scopeOf(user, slug, query);
    // The API always names a page. A report that sends every item makes the
    // screen build every row at once, and the shop has thousands of them.
    filter.page = Number(query.page ?? 1) || 1;
    filter.pageSize = Number(query.pageSize ?? 50) || 50;
    return this.answer(user, slug, filter, scope, access, false);
  }

  /// The same report with no page cut, for the CSV file: an export that wrote
  /// only the rows on screen would be a smaller report than the one asked for.
  private runAll(user: AuthUser, slug: string, query: InventoryReportQuery) {
    const { filter, scope, access } = this.scopeOf(user, slug, query);
    return this.answer(user, slug, filter, scope, access, true);
  }

  private scopeOf(user: AuthUser, slug: string, query: InventoryReportQuery) {
    this.assertReportPermission(user, slug);
    const access = resolveInventoryReportAccess(user, query);
    assertWarehouseReportSupported(slug, access);
    const filter: ReportFilter = {
      from: query.from as string | undefined,
      to: query.to as string | undefined,
      warehouseId:
        access.warehouseIds?.length === 1 ? access.warehouseIds[0] : undefined,
      warehouseIds: access.warehouseIds,
      branchId: access.branchId,
      itemId: query.itemId as string | undefined,
      categoryId: query.categoryId as string | undefined,
      days: query.days ? Number(query.days as string) : undefined,
      limit: query.limit ? Number(query.limit as string) : undefined,
    };
    if (query.warehouseId && access.warehouseIds?.length === 0) {
      throw new ForbiddenException({ code: 'REPORT_OUTSIDE_WAREHOUSES', message: "This report is outside your assigned warehouses." });
    }

    const scope = access.branchId ? [access.branchId] : warehouseScopeOf(user);
    return { filter, scope, access };
  }

  private answer(
    user: AuthUser,
    slug: string,
    filter: ReportFilter,
    scope: ReturnType<typeof warehouseScopeOf>,
    access: ReturnType<typeof resolveInventoryReportAccess>,
    whole: boolean,
  ) {
    // Redaction makes the shape vary by permission, so the public return type
    // stays the service's report type rather than the narrowed redacted one.
    const answer = whole
      ? this.service.runAll(slug, user.companyId, filter, scope)
      : this.service.run(slug, user.companyId, filter, scope);
    return answer
      .then((report): unknown => {
        // The report figures are named per report, so the report-specific
        // names join the shared redaction sets instead of a second recursive
        // walk living here. One routine decides what leaves the API.
        const safe = redactPriceFields(
          report,
          {
            sale: false,
            purchase: access.canReadPurchasePrice,
            cost: access.canReadCost,
          },
          null,
          {
            costKeys: REPORT_COST_KEYS,
            purchaseKeys: REPORT_PURCHASE_PRICE_KEYS,
          },
        );
        return mayReadCompanyAggregates(user)
          ? safe
          : redactCompanyAggregates(safe);
      });
  }

  private hasReportPermission(user: AuthUser, slug: string): boolean {
    return user.isSuperAdmin || user.permissions.includes(`inventory.reports.${slug}.read`);
  }

  private assertReportPermission(user: AuthUser, slug: string): void {
    if (!this.hasReportPermission(user, slug)) {
      throw new ForbiddenException({ code: 'INVENTORY_REPORT_PERMISSION', message: `Missing permission: inventory.reports.${slug}.read` });
    }
  }
}
