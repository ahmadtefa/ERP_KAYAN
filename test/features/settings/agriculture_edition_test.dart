import 'package:erp_kayan/features/agriculture/domain/farm_flows.dart';
import 'package:erp_kayan/features/settings/presentation/providers/edition_provider.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  group('agriculture edition: which screens stay', () {
    test('keeps the farm and the work a farm does', () {
      for (final path in [
        '/agriculture',
        '/agriculture/cycle/AG-000001',
        '/inventory/items',
        '/inventory/stock',
        '/parties/customers',
        '/parties/suppliers',
        '/purchases/invoices',
        '/sales/invoices',
        '/sales/returns',
        '/cash',
        '/cheques',
        '/accounting/chart-of-accounts',
        '/accounting/journal-entries',
        '/reports',
        '/data/backup',
        '/administration',
        '/settings',
        '/notifications',
        '/addons/agriculture/cycles',
      ]) {
        expect(isAgricultureOnlyPath(path), isTrue, reason: path);
      }
    });

    // The books stay whole: the accountant's area is one module, and a farm
    // has assets and cost centres as much as a shop does. What the farm program
    // does not carry is the other trades.
    test('hides every trade the farm does not do', () {
      for (final path in [
        '/dashboard',
        '/pos/devices',
        '/hr/payroll',
        '/sales/quotations',
        '/sales/orders',
        '/sales/commissions',
        '/sales/installments',
        '/sales/contracts',
        '/contracting/overview',
        '/purchases/orders',
        '/withholding',
        '/search',
      ]) {
        expect(isAgricultureOnlyPath(path), isFalse, reason: path);
      }
    });

    test('does not offer the screen that installs other add-ons', () {
      expect(isAgricultureOnlyPath('/settings/addons'), isFalse);
      expect(isAgricultureOnlyPath('/settings/addons/anything'), isFalse);
      // The settings themselves stay.
      expect(isAgricultureOnlyPath('/settings'), isTrue);
    });

    test('reads the server\'s word for it', () {
      expect(editionFromServer('AGRICULTURE_ONLY'), EditionMode.agricultureOnly);
      expect(editionFromServer('FULL'), EditionMode.full);
      expect(editionFromServer(null), EditionMode.full);
    });

    test('lands on the farm, not on the trading dashboard', () {
      expect(agricultureOnlyHome, '/agriculture');
    });

    test('a plain core draws nothing until the server answers, and a farm build answers for itself', () {
      // This test runs without the build define, so it is the plain core: the
      // menu waits for the server's word rather than guessing an edition.
      expect(effectiveEdition(null), isNull);
      expect(effectiveEdition(EditionMode.contractingOnly), EditionMode.contractingOnly);
      // A build made as the farm answers with the farm before anyone asks
      // (see `edition_build.dart`), which is what keeps the trading dashboard
      // from flashing on the way in.
    });
  });

  group('the farm home: eight jobs, and what each one costs', () {
    test('every daily job stays inside three taps and five fields', () {
      for (final flow in farmFlows.where((f) => f.daily)) {
        expect(flow.taps, lessThanOrEqualTo(maxDailyTaps), reason: flow.id);
        expect(flow.fields, lessThanOrEqualTo(maxDailyFields), reason: flow.id);
        expect(flow.withinLimits, isTrue, reason: flow.id);
      }
    });

    test('the eight jobs the farm home promises are all there', () {
      expect(
        farmFlows.map((f) => f.id).toSet(),
        {
          'open-cycle',
          'new-land',
          'new-cycle',
          'add-expense',
          'issue-supply',
          'harvest',
          'return-supply',
          'cycle-cost',
        },
      );
      // Home offers the jobs that start on their own; the cycle screen offers
      // the ones that belong to a cycle it already knows.
      expect(homeFlows.map((f) => f.id).toSet(), {'new-land', 'new-cycle', 'cycle-cost'});
      expect(cycleFlows.map((f) => f.id).toSet(), {'add-expense', 'issue-supply', 'harvest', 'return-supply'});
    });

    test('a job that belongs to a cycle carries the cycle, so it is not retyped', () {
      final expense = farmFlows.firstWhere((f) => f.id == 'add-expense');
      expect(expense.routeFor('AG-000007'), '/addons/agriculture/add-expense?cycleNumber=AG-000007');
      expect(expense.routeFor(null), '/addons/agriculture/add-expense');
      final land = farmFlows.firstWhere((f) => f.id == 'new-land');
      expect(land.routeFor('AG-000007'), '/addons/agriculture/new-land');
    });
  });
}
