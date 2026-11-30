import { ForbiddenException } from '@nestjs/common';

import { assertWarehouseUnrestricted } from './warehouse-export-guard';

describe('stock exports and restricted warehouse access', () => {
  const restricted = { warehouseAccess: [{ warehouseId: 'w1', canView: true }] } as never;
  const unrestricted = { warehouseAccess: [] } as never;
  const admin = { isSuperAdmin: true, warehouseAccess: [{ warehouseId: 'w1', canView: true }] } as never;

  it('refuses the branch-total stock lists for an account limited to some warehouses', () => {
    for (const list of ['stock', 'stock-ledger']) {
      expect(() => assertWarehouseUnrestricted(restricted, list)).toThrow(ForbiddenException);
    }
    try {
      assertWarehouseUnrestricted(restricted, 'stock');
    } catch (e) {
      expect((e as ForbiddenException).getResponse()).toMatchObject({ code: 'EXPORT_STOCK_WAREHOUSE_RESTRICTED' });
    }
  });

  it('lets unrestricted accounts and super administrators export, and leaves other lists alone', () => {
    expect(() => assertWarehouseUnrestricted(unrestricted, 'stock')).not.toThrow();
    expect(() => assertWarehouseUnrestricted(admin, 'stock')).not.toThrow();
    expect(() => assertWarehouseUnrestricted(restricted, 'items')).not.toThrow();
    expect(() => assertWarehouseUnrestricted(restricted, 'customers')).not.toThrow();
  });
});
