import { ForbiddenException } from "@nestjs/common";

import { AuthUser } from "../../common/decorators/current-user.decorator";
import { InventoryPrintController } from "./inventory-print.controller";
import { InventoryReportsService } from "./inventory-reports.service";

const branchId = "11111111-1111-4111-8111-111111111111";
const warehouseId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const hiddenWarehouseId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

describe("inventory report print scope", () => {
  const reports = {
    valuation: jest.fn(async () => ({
      rows: [
        {
          itemCode: "A",
          quantity: "3.0000",
          averageCost: "7.0000",
          value: "21.0000",
        },
      ],
      totals: { value: "21.0000" },
    })),
    slowMoving: jest.fn(async () => ({ rows: [], totals: {} })),
    reorder: jest.fn(async () => ({ rows: [], totals: {} })),
    stockTakeVariance: jest.fn(async () => ({ rows: [], totals: {} })),
  };
  const printSettings = {
    resolve: jest.fn(
      async (
        _companyId: string,
        _user: AuthUser,
        query: Record<string, string>,
      ) => ({
        showSalePrice: query.showSalePrice !== "false",
        showPurchasePrice: query.showPurchasePrice !== "false",
        showCost: query.showCost !== "false",
      }),
    ),
  };
  const documents = { findOne: jest.fn(async () => ({
    kind: 'RECEIPT', documentNumber: 'R-1', documentDate: '2026-01-01',
    toWarehouseId: warehouseId, lines: [],
  })) };
  // The printed count document reads the session behind the document to name
  // the items nobody counted, so the fake carries those two reads.
  const prisma = {
    stockDocument: {
      findFirst: jest.fn(async (): Promise<unknown> => ({ kind: 'RECEIPT', stockTakeSessionId: null })),
    },
    stockTakeLine: { findMany: jest.fn(async (): Promise<unknown[]> => []) },
  };
  const controller = new InventoryPrintController(
    reports as unknown as InventoryReportsService,
    documents as never,
    {} as never,
    printSettings as never,
    prisma as never,
  );
  const restrictedUser: AuthUser = {
    companyId: "company-1",
    userId: "user-1",
    username: "storekeeper",
    branchId,
    branchIds: [branchId],
    isSuperAdmin: false,
    permissions: ["inventory.stock.read", "inventory.cost.read", "inventory.reports.valuation-by-warehouse.read", "inventory.reports.print"],
    warehouseAccess: [
      {
        warehouseId,
        canView: true,
        canReceive: false,
        canIssue: false,
        canTransfer: false,
        canCount: false,
        canApprove: false,
        canSeeCost: false,
      },
    ],
  };
  const privateController = controller as unknown as {
    stockDocumentTableFor: (user: AuthUser, id: string, query: object) => Promise<unknown>;
    valuationFor: (
      user: AuthUser,
      query: { warehouseId?: string },
    ) => Promise<{
      columns: Array<{ key: string }>;
      rows: Array<Record<string, unknown>>;
      totals: unknown[];
    }>;
  };

  beforeEach(() => jest.clearAllMocks());

  it("filters the print source to assigned warehouses and omits costs when the warehouse grant denies cost", async () => {
    const table = await privateController.valuationFor(restrictedUser, {});
    expect(reports.valuation).toHaveBeenCalledWith(
      "company-1",
      { branchId, categoryId: undefined, warehouseIds: [warehouseId] },
      false,
    );
    expect(printSettings.resolve).toHaveBeenCalledWith(
      "company-1",
      restrictedUser,
      expect.objectContaining({ showCost: "false" }),
      "inventory-valuation",
    );
    expect(table.columns.map((column) => column.key)).not.toContain(
      "averageCost",
    );
    expect(table.rows[0]).toHaveProperty("quantity", "3.0000");
  });

  it("does not require valuation-report permissions to print an authorized stock document", async () => {
    const warehouseUser = { ...restrictedUser, permissions: ['inventory.stock.read'] };
    await expect(privateController.stockDocumentTableFor(warehouseUser, 'doc-1', {})).resolves.toBeDefined();
    expect(documents.findOne).toHaveBeenCalledWith('company-1', 'doc-1', false, undefined, [warehouseId], [branchId]);
  });

  it("prints the items nobody counted on a partial count's document", async () => {
    prisma.stockDocument.findFirst.mockResolvedValueOnce({ kind: 'COUNT', stockTakeSessionId: 'session-1' });
    prisma.stockTakeLine.findMany.mockResolvedValueOnce([
      { systemQuantity: { toFixed: () => '14.0000' }, item: { code: 'B-9', nameEn: 'Tea', nameAr: 'شاي', unit: 'علبة' } },
    ]);
    const table = (await privateController.stockDocumentTableFor(restrictedUser, 'doc-1', {})) as {
      sections?: Array<{ titleAr: string; columns: Array<{ key: string }>; rows: Array<Record<string, unknown>> }>;
    };
    expect(table.sections?.[0].titleAr).toBe('أصناف لم تُعدّ');
    // A document sheet already names its own count, so the block does not repeat it.
    expect(table.sections?.[0].columns.map((column) => column.key)).toEqual([
      'itemCode', 'itemName', 'unit', 'systemQuantity',
    ]);
    expect(table.sections?.[0].rows[0]).toMatchObject({ itemCode: 'B-9', systemQuantity: '14.0000' });
  });

  it("adds no block to a document that is not a count", async () => {
    const table = (await privateController.stockDocumentTableFor(restrictedUser, 'doc-1', {})) as { sections?: unknown };
    expect(table.sections ?? []).toEqual([]);
  });

  it("requires valuation permission and print permission independently", async () => {
    const slowOnly = { ...restrictedUser, permissions: ['inventory.reports.slow-moving.read', 'inventory.reports.print'] };
    const noPrint = { ...restrictedUser, permissions: ['inventory.reports.valuation-by-warehouse.read'] };
    await expect(privateController.valuationFor(slowOnly, {})).rejects.toThrow(ForbiddenException);
    await expect(privateController.valuationFor(noPrint, {})).rejects.toThrow(ForbiddenException);
    expect(reports.valuation).not.toHaveBeenCalled();
  });

  it("rejects a print request for an unassigned warehouse before reading report data", async () => {
    await expect(
      privateController.valuationFor(restrictedUser, {
        warehouseId: hiddenWarehouseId,
      }),
    ).rejects.toThrow(ForbiddenException);
    expect(reports.valuation).not.toHaveBeenCalled();
  });
});
