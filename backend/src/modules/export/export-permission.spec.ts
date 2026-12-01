import { ForbiddenException } from '@nestjs/common';
import { ExportController } from './export.controller';

describe('exporting a document', () => {
  const allowed = (user: { permissions: string[]; isSuperAdmin?: boolean }) =>
    (ExportController.prototype as unknown as {
      allowedExport(u: unknown, read: string, exp: string): void;
    }).allowedExport.call({}, user, 'sales.invoices.read', 'sales.invoices.export');

  it('is not opened by the read permission alone', () => {
    expect(() => allowed({ permissions: ['sales.invoices.read'] })).toThrow(ForbiddenException);
  });
  it('is opened by the export permission', () => {
    expect(() => allowed({ permissions: ['sales.invoices.export'] })).not.toThrow();
  });
});

describe('stock card export cost visibility', () => {
  const grant = (canSeeCost: boolean) => ({
    warehouseId: 'w1', canView: true, canReceive: false, canIssue: false,
    canTransfer: false, canCount: false, canApprove: false, canSeeCost,
  });
  const listVisibility = (user: unknown) =>
    (ExportController.prototype as unknown as {
      listVisibility(u: unknown, list: string, q: unknown): { showCost?: string | boolean };
    }).listVisibility.call(ExportController.prototype, user, 'stock-ledger', {});

  it('follows the warehouse grant cost flag, not the company-wide cost permission alone', () => {
    // Global cost.read, but the only warehouse grant is cost-blind: hidden.
    expect(listVisibility({ permissions: ['inventory.cost.read'], warehouseAccess: [grant(false)] }).showCost).toBe(false);
    // The grant allows cost: shown.
    expect(listVisibility({ permissions: ['inventory.cost.read'], warehouseAccess: [grant(true)] }).showCost).not.toBe(false);
    // No grants at all (unrestricted): the global permission decides.
    expect(listVisibility({ permissions: ['inventory.cost.read'], warehouseAccess: [] }).showCost).not.toBe(false);
    // Without the global permission the grant cannot open it.
    expect(listVisibility({ permissions: [], warehouseAccess: [grant(true)] }).showCost).toBe(false);
    // Another list is untouched by the grant rule.
    const other = (ExportController.prototype as unknown as {
      listVisibility(u: unknown, list: string, q: unknown): { showCost?: string | boolean };
    }).listVisibility.call(ExportController.prototype, { permissions: ['inventory.cost.read'], warehouseAccess: [grant(false)] }, 'items', {});
    expect(other.showCost).not.toBe(false);
  });
});
