import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/commissions/presentation/commissions_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

class _RowsApi extends ApiClient {
  _RowsApi(this.rows, this.summary)
    : super(
        AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'),
        FakeTokenStore(),
      );

  final Map<String, List<Map<String, dynamic>>> rows;
  final Map<String, dynamic> summary;

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async => rows[path] ?? const [];

  @override
  Future<Map<String, dynamic>> get(
    String path, {
    Map<String, dynamic>? query,
  }) async => summary;

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async => const {};
}

const _user = AppUser(
  id: 'u',
  username: 'u',
  fullName: 'User',
  companyId: 'c',
  branchId: 'b',
  isSuperAdmin: true,
);

Future<void> _pump(
  WidgetTester tester,
  _RowsApi api,
  Widget screen,
) async {
  tester.view.physicalSize = const Size(2000, 1300);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        apiClientProvider.overrideWithValue(api),
        currentUserProvider.overrideWithValue(_user),
      ],
      child: MaterialApp(
        locale: const Locale('en'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: screen,
      ),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('the settings show the target, and the commission the band rate', (
    tester,
  ) async {
    final api = _RowsApi({
      '/commissions/reps': [
        {
          'id': 'r1',
          'nameEn': 'Ali',
          'nameAr': 'علي',
          'ratePercent': '2.5',
          'monthlyTarget': '500000',
          'customerCount': 4,
          'active': true,
        },
      ],
      '/commissions/tiers': [
        {'id': 't1', 'fromPercent': '50', 'ratePercent': '1'},
      ],
    }, {
      'month': '2026-03',
      'items': [
        {
          'repId': 'r1',
          'repEn': 'Ali',
          'repAr': 'علي',
          'monthlyTarget': 500000,
          'customerCount': 4,
          'documents': 3,
          'basis': 310000,
          'achievementPercent': 62,
          'ratePercent': 1,
          'commission': 3100,
          'due': 3100,
          'paid': 0,
        },
      ],
      'totals': {'basis': 310000, 'commission': 3100, 'due': 3100, 'paid': 0},
    });
    await _pump(tester, api, const CommissionsScreen());

    // Settings first: the rep with the target the bands are measured against.
    expect(find.text('Ali'), findsWidgets);
    expect(find.textContaining('500,000.00'), findsWidgets);
    expect(find.textContaining('62%'), findsNothing);

    await tester.tap(find.byKey(const ValueKey('commission-section-1')));
    await tester.pumpAndSettle();

    expect(find.textContaining('62%'), findsWidgets);
    expect(find.textContaining('3,100.00'), findsWidgets);
    expect(tester.takeException(), isNull);
  });
}
