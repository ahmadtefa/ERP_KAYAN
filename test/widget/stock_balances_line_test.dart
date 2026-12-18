import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/inventory/presentation/screens/stock_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

/// «أرصدة المخزون»: a dense header, and one thin line above the table that says
/// how many items are on it beside the totals it already showed.
class _Api extends ApiClient {
  _Api({List<Map<String, dynamic>>? rows})
    : rows = rows ?? _rows,
      super(
        AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'),
        FakeTokenStore(),
      );

  final List<Map<String, dynamic>> rows;

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async => rows;

  @override
  Future<List<Map<String, dynamic>>> getListAll(
    String path, {
    Map<String, dynamic>? query,
  }) async => rows;

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async => const {};
}

const _user = AppUser(
  id: 'u',
  username: 'storekeeper',
  fullName: 'Storekeeper',
  companyId: 'c',
  branchId: 'b',
  isSuperAdmin: true,
);

const _rows = [
  {'id': 's1', 'itemCode': 'IT-101', 'itemNameAr': 'صنف أول', 'itemNameEn': 'Item one', 'unit': 'قطعة', 'quantity': '10.0000', 'value': '250.0000'},
  {'id': 's2', 'itemCode': 'IT-102', 'itemNameAr': 'صنف ثاني', 'itemNameEn': 'Item two', 'unit': 'قطعة', 'quantity': '4.0000', 'value': '80.0000'},
  {'id': 's3', 'itemCode': 'IT-103', 'itemNameAr': 'صنف ثالث', 'itemNameEn': 'Item three', 'unit': 'كجم', 'quantity': '0.0000', 'value': '0.0000'},
];

Future<_Api> _pump(WidgetTester tester, {_Api? api}) async {
  tester.view.physicalSize = const Size(1366, 768);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);

  final client = api ?? _Api();
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        apiClientProvider.overrideWithValue(client),
        currentUserProvider.overrideWithValue(_user),
      ],
      child: MaterialApp(
        locale: const Locale('ar'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: const StockScreen(),
      ),
    ),
  );
  await tester.pumpAndSettle();
  return client;
}

void main() {
  testWidgets('one thin line counts the items beside the totals', (tester) async {
    await _pump(tester);

    expect(find.text('الأصناف: 3'), findsOneWidget);
    final count = tester.getCenter(find.text('الأصناف: 3')).dy;
    final totals = tester.getCenter(find.textContaining('إجمالي الكمية').first).dy;
    expect((count - totals).abs(), lessThan(12));
  });

  testWidgets('quantities are summed per unit, never across units',
      (tester) async {
    await _pump(tester);

    // IT-101 and IT-102 are pieces (10 + 4), IT-103 is kilos (0). A single
    // total over both would be a number that means nothing.
    expect(find.text('إجمالي الكمية (قطعة): 14.0000'), findsOneWidget);
    expect(find.text('إجمالي الكمية (كجم): 0.0000'), findsOneWidget);
    expect(find.text('إجمالي الكمية: 14.0000'), findsNothing);
  });

  testWidgets('the line sits above the table', (tester) async {
    await _pump(tester);

    expect(
      tester.getTopLeft(find.text('الأصناف: 3')).dy,
      lessThan(tester.getTopLeft(find.text('IT-101')).dy),
    );
  });

  testWidgets('the search still narrows the table and the count',
      (tester) async {
    await _pump(tester);

    await tester.enterText(find.byType(TextField).first, 'IT-102');
    await tester.pumpAndSettle();

    expect(find.text('الأصناف: 1'), findsOneWidget);
    expect(find.text('IT-101'), findsNothing);
  });

  testWidgets('an empty balance keeps the line and says what to do next',
      (tester) async {
    await _pump(tester, api: _Api(rows: const []));

    // The line lives above the table, not inside it: an empty result must not
    // take away the control that would let you search or refresh.
    expect(find.textContaining('لا يوجد رصيد لعرضه'), findsOneWidget);
    expect(find.text('الأصناف: 0'), findsOneWidget);
    expect(find.byType(TextField), findsOneWidget);
  });
}
