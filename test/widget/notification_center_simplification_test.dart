import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/notifications/presentation/screens/notification_center_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

/// «التنبيهات»: the filters, the refresh and how many alerts came back now sit
/// on one thin line, so the first alert starts higher up the screen.
class _Api extends ApiClient {
  _Api({List<Map<String, dynamic>>? rows}) : rows = rows ?? _rows,
    super(
        AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'),
        FakeTokenStore(),
      );

  final List<Map<String, dynamic>> rows;
  final queries = <Map<String, dynamic>>[];

  @override
  Future<Map<String, dynamic>> get(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    if (!path.contains('/notifications')) return {'blocked': false};
    queries.add(Map<String, dynamic>.from(query ?? const {}));
    return {'items': rows, 'total': rows.length};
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
  branchId: 'branch',
  permissions: ['notifications.read'],
);

List<Map<String, dynamic>> _makeRows(int count) => [
  for (var i = 1; i <= count; i++)
    {
      'id': 'n$i',
      'type': 'STOCK_BELOW_MINIMUM',
      'severity': i == 1 ? 'CRITICAL' : 'WARNING',
      'titleAr': 'تنبيه رقم $i',
      'titleEn': 'Alert $i',
      'bodyAr': 'المخزون أقل من الحد الأدنى للصنف IT-$i',
      'bodyEn': 'Stock below its minimum for IT-$i',
      'isRead': false,
      'createdAt': '2026-12-1${i % 9}T09:00:00.000Z',
    },
];

final _rows = _makeRows(6);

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
        home: const NotificationCenterScreen(),
      ),
    ),
  );
  await tester.pumpAndSettle();
  return client;
}

void main() {
  testWidgets('the filters and the count share one thin line', (tester) async {
    await _pump(tester);

    expect(find.text('التنبيهات: 6'), findsOneWidget);
    final count = tester.getCenter(find.text('التنبيهات: 6')).dy;
    final firstFilter = tester.getCenter(find.text('غير المقروءة')).dy;
    expect((count - firstFilter).abs(), lessThan(8));
  });

  testWidgets('the first alert starts higher up the screen', (tester) async {
    await _pump(tester);

    // The first alert used to start at 214.
    final first = tester.getTopLeft(find.text('تنبيه رقم 1'));
    expect(first.dy, lessThan(200));
  });

  testWidgets('changing a filter still asks the server for that status',
      (tester) async {
    final api = await _pump(tester);

    await tester.tap(find.text('غير المقروءة'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('المقروءة').last);
    await tester.pumpAndSettle();

    expect(api.queries.last['status'], 'READ');
  });

  testWidgets('nothing to show says so, and the count says zero',
      (tester) async {
    await _pump(tester, api: _Api(rows: const []));

    expect(find.text('التنبيهات: 0'), findsOneWidget);
    expect(find.text('لا توجد تنبيهات'), findsOneWidget);
  });
}
