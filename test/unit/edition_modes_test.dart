import 'package:erp_kayan/features/settings/presentation/providers/edition_provider.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('the server name of each edition is read as that edition', () {
    expect(editionFromServer('FULL'), EditionMode.full);
    expect(editionFromServer('WAREHOUSE_ONLY'), EditionMode.warehouseOnly);
    expect(editionFromServer('CONTRACTING_ONLY'), EditionMode.contractingOnly);
    // An answer the app does not know keeps the full program: the server still
    // refuses what the company does not own.
    expect(editionFromServer('SOMETHING_ELSE'), EditionMode.full);
    expect(editionFromServer(null), EditionMode.full);
  });

  test('a contracting company keeps the contracting screens and the core it works with', () {
    for (final path in [
      '/sales/contracts',
      '/sales/contracts/k-1',
      '/inventory/items',
      '/parties/customers',
      '/parties/suppliers',
      '/accounting/chart-of-accounts',
      '/accounting/journal-entries',
      '/cash/vouchers',
      '/cheques',
      '/purchases/invoices',
      '/reports/trial-balance',
      '/settings',
    ]) {
      expect(isContractingOnlyPath(path), isTrue, reason: path);
    }
  });

  test('a contracting company does not keep the trading screens', () {
    for (final path in [
      '/sales/invoices',
      '/sales/quotations',
      '/sales/orders',
      '/pos',
      '/hr/payroll',
      '/installments',
      '/commissions',
      '/dashboard',
    ]) {
      expect(isContractingOnlyPath(path), isFalse, reason: path);
    }
  });

  test('the contracting home is the contracts screen, not the dashboard', () {
    expect(contractingOnlyHome, '/sales/contracts');
    expect(isContractingOnlyPath(contractingOnlyHome), isTrue);
  });
}
