import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/inventory/presentation/screens/stock_vouchers_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

/// «أذون المخزون»: the buttons, the search and the counts now sit on one thin
/// line above the list instead of two stacked rows that pushed the list down.
class _ListApi extends ApiClient {
  _ListApi({this.items = _items, this.total = 57})
    : super(
        AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'),
        FakeTokenStore(),
      );

  final List<Map<String, dynamic>> items;
  final int total;
  final queries = <Map<String, dynamic>>[];

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    if (path != '/inventory/stock-documents') return const {};
    queries.add(Map<String, dynamic>.from(query ?? const {}));
    final q = (query?['q'] as String?)?.trim() ?? '';
    final rows = q.isEmpty
        ? items
        : items
              .where((row) => '${row['documentNumber']}'.contains(q))
              .toList(growable: false);
    return {'items': rows, 'total': q.isEmpty ? total : rows.length};
  }
}

const _user = AppUser(
  id: 'user',
  username: 'tester',
  fullName: 'Tester',
  companyId: 'company',
  branchId: 'branch',
  isSuperAdmin: true,
);

const _items = [
  {
    'id': 'd1',
    'documentNumber': 'SA-1',
    'documentDate': '2026-11-04T00:00:00.000Z',
    'voucherKind': 'ISSUE',
    'status': 'posted',
    'counterpartyName': 'Main warehouse',
  },
  {
    'id': 'd2',
    'documentNumber': 'SA-2',
    'documentDate': '2026-11-05T00:00:00.000Z',
    'voucherKind': 'RECEIPT',
    'status': 'draft',
    'counterpartyName': 'Branch warehouse',
  },
];

Future<_ListApi> _pump(WidgetTester tester, {_ListApi? api}) async {
  tester.view.physicalSize = const Size(1366, 768);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);

  final client = api ?? _ListApi();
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
        home: const StockVouchersScreen(),
      ),
    ),
  );
  await tester.pumpAndSettle();
  return client;
}

void main() {
  testWidgets('the search and both counts share one line', (tester) async {
    await _pump(tester);

    expect(find.text('المعروض: 2'), findsOneWidget);
    expect(find.text('الإجمالي: 57'), findsOneWidget);

    final search = tester.getCenter(find.byType(TextField)).dy;
    final shown = tester.getCenter(find.text('المعروض: 2')).dy;
    final total = tester.getCenter(find.text('الإجمالي: 57')).dy;
    expect((search - shown).abs(), lessThan(8));
    expect((search - total).abs(), lessThan(8));
  });

  testWidgets('the line sits above the list it describes', (tester) async {
    await _pump(tester);

    final line = tester.getTopLeft(find.text('المعروض: 2')).dy;
    final firstRow = tester.getTopLeft(find.textContaining('SA-1')).dy;
    expect(line, lessThan(firstRow));
  });

  testWidgets('the buttons sit on that same line', (tester) async {
    await _pump(tester);

    final line = tester.getCenter(find.text('المعروض: 2')).dy;
    for (final label in ['إذن إضافة', 'إذن صرف']) {
      expect((tester.getCenter(find.text(label)).dy - line).abs(), lessThan(8));
    }
  });

  testWidgets('searching still asks the server and goes back to page one',
      (tester) async {
    final api = await _pump(tester);

    await tester.enterText(find.byType(TextField), ' SA-2 ');
    await tester.tap(find.byTooltip('بحث'));
    await tester.pumpAndSettle();

    expect(api.queries.last['q'], 'SA-2');
    expect(api.queries.last['page'], 1);
    expect(api.queries.last['branchId'], 'branch');
    expect(api.queries.last['voucherOnly'], 'true');
    expect(find.textContaining('SA-1'), findsNothing);
    expect(find.text('المعروض: 1'), findsOneWidget);
  });

  testWidgets('an empty page says zero and keeps the server total',
      (tester) async {
    await _pump(tester, api: _ListApi(items: const [], total: 0));

    expect(find.text('المعروض: 0'), findsOneWidget);
    expect(find.text('الإجمالي: 0'), findsOneWidget);
    expect(
      find.text(
        'لا توجد أذون لعرضها. غيّر التصفية أو التاريخ، أو سجّل إذنًا جديدًا من قائمة المخزون.',
      ),
      findsOneWidget,
    );
  });
}
