import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/accounting/presentation/screens/opening_balances_screen.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

/// «أرصدة افتتاحية»: the hint and how many drafts there are now share one thin
/// line under a dense header, so the first draft starts higher up.
class _Api extends ApiClient {
  _Api({required this.items})
    : super(
        AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'),
        FakeTokenStore(),
      );

  final List<Map<String, dynamic>> items;

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async => {
    'items': items,
    'total': items.length,
  };
}

const _user = AppUser(
  id: 'u',
  username: 'accountant',
  fullName: 'Accountant',
  companyId: 'c',
  branchId: 'b',
  isSuperAdmin: true,
  permissions: [
    'accounting.openingbalances.manage',
    'accounting.accounts.read',
  ],
);

// Field names are the ones the screen reads: documentNumber, asOfDate, branch,
// status and id.
final _items = [
  {
    'id': 'ob1',
    'documentNumber': 'OB-000002',
    'asOfDate': '2026-12-01',
    'status': 'draft',
    'branch': {'code': 'MAIN', 'nameAr': 'الفرع الرئيسي', 'nameEn': 'Main'},
  },
  {
    'id': 'ob2',
    'documentNumber': 'OB-000001',
    'asOfDate': '2026-11-01',
    'status': 'posted',
    'branch': {'code': 'MAIN', 'nameAr': 'الفرع الرئيسي', 'nameEn': 'Main'},
  },
];

Future<void> _pump(WidgetTester tester, {List<Map<String, dynamic>>? items}) async {
  tester.view.physicalSize = const Size(1366, 768);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);

  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        apiClientProvider.overrideWithValue(_Api(items: items ?? _items)),
        currentUserProvider.overrideWithValue(_user),
      ],
      child: MaterialApp(
        locale: const Locale('ar'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: const OpeningBalancesScreen(),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('one thin line holds the hint and the balance count',
      (tester) async {
    await _pump(tester);

    expect(find.text('الأرصدة: 2'), findsOneWidget);
    final count = tester.getCenter(find.text('الأرصدة: 2')).dy;
    final hint = tester
        .getCenter(
          find.text('الأرصدة المستوردة تبقى مسودات حتى تراجعها وترحّلها.'),
        )
        .dy;
    expect((count - hint).abs(), lessThan(12));
  });

  testWidgets('the line sits above the first draft', (tester) async {
    await _pump(tester);

    expect(
      tester.getTopLeft(find.text('الأرصدة: 2')).dy,
      lessThan(tester.getTopLeft(find.text('OB-000002')).dy),
    );
  });

  testWidgets('no documents keeps the line, the message and the count',
      (tester) async {
    await _pump(tester, items: const []);

    expect(find.textContaining('لا توجد مسودات أرصدة افتتاحية'), findsOneWidget);
    // An empty page must not take away the line: it carries the count.
    expect(find.text('الأرصدة: 0'), findsOneWidget);
  });
}
