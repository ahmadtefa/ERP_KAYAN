import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/installments/presentation/installments_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

/// «أقساط العملاء»: the two views and how much the active one holds, on one
/// thin line under a dense header.
class _Api extends ApiClient {
  _Api({List<Map<String, dynamic>>? plans, List<Map<String, dynamic>>? overdue})
    : plans = plans ?? _plans,
      overdue = overdue ?? _overdue,
      super(
        AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'),
        FakeTokenStore(),
      );

  final List<Map<String, dynamic>> plans;
  final List<Map<String, dynamic>> overdue;

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    if (path.contains('overdue')) return overdue;
    return plans;
  }

  @override
  Future<List<Map<String, dynamic>>> getListAll(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    if (path.contains('overdue')) return overdue;
    return plans;
  }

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

// Field names are the ones the screen reads: invoiceNumber, total, paid,
// overdueAmount, plus whatever _customer reads.
const _plans = [
  {'id': 'p1', 'invoiceNumber': 'SI-000041', 'customerAr': 'مؤسسة النور', 'customerEn': 'Al Nour', 'total': '12000.0000', 'paid': '4000.0000', 'installmentsCount': 6, 'paidCount': 2, 'overdueAmount': '0.0000', 'status': 'ACTIVE', 'nextDue': '2027-01-15'},
  {'id': 'p2', 'invoiceNumber': 'SI-000039', 'customerAr': 'ورشة الأمل', 'customerEn': 'Al Amal', 'total': '6000.0000', 'paid': '1000.0000', 'installmentsCount': 4, 'paidCount': 1, 'overdueAmount': '500.0000', 'status': 'ACTIVE', 'nextDue': '2027-01-20'},
];

const _overdue = [
  {'id': 'i1', 'invoiceNumber': 'SI-000039', 'customerAr': 'ورشة الأمل', 'customerEn': 'Al Amal', 'dueDate': '2026-12-01', 'amount': '500.0000', 'daysLate': 12},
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
        home: const InstallmentsScreen(),
      ),
    ),
  );
  await tester.pumpAndSettle();
  return client;
}

void main() {
  testWidgets('the line counts the view that is showing', (tester) async {
    await _pump(tester);

    expect(find.text('الخطط: 2'), findsOneWidget);

    await tester.tap(find.text('الأقساط المتأخرة'));
    await tester.pumpAndSettle();

    expect(find.text('الأقساط المتأخرة: 1'), findsOneWidget);
  });

  testWidgets('the next due column says a date and what is left, or unknown',
      (tester) async {
    await _pump(tester);

    // A plan with a balance shows its date and what remains of it.
    expect(find.textContaining('باقي'), findsWidgets);
    // A plan that is fully paid is the only one that may say so.
    expect(find.text('مسدد بالكامل'), findsNothing);
  });

  testWidgets('the line sits above the table', (tester) async {
    await _pump(tester);

    expect(
      tester.getTopLeft(find.text('الخطط: 2')).dy,
      lessThan(tester.getTopLeft(find.text('SI-000041')).dy),
    );
  });

  testWidgets('an empty view says so and counts zero', (tester) async {
    await _pump(tester, api: _Api(plans: const [], overdue: const []));

    expect(find.text('الخطط: 0'), findsOneWidget);
    expect(find.textContaining('لا توجد خطط تقسيط'), findsOneWidget);
  });
}
