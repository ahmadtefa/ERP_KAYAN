import 'package:erp_kayan/features/agriculture/presentation/providers/agriculture_providers.dart';
import 'package:erp_kayan/features/agriculture/presentation/screens/cycle_workspace_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

const _cycle = <String, dynamic>{
  'number': 'AG-000001',
  'cropName': 'قمح',
  'landName': 'القطعة الشرقية',
  'plantedOn': '2026-11-01',
  'expectedHarvestOn': '2027-04-01',
  'plantedArea': '5',
  'plantedAreaUnit': 'فدان',
  'status': 'PLANTED',
  'totalCost': '12000',
  'harvestedQty': '0',
  'unitCost': '0',
};

Future<void> _pump(WidgetTester tester) async {
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        farmCycleProvider.overrideWith((ref, number) async => _cycle),
        farmCycleExpensesProvider.overrideWith((ref, number) async => const [
          {'cycleNumber': 'AG-000001', 'kindLabel': 'عمالة', 'laborKind': 'حصاد', 'expenseDate': '2026-11-02', 'description': 'يومية', 'amount': '1500'},
        ]),
        farmCycleSuppliesProvider.overrideWith((ref, number) async => const []),
        farmCycleHarvestsProvider.overrideWith((ref, number) async => const []),
      ],
      child: MaterialApp(
        locale: const Locale('ar'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: const Scaffold(body: CycleWorkspaceScreen(number: 'AG-000001')),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('one cycle, one screen: its numbers, its three jobs, its expenses', (tester) async {
    await _pump(tester);

    expect(find.text('قمح — القطعة الشرقية'), findsOneWidget);
    expect(find.text('الدورة AG-000001'), findsOneWidget);
    // The three jobs that happen on a cycle are on the screen, not three
    // screens away.
    for (final id in ['add-expense', 'issue-supply', 'harvest']) {
      expect(find.byKey(ValueKey('cycle-flow-$id')), findsOneWidget, reason: id);
    }
    // The cycle's own numbers.
    expect(find.text('12,000.00'), findsOneWidget);
    // And its expenses, on the tab the screen opens on.
    expect(find.text('عمالة · حصاد'), findsOneWidget);
    expect(find.text('1,500.00'), findsOneWidget);
  });
}
