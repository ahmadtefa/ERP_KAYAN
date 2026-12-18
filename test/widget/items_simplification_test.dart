import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/inventory/presentation/screens/items_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

/// «الأصناف» simplified: one line above the catalogue that says what is on
/// screen and holds the search, and the catalogue itself filling the rest.
///
/// The two things that matter and are easy to lose: the counts never pretend
/// to know more than the server said, and the search still asks the server for
/// a page of matches instead of filtering a copy of the whole catalogue in
/// memory.
class _ItemsApi extends ApiClient {
  _ItemsApi(this.rows)
    : super(AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'), FakeTokenStore());

  final List<Map<String, dynamic>> rows;
  final List<Map<String, dynamic>?> queries = [];

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    if (!path.contains('/inventory/items')) return const [];
    queries.add(query);
    final needle = (query?['q'] as String?)?.trim().toLowerCase() ?? '';
    if (needle.isEmpty) return rows;
    return rows
        .where((row) => '${row['code']}'.toLowerCase().contains(needle))
        .toList(growable: false);
  }

  @override
  int? lastTotalFor(String path) =>
      path.contains('/inventory/items') ? rows.length : null;

  @override
  Future<Map<String, dynamic>> get(
    String path, {
    Map<String, dynamic>? query,
  }) async => {'items': rows, 'total': rows.length};

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async => const {'items': <Object>[], 'rows': <Object>[], 'total': 0};
}

const _user = AppUser(
  id: 'u1',
  username: 'clerk',
  fullName: 'Store clerk',
  companyId: 'company-1',
  branchId: 'branch-1',
  permissions: ['inventory.items.read'],
);

const _rows = [
  {'id': 'i1', 'code': 'SCN-0001', 'nameAr': 'أسمنت بورتلاندي', 'nameEn': 'Cement', 'unit': 'شيكارة', 'isActive': true},
  {'id': 'i2', 'code': 'SCN-0002', 'nameAr': 'حديد تسليح', 'nameEn': 'Rebar', 'unit': 'طن', 'isActive': true},
  {'id': 'i3', 'code': 'SCN-0003', 'nameAr': 'جبس أبيض', 'nameEn': 'Gypsum', 'unit': 'شيكارة', 'isActive': false},
];

Future<_ItemsApi> _pump(
  WidgetTester tester, {
  List<Map<String, dynamic>> rows = _rows,
  Size size = const Size(1366, 768),
}) async {
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);

  final api = _ItemsApi(rows);
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        apiClientProvider.overrideWithValue(api),
        currentUserProvider.overrideWithValue(_user),
      ],
      child: MaterialApp(
        theme: AppTheme.light(),
        locale: const Locale('ar'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: const Scaffold(body: ItemsScreen()),
      ),
    ),
  );
  await tester.pumpAndSettle();
  return api;
}

void main() {
  testWidgets('one line says what is on screen: shown and total', (tester) async {
    await _pump(tester);

    expect(find.text('المعروض: 3'), findsOneWidget);
    expect(find.text('الإجمالي: 3'), findsOneWidget);
  });

  testWidgets('the search sits on that line, above the catalogue', (tester) async {
    final api = await _pump(tester);

    final search = find.byType(TextField);
    expect(search, findsOneWidget);
    // The search line is above the first row, not inside the header.
    final searchY = tester.getTopLeft(search).dy;
    final firstRowY = tester.getTopLeft(find.text('SCN-0001')).dy;
    expect(searchY, lessThan(firstRowY));

    await tester.enterText(search, 'SCN-0002');
    await tester.pump(const Duration(milliseconds: 350));
    await tester.pumpAndSettle();

    // The search is answered by the server: the catalogue asked with q.
    expect(api.queries.any((query) => query?['q'] == 'SCN-0002'), isTrue);
    // The typed text also lives in the search field itself, so the row is
    // looked for in the table by its code cell only once.
    expect(find.text('SCN-0002'), findsAtLeastNWidgets(1));
    expect(find.text('SCN-0001'), findsNothing);
    expect(find.text('المعروض: 1'), findsOneWidget);
  });

  testWidgets('an empty catalogue says what happened instead of a blank surface', (tester) async {
    await _pump(tester, rows: const []);

    expect(find.text('المعروض: 0'), findsOneWidget);
    expect(find.text('لا توجد أصناف بعد'), findsOneWidget);
  });

  testWidgets('the catalogue keeps its full column headings', (tester) async {
    await _pump(tester);

    expect(find.text('الرمز'), findsOneWidget);
    expect(find.text('الاسم'), findsOneWidget);
    expect(find.text('الوحدة'), findsOneWidget);
    expect(find.text('الحالة'), findsOneWidget);
    expect(find.text('إجراءات'), findsOneWidget);
  });

  testWidgets('the header keeps its one row of actions', (tester) async {
    await _pump(tester);

    final newItem = tester.getTopLeft(find.text('صنف جديد')).dy;
    final searchY = tester.getTopLeft(find.byType(TextField)).dy;
    // The create button stays in the header and the search moved below it:
    // that is what stopped the header from stacking into three rows.
    expect(newItem, lessThan(searchY));
  });
}
