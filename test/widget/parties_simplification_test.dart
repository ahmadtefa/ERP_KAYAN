import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/parties/presentation/screens/parties_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

/// «العملاء» simplified the same way the catalogue was: one thin line above the
/// list that holds the search and says what is on screen, so the header stops
/// stacking into several rows on a desk screen.
class _PartiesApi extends ApiClient {
  _PartiesApi(this.rows)
    : super(AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'), FakeTokenStore());

  final List<Map<String, dynamic>> rows;
  final List<Map<String, dynamic>?> queries = [];

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    if (!path.contains('/parties/')) return const [];
    queries.add(query);
    final needle = (query?['q'] as String?)?.trim().toLowerCase() ?? '';
    if (needle.isEmpty) return rows;
    return rows
        .where((row) => '${row['code']}'.toLowerCase().contains(needle))
        .toList(growable: false);
  }

  @override
  int? lastTotalFor(String path) => path.contains('/parties/') ? rows.length : null;

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async => const {};
}

const _user = AppUser(
  id: 'u1',
  username: 'clerk',
  fullName: 'Clerk',
  companyId: 'company-1',
  branchId: 'branch-1',
  permissions: ['parties.customers.read', 'parties.customers.create'],
);

const _rows = [
  {'id': 'c1', 'code': 'C-001', 'nameAr': 'مؤسسة النور', 'nameEn': 'Al Nour', 'phone': '01001234567', 'creditLimit': '50000.0000', 'isActive': true},
  {'id': 'c2', 'code': 'C-002', 'nameAr': 'ورشة الأمل', 'nameEn': 'Al Amal', 'phone': '01112223334', 'creditLimit': '0.0000', 'isActive': true},
];

Future<_PartiesApi> _pump(
  WidgetTester tester, {
  List<Map<String, dynamic>> rows = _rows,
}) async {
  tester.view.physicalSize = const Size(1366, 768);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);

  final api = _PartiesApi(rows);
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
        home: const Scaffold(body: PartiesScreen(kind: PartyKind.customer)),
      ),
    ),
  );
  await tester.pumpAndSettle();
  return api;
}

void main() {
  testWidgets('one line says what is on screen: shown and total', (tester) async {
    await _pump(tester);

    expect(find.text('المعروض: 2'), findsOneWidget);
    expect(find.text('الإجمالي: 2'), findsOneWidget);
  });

  testWidgets('the search sits on that line, above the list', (tester) async {
    final api = await _pump(tester);

    final search = find.byType(TextField);
    expect(search, findsOneWidget);
    expect(
      tester.getTopLeft(search).dy,
      lessThan(tester.getTopLeft(find.text('C-001')).dy),
    );

    await tester.enterText(search, 'C-002');
    await tester.pump(const Duration(milliseconds: 350));
    await tester.pumpAndSettle();

    expect(api.queries.any((query) => query?['q'] == 'C-002'), isTrue);
    expect(find.text('C-001'), findsNothing);
    expect(find.text('المعروض: 1'), findsOneWidget);
  });

  testWidgets('the header keeps its single row of actions', (tester) async {
    await _pump(tester);

    expect(
      tester.getTopLeft(find.text('عميل جديد')).dy,
      lessThan(tester.getTopLeft(find.byType(TextField)).dy),
    );
  });

  testWidgets('an empty list says what happened instead of a blank surface',
      (tester) async {
    await _pump(tester, rows: const []);

    expect(find.text('المعروض: 0'), findsOneWidget);
    expect(find.text('لا يوجد عملاء بعد'), findsOneWidget);
  });

  testWidgets('the list keeps its full column headings', (tester) async {
    await _pump(tester);

    expect(find.text('الرمز'), findsOneWidget);
    expect(find.text('الاسم بالعربية'), findsOneWidget);
    expect(find.text('الهاتف'), findsOneWidget);
    expect(find.text('حد الائتمان'), findsOneWidget);
  });
}
