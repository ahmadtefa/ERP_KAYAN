import { ForbiddenException } from "@nestjs/common";

import { AuthUser } from "../../common/decorators/current-user.decorator";
import { InventoryAnalysisController } from "./inventory-analysis.controller";
import { PERMISSIONS } from "../../../prisma/permissions";
import { seededRoles } from "../../../prisma/role-catalogue";

/** What the seeded role really holds after prefix expansion, so these
 * tests exercise the shipped role and not a hand-written guess at it. */
const rolePermissions = (code: string): string[] => {
  const role = seededRoles(PERMISSIONS.map(([name]) => name)).find(
    (entry) => entry.code === code,
  );
  if (!role) throw new Error(`Unknown seeded role ${code}`);
  return role.permissions;
};


const whA = "warehouse-a";
const whB = "warehouse-b";
const whC = "warehouse-c";
const branch = "branch-1";
const branchOther = "branch-2";
const reportPermissions = ["inventory.reports.item-card.read", "inventory.reports.item-movement.read", "inventory.reports.balance-by-warehouse.read", "inventory.reports.balance-by-branch.read", "inventory.reports.valuation-by-warehouse.read", "inventory.reports.below-minimum.read", "inventory.reports.above-maximum.read", "inventory.reports.slow-moving.read", "inventory.reports.dead-stock.read", "inventory.reports.zero-stock.read", "inventory.reports.lots.read", "inventory.reports.expiring.read", "inventory.reports.expired.read", "inventory.reports.value-at-risk.read", "inventory.reports.write-offs.read", "inventory.reports.transfers.read", "inventory.reports.count-variances.read", "inventory.reports.cost-by-warehouse.read", "inventory.reports.reconciliation.read", "inventory.reports.audit-trail.read"];
const grant = (warehouseId: string, canSeeCost = false, canView = true) => ({
  warehouseId,
  canView,
  canReceive: false,
  canIssue: false,
  canTransfer: false,
  canCount: false,
  canApprove: false,
  canSeeCost,
});

describe("inventory report grants", () => {
  const service = {
    catalogue: jest.fn(() => ({
      reports: [
        { slug: "item-movement" },
        { slug: "reconciliation" },
        { slug: "audit-trail" },
      ],
    })),
    run: jest.fn(async () => ({
      slug: "valuation-by-warehouse",
      opening: { quantity: "4.0000", value: "25.0000" },
      rows: [
        {
          warehouseCode: "MAIN",
          quantity: "4.0000",
          unitCost: "6.2500",
          averageCost: "6.2500",
          value: "25.0000",
          purchasePrice: "2.0000",
        },
      ],
      totals: { value: "25.0000" },
    })),
  };
  (service as Record<string, unknown>).runAll = (service as unknown as { run: unknown }).run;  const controller = new InventoryAnalysisController(service as never);
  const user = (
    warehouseAccess: ReturnType<typeof grant>[] | undefined = [grant(whA)],
    overrides: Partial<AuthUser> = {},
  ): AuthUser => ({
    companyId: "company-1",
    userId: "user-1",
    username: "manager",
    branchId: branch,
    branchIds: [branch],
    isSuperAdmin: false,
    permissions: ["inventory.stock.read", ...reportPermissions],
    warehouseAccess,
    ...overrides,
  });
  beforeEach(() => jest.clearAllMocks());

  it("hides the money figures inside audit-trail details from a reader without cost permission", async () => {
    service.run.mockResolvedValueOnce({
      slug: "audit-trail",
      rows: [
        {
          at: "2026-12-01T00:00:00.000Z",
          user: "keeper",
          action: "POST",
          entity: "stock_documents",
          entityId: "doc-1",
          details: { documentNumber: "RCV-1", kind: "RECEIPT", valueChange: "150.0000", openingUnitCost: "10.0000", unitCost: "15.0000" },
        },
      ],
      rowCount: 1,
    } as never);
    const report = (await controller.run(
      // No warehouse rows and a company-wide role: the only shape this
      // branch-wide report allows at all (see REPORT_NOT_NARROWABLE).
      user([], { branchId: null, branchIds: [], roles: ["ADMIN"] }),
      "audit-trail",
      {},
    )) as {
      rows: Array<{ details: unknown }>;
    };
    expect(report.rows[0].details).toEqual({ documentNumber: "RCV-1", kind: "RECEIPT" });
  });

  it("requires the independent permission for each inventory report", async () => {
    expect(() => controller.run(user(undefined, { permissions: ["inventory.stock.read"] }), "item-movement", {})).toThrow(ForbiddenException);
    await controller.run(user(undefined, { permissions: ["inventory.reports.item-movement.read"] }), "item-movement", {});
    expect(service.run).toHaveBeenCalledTimes(1);
  });

  it("allows one warehouse and automatically constrains every report to that grant", async () => {
    await controller.run(user(), "item-movement", {});
    expect(service.run).toHaveBeenCalledWith(
      "item-movement",
      "company-1",
      expect.objectContaining({ warehouseIds: [whA] }),
      [branch],
    );
  });

  it("allows a manager to report across multiple assigned warehouses, but no others", async () => {
    await controller.run(user([grant(whA), grant(whB)]), "item-movement", {});
    expect(service.run).toHaveBeenCalledWith(
      "item-movement",
      "company-1",
      expect.objectContaining({ warehouseIds: [whA, whB] }),
      [branch],
    );
    expect(() =>
      controller.run(user([grant(whA), grant(whB)]), "item-movement", {
        warehouseIds: `${whA},${whC}`,
      }),
    ).toThrow(ForbiddenException);
    expect(service.run).toHaveBeenCalledTimes(1);
  });

  it("supports all warehouses assigned to the user without requiring an arbitrary single selection", async () => {
    await controller.run(
      user([grant(whA), grant(whB), grant(whC)]),
      "balance-by-warehouse",
      {},
    );
    expect(service.run).toHaveBeenCalledWith(
      "balance-by-warehouse",
      "company-1",
      expect.objectContaining({ warehouseIds: [whA, whB, whC] }),
      [branch],
    );
  });

  it("rejects an explicitly selected warehouse outside the grant and never queries the report service", async () => {
    expect(() =>
      controller.run(user(), "item-movement", { warehouseId: whB }),
    ).toThrow(ForbiddenException);
    expect(service.run).not.toHaveBeenCalled();
  });

  it("constrains requested branches and rejects a branch outside the account assignment", async () => {
    await controller.run(user(undefined), "item-movement", {
      branchId: branch,
    });
    expect(service.run).toHaveBeenCalledWith(
      "item-movement",
      "company-1",
      expect.anything(),
      [branch],
    );
    expect(() =>
      controller.run(user(undefined), "item-movement", {
        branchId: branchOther,
      }),
    ).toThrow(ForbiddenException);
  });

  it("redacts costs without hiding quantities and movements", async () => {
    const report = (await controller.run(
      user(),
      "valuation-by-warehouse",
      {},
    )) as {
      rows: Array<Record<string, unknown>>;
      opening: Record<string, unknown>;
      totals: Record<string, unknown>;
    };
    expect(report.rows[0]).toEqual({
      warehouseCode: "MAIN",
      quantity: "4.0000",
    });
    expect(report.opening).toEqual({ quantity: "4.0000" });
    expect(report.totals).toBeUndefined();
  });

  it("requires both the global cost permission and each selected warehouse cost grant", async () => {
    const withBoth = user([grant(whA, true)], {
      permissions: ["inventory.stock.read", "inventory.cost.read", ...reportPermissions],
    });
    const report = (await controller.run(
      withBoth,
      "valuation-by-warehouse",
      {},
    )) as {
      rows: Array<Record<string, unknown>>;
      totals: Record<string, unknown>;
    };
    expect(report.rows[0].unitCost).toBe("6.2500");
    expect(report.totals).toBeUndefined();
    const mixed = user([grant(whA, true), grant(whB, false)], {
      permissions: ["inventory.stock.read", "inventory.cost.read", ...reportPermissions],
    });
    const safe = (await controller.run(
      mixed,
      "valuation-by-warehouse",
      {},
    )) as { rows: Array<Record<string, unknown>> };
    expect(safe.rows[0].value).toBeUndefined();
  });

  it("does not grant quantity reports the separate purchase-price permission", async () => {
    const report = (await controller.run(
      user(undefined),
      "item-movement",
      {},
    )) as { rows: Array<Record<string, unknown>> };
    expect(report.rows[0].purchasePrice).toBeUndefined();
    expect(() =>
      controller.run(
        user(undefined, { permissions: ["inventory.export"] }),
        "item-movement",
        {},
      ),
    ).toThrow(ForbiddenException);
  });

  it("exports the same scoped, cost-redacted payload as the report API", async () => {
    const response = { setHeader: jest.fn(), send: jest.fn() };
    const exportUser = user(undefined, {
      permissions: ["inventory.stock.read", "inventory.export", ...reportPermissions],
    });
    await controller.exportCsv(
      exportUser,
      "item-movement",
      { warehouseIds: whA },
      response as never,
    );
    expect(service.run).toHaveBeenCalledWith(
      "item-movement",
      "company-1",
      expect.objectContaining({ warehouseIds: [whA] }),
      [branch],
    );
    expect(response.send).toHaveBeenCalledWith(
      expect.not.stringContaining("6.2500"),
    );
  });

  it("hides branch-wide reconciliation and cross-entity audit reports from warehouse-restricted users", async () => {
    expect(controller.catalogue(user()).reports.map((row) => row.slug)).toEqual(
      ["item-movement"],
    );
    expect(() => controller.run(user(), "reconciliation", {})).toThrow(
      ForbiddenException,
    );
    expect(() => controller.run(user(), "audit-trail", {})).toThrow(
      ForbiddenException,
    );
  });

  it("shows a storekeeper quantities and locations but no cost or price column", async () => {
    // STOREKEEPER holds inventory.reports.* and inventory.export, and neither
    // inventory.cost.read nor a price grant. Every money column must be gone
    // from the payload itself, not zeroed or nulled.
    const storekeeper = user([grant(whA)], {
      permissions: rolePermissions("STOREKEEPER"),
    });
    const report = (await controller.run(
      storekeeper,
      "valuation-by-warehouse",
      {},
    )) as {
      rows: Array<Record<string, unknown>>;
      opening: Record<string, unknown>;
      totals?: Record<string, unknown>;
    };
    expect(report.rows[0]).toEqual({
      warehouseCode: "MAIN",
      quantity: "4.0000",
    });
    expect(report.opening).toEqual({ quantity: "4.0000" });
    expect(report.totals).toBeUndefined();
    expect(JSON.stringify(report)).not.toContain("25.0000");
    expect(JSON.stringify(report)).not.toContain("6.2500");
  });

  it("shows a stock auditor counts without cost, and denies export", async () => {
    const auditor = user([grant(whA)], {
      permissions: rolePermissions("STOCK_AUDITOR"),
    });
    const report = (await controller.run(
      auditor,
      "count-variances",
      {},
    )) as { rows: Array<Record<string, unknown>> };
    expect(report.rows[0]).toHaveProperty("quantity");
    expect(report.rows[0]).not.toHaveProperty("unitCost");
    expect(report.rows[0]).not.toHaveProperty("varianceValue");
    expect(report.rows[0]).not.toHaveProperty("value");

    // Knowing the numbers is not permission to take them out of the system.
    await expect(
      controller.exportCsv(
        auditor,
        "count-variances",
        {},
        { setHeader: jest.fn(), send: jest.fn() } as never,
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it("requires inventory.export by name, independently of the report permission", async () => {
    const response = { setHeader: jest.fn(), send: jest.fn() };
    const reportsOnly = user(undefined, {
      permissions: ["inventory.stock.read", ...reportPermissions],
    });
    await expect(
      controller.exportCsv(reportsOnly, "item-movement", {}, response as never),
    ).rejects.toThrow(ForbiddenException);
    expect(service.run).not.toHaveBeenCalled();

    // The storekeeper role really does carry inventory.export; the denial above
    // is the missing permission and not a broken report permission.
    expect(rolePermissions("STOREKEEPER")).toContain("inventory.export");
    await controller.exportCsv(
      user(undefined, { permissions: rolePermissions("STOREKEEPER") }),
      "item-movement",
      {},
      response as never,
    );
    expect(response.send).toHaveBeenCalled();
  });

  it("pins the role facts these tests rely on, so a wrong catalogue cannot agree with itself", () => {
    // These tests build their actors from the seeded roles. That is the right
    // source for "what a storekeeper really holds", but it means a catalogue
    // edit silently moves the expectations with it. The facts the tests lean on
    // are written out here by name: if one of them changes, this fails and says
    // which, instead of the behaviour tests quietly following the catalogue.
    const storekeeper = rolePermissions("STOREKEEPER");
    expect(storekeeper).toContain("inventory.reports.item-movement.read");
    expect(storekeeper).toContain("inventory.export");
    expect(storekeeper).not.toContain("inventory.cost.read");
    expect(storekeeper).not.toContain("purchases.price.read");
    expect(storekeeper).not.toContain("sales.price.read");

    const auditor = rolePermissions("STOCK_AUDITOR");
    expect(auditor).toContain("inventory.reports.count-variances.read");
    expect(auditor).not.toContain("inventory.export");
    expect(auditor).not.toContain("inventory.cost.read");
  });
});

describe("the CSV export file itself", () => {
  it("keeps every column any row carries, and quotes cells a spreadsheet would read as a formula", async () => {
    const csvService = {
      catalogue: jest.fn(() => ({ reports: [{ slug: "item-movement" }] })),
      run: jest.fn(async () => ({
        slug: "item-movement",
        rows: [
          { warehouseCode: "MAIN", note: "=1+1" },
          { warehouseCode: "W2", extra: "-2", at: "@sum", plus: "+1" },
        ],
      })),
    };
    (csvService as Record<string, unknown>).runAll = (csvService as unknown as { run: unknown }).run;
    const csvController = new InventoryAnalysisController(csvService as never);
    const csvUser: AuthUser = {
      companyId: "company-1",
      userId: "user-1",
      username: "manager",
      branchId: "branch-1",
      branchIds: ["branch-1"],
      isSuperAdmin: false,
      permissions: ["inventory.stock.read", "inventory.export", "inventory.reports.item-movement.read"],
      warehouseAccess: [],
    } as AuthUser;
    const response = { setHeader: jest.fn(), send: jest.fn() };

    await csvController.exportCsv(csvUser, "item-movement", {}, response as never);

    const sent = response.send.mock.calls[0][0] as string;
    // The BOM opens the file so Excel reads the Arabic.
    expect(sent.charCodeAt(0)).toBe(0xfeff);
    const [header, first] = sent.slice(1).split("\r\n");
    // The second row's extra columns are not dropped with the first row's keys.
    // The file is read by the shop: a known column carries its Arabic heading,
    // and a key with no heading keeps its own name.
    expect(header).toBe("كود المخزن,note,extra,التاريخ والوقت,plus");
    expect(first).toContain("'=1+1");
    expect(sent).toContain("'-2");
    expect(sent).toContain("'@sum");
    expect(sent).toContain("'+1");
  });
});
