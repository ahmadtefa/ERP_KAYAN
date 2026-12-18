import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/cheques/presentation/cheques_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

/// «الشيكات»: the two filters and the count on one thin line under a dense
/// header, so the table starts higher.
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
  username: 'cashier',
  fullName: 'Cashier',
  companyId: 'c',
  branchId: 'b',
  isSuperAdmin: true,
);

// Field names are the ones the screen reads: direction, chequeNumber, bankName,
// partyAr/partyEn, dueDate, amount, status, overdue.
const _rows = [
  {'id': 'c1', 'direction': 'RECEIVED', 'chequeNumber': 'CH-1001', 'bankName': 'بنك مصر', 'partyAr': 'مؤسسة النور', 'dueDate': '2026-12-20', 'amount': '12500.0000', 'status': 'HELD', 'overdue': false},
  {'id': 'c2', 'direction': 'RECEIVED', 'chequeNumber': 'CH-1002', 'bankName': 'بنك القاهرة', 'partyAr': 'ورشة الأمل', 'dueDate': '2026-12-18', 'amount': '3400.0000', 'status': 'COLLECTED', 'overdue': false},
  {'id': 'c3', 'direction': 'ISSUED', 'chequeNumber': 'CH-1003', 'bankName': 'بنك مصر', 'partyAr': 'مورد الأمل', 'dueDate': '2026-12-15', 'amount': '800.0000', 'status': 'BOUNCED', 'overdue': true},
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
        home: const ChequesScreen(),
      ),
    ),
  );
  await tester.pumpAndSettle();
  return client;
}

void main() {
  testWidgets('the count sits on the same line as the filters', (tester) async {
    await _pump(tester);

    // Open is the default status: two of the three cheques are open.
    // Open is the default status, and only the held cheque counts as open.
    expect(find.text('الشيكات: 1'), findsOneWidget);
    // The chips wrap onto a second run at this width, so the count is checked
    // against the strip's first row rather than the chip's centre.
    final count = tester.getTopLeft(find.text('الشيكات: 1')).dy;
    final firstChip = tester.getTopLeft(find.byKey(const ValueKey('cheque-direction-ALL'))).dy;
    expect((count - firstChip).abs(), lessThan(20));
  });

  testWidgets('the line sits above the table', (tester) async {
    await _pump(tester);

    expect(
      tester.getTopLeft(find.text('الشيكات: 1')).dy,
      lessThan(tester.getTopLeft(find.text('CH-1001')).dy),
    );
  });

  testWidgets('changing a filter moves the count with the table',
      (tester) async {
    await _pump(tester);

    await tester.tap(find.text('كل الحالات'));
    await tester.pumpAndSettle();
    expect(find.text('الشيكات: 3'), findsOneWidget);

    await tester.tap(find.text('صادرة لموردين'));
    await tester.pumpAndSettle();
    expect(find.text('الشيكات: 1'), findsOneWidget);
    expect(find.text('CH-1001'), findsNothing);
  });
}
