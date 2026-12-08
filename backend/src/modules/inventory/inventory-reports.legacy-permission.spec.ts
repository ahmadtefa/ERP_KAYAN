import { ForbiddenException } from '@nestjs/common';
import { InventoryReportsController } from './inventory-reports.controller';

describe('older inventory report routes honour the per-report permission', () => {
  const service = { valuation: jest.fn().mockResolvedValue({}), slowMoving: jest.fn().mockResolvedValue({}), reorder: jest.fn().mockResolvedValue({}) };
  const controller = new InventoryReportsController(service as never, {} as never, {} as never);
  const base = { userId: 'u', companyId: 'c', branchId: 'b', username: 't', isSuperAdmin: false };
  const only = (...permissions: string[]) => ({ ...base, permissions }) as never;

  it('refuses stock.read alone', () => {
    const user = only('inventory.stock.read', 'inventory.cost.read');
    expect(() => controller.valuation(user, {})).toThrow(ForbiddenException);
    expect(() => controller.slowMoving(user, {})).toThrow(ForbiddenException);
    expect(() => controller.reorder(user, {})).toThrow(ForbiddenException);
    expect(service.valuation).not.toHaveBeenCalled();
  });

  it('allows with the matching report permission', () => {
    controller.valuation(only('inventory.stock.read', 'inventory.reports.valuation-by-warehouse.read'), {});
    controller.reorder(only('inventory.stock.read', 'inventory.reports.below-minimum.read'), {});
    expect(service.valuation).toHaveBeenCalled();
    expect(service.reorder).toHaveBeenCalled();
  });
});
