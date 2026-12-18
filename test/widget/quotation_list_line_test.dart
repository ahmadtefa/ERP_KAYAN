import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/quotations/presentation/screens/quotation_list_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

/// «عروض الأسعار»: the draft hint and the count now share one thin line under a
/// dense header, so the table starts higher.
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
  username: 'clerk',
  fullName: 'Clerk',
  companyId: 'c',
  branchId: 'b',
  isSuperAdmin: true,
);

// Field names are the ones the table reads.
const _rows = [
  {'id': 'q1', 'quotationNumber': 'QT-000012', 'quotationDate': '2026-12-10', 'validUntil': '2026-12-24', 'customer': {'code': 'C-001', 'nameAr': 'مؤسسة النور', 'nameEn': 'Al Nour'}, 'subject': 'توريد مواد', 'status': 'draft', 'totalAmount': '1500.0000'},
  {'id': 'q2', 'quotationNumber': 'QT-000011', 'quotationDate': '2026-12-08', 'validUntil': '2026-12-22', 'customer': {'code': 'C-002', 'nameAr': 'ورشة الأمل', 'nameEn': 'Al Amal'}, 'subject': 'صيانة', 'status': 'sent', 'totalAmount': '800.0000'},
];

Future<void> _pump(WidgetTester tester, {_Api? api}) async {
  tester.view.physicalSize = const Size(1366, 768);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);

  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        apiClientProvider.overrideWithValue(api ?? _Api()),
        currentUserProvider.overrideWithValue(_user),
      ],
      child: MaterialApp(
        locale: const Locale('ar'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: const QuotationListScreen(),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('the hint and the count share one thin line', (tester) async {
    await _pump(tester);

    expect(find.text('عروض الأسعار: 2'), findsOneWidget);
    final count = tester.getCenter(find.text('عروض الأسعار: 2')).dy;
    final hint = tester.getCenter(find.textContaining('مسودة').first).dy;
    expect((count - hint).abs(), lessThan(12));
  });

  testWidgets('the line sits above the table', (tester) async {
    await _pump(tester);

    expect(
      tester.getTopLeft(find.text('عروض الأسعار: 2')).dy,
      lessThan(tester.getTopLeft(find.text('QT-000012')).dy),
    );
  });

  testWidgets('an empty list keeps the filters reachable and counts zero',
      (tester) async {
    await _pump(tester, api: _Api(rows: const []));

    expect(find.textContaining('لا توجد عروض أسعار بعد'), findsOneWidget);
    // The filters live on the line above the table, so a filter that returns
    // nothing can still be cleared from this screen.
    expect(find.text('عروض الأسعار: 0'), findsOneWidget);
    expect(find.textContaining('تاريخ عرض السعر'), findsOneWidget);
  });
}
