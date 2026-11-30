import { ForbiddenException } from '@nestjs/common';

import { grantsOf } from '../../common/warehouse/warehouse-access';

/// Lists whose figures are branch totals (stock_balances has no warehouse column).
const BRANCH_TOTAL_LISTS = new Set(['stock', 'stock-ledger']);

/// A person limited to particular warehouses must not receive a branch total
/// that includes shelves they were never granted. The stock screen refuses the
/// same request (STOCK_BALANCES_E153); the file downloads, PDF and print
/// routes now follow the same rule instead of exporting the branch figure.
export function assertWarehouseUnrestricted(user: Parameters<typeof grantsOf>[0], list: string): void {
  if (!BRANCH_TOTAL_LISTS.has(list)) return;
  if (grantsOf(user) === null) return;
  throw new ForbiddenException({
    code: 'EXPORT_STOCK_WAREHOUSE_RESTRICTED',
    message:
      'هذا التقرير يعرض إجمالي الفرع، ولا يتاح لحساب مقيّد بمخازن محددة لأنه يشمل مخازن غير مصرح بها له. اطلب من مدير المخازن ملف مخزنك، أو من يملك صلاحية كل المخازن. / ' +
      'This export shows branch totals, which include warehouses you have no access to, so it is unavailable with restricted warehouse access. Ask a manager with access to all warehouses for the file.',
  });
}
