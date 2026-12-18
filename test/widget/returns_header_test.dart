import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/invoicing/presentation/providers/invoice_providers.dart';
import 'package:erp_kayan/features/invoicing/presentation/screens/returns_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

/// «مرتجعات البيع»: a dense header that also says how many returns the table
/// holds, so the table starts higher and the count needs no line of its own.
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

const _rows = [
  {'id': 'r1', 'invoiceNumber': 'SR-000004', 'invoiceDate': '2026-12-16', 'status': 'posted', 'totalAmount': '450.0000'},
  {'id': 'r2', 'invoiceNumber': 'SR-000003', 'invoiceDate': '2026-12-14', 'status': 'draft', 'totalAmount': '120.0000'},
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
        home: const ReturnsScreen(kind: InvoiceKind.sales),
      ),
    ),
  );
  await tester.pumpAndSettle();
  return client;
}

void main() {
  testWidgets('the header says how many returns are on the table',
      (tester) async {
    await _pump(tester);

    expect(find.text('المرتجعات: 2'), findsOneWidget);
  });

  testWidgets('that line sits above the table', (tester) async {
    await _pump(tester);

    expect(
      tester.getTopLeft(find.text('المرتجعات: 2')).dy,
      lessThan(tester.getTopLeft(find.text('SR-000004')).dy),
    );
  });

  testWidgets('the status filter still narrows the table and the count',
      (tester) async {
    await _pump(tester);

    await tester.tap(find.text('كل الحالات'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('مُرحَّل').last);
    await tester.pumpAndSettle();

    expect(find.text('المرتجعات: 1'), findsOneWidget);
    expect(find.text('SR-000003'), findsNothing);
  });

  testWidgets('the new-return button is still in the header', (tester) async {
    await _pump(tester);

    expect(find.text('مرتجع مبيعات جديد'), findsOneWidget);
  });
}
