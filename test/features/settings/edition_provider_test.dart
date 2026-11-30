import 'package:erp_kayan/features/settings/presentation/providers/edition_provider.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('a warehouse-only company keeps inventory, suppliers, data, administration and settings', () {
    for (final path in [
      '/inventory/stock',
      '/inventory/items',
      '/inventory/stock-takes',
      '/parties/suppliers',
      '/data/backup',
      '/data/import',
      '/administration',
      '/settings/company',
      '/settings',
      '/notifications',
    ]) {
      expect(isWarehouseOnlyPath(path), isTrue, reason: path);
    }
  });

  test('sales, purchasing, accounting, cash, reports and the dashboard are hidden', () {
    for (final path in [
      '/dashboard',
      '/sales/invoices',
      '/sales/quotations/new',
      '/purchases/invoices',
      '/purchases/returns',
      '/accounting/journal-entries',
      '/accounting/chart-of-accounts',
      '/cash',
      '/cheques',
      '/parties/customers',
      '/reports',
      '/hr/payroll',
      '/operations/inputs',
      '/inventoryx',
    ]) {
      expect(isWarehouseOnlyPath(path), isFalse, reason: path);
    }
  });

  test('the edition is read from the server value, anything else means the full program', () {
    expect(editionFromServer('WAREHOUSE_ONLY'), EditionMode.warehouseOnly);
    expect(editionFromServer('FULL'), EditionMode.full);
    expect(editionFromServer(null), EditionMode.full);
    expect(editionFromServer('something else'), EditionMode.full);
  });
}
