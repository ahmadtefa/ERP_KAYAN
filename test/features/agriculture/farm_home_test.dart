import 'package:erp_kayan/features/agriculture/presentation/providers/agriculture_providers.dart';
import 'package:erp_kayan/features/agriculture/presentation/screens/agriculture_home_screen.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

const _manager = AppUser(
  id: 'u1',
  username: 'manager',
  fullName: 'مدير',
  companyId: 'c1',
  permissions: ['admin.company.manage'],
);

const _storekeeper = AppUser(
  id: 'u2',
  username: 'store',
  fullName: 'أمين المخزن',
  companyId: 'c1',
);

const _oneCycle = <Map<String, dynamic>>[
  {
    'number': 'AG-000001',
    'cropName': 'قمح',
    'landName': 'القطعة الشرقية',
    'plantedOn': '2026-11-01',
    'plantedArea': '5',
    'plantedAreaUnit': 'فدان',
    'status': 'PLANTED',
    'totalCost': '12000',
    'harvestedQty': '0',
    'unitCost': '0',
  },
];

Future<void> _pump(
  WidgetTester tester, {
  required AppUser user,
  required bool enabled,
  List<Map<String, dynamic>> cycles = const [],
}) async {
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        currentUserProvider.overrideWithValue(user),
        farmEnabledProvider.overrideWithValue(enabled),
        farmCyclesProvider.overrideWith((ref) async => cycles),
        farmHarvestAlertsProvider.overrideWith((ref) async => const []),
      ],
      child: MaterialApp(
        locale: const Locale('ar'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: const Scaffold(body: AgricultureHomeScreen()),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('before the activity is switched on, the manager is asked for the key', (tester) async {
    await _pump(tester, user: _manager, enabled: false);

    expect(find.text('نشاط الزراعة لسه مش متفعل'), findsOneWidget);
    expect(find.byKey(const ValueKey('farm-activation-key')), findsOneWidget);
    expect(find.text('تفعيل'), findsOneWidget);
  });

  testWidgets('a storekeeper is told whose key it is, and is not given a field', (tester) async {
    await _pump(tester, user: _storekeeper, enabled: false);

    expect(find.byKey(const ValueKey('farm-activation-key')), findsNothing);
    expect(find.textContaining('مدير الشركة'), findsOneWidget);
  });

  testWidgets('with the activity on, the running cycles are the screen', (tester) async {
    await _pump(tester, user: _manager, enabled: true, cycles: _oneCycle);

    expect(find.text('قمح — القطعة الشرقية'), findsOneWidget);
    expect(find.byKey(const ValueKey('farm-cycle-AG-000001')), findsOneWidget);
    expect(find.text('دورات جارية'), findsOneWidget);
    for (final id in ['new-land', 'new-cycle', 'cycle-cost']) {
      expect(find.byKey(ValueKey('farm-flow-$id')), findsOneWidget, reason: id);
    }
  });
}
