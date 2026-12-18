import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/data/presentation/providers/data_providers.dart'
    show exportCapabilitiesProvider, ExportCapabilities;
import 'package:erp_kayan/features/invoicing/presentation/providers/invoice_providers.dart';
import 'package:erp_kayan/features/invoicing/presentation/screens/invoice_list_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

/// «فواتير البيع»: a dense header and one thin line that says how many invoices
/// the table is showing, so the list starts higher up the screen.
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
  {
    'id': 'i1',
    'invoiceNumber': 'SI-000001',
    'invoiceDate': '2026-12-01',
    'status': 'posted',
    'totalAmount': '1200.0000',
    'party': {'nameAr': 'مؤسسة النور', 'nameEn': 'Al Nour'},
  },
  {
    'id': 'i2',
    'invoiceNumber': 'SI-000002',
    'invoiceDate': '2026-12-02',
    'status': 'draft',
    'totalAmount': '300.0000',
    'party': {'nameAr': 'ورشة الأمل', 'nameEn': 'Al Amal'},
  },
  {
    'id': 'i3',
    'invoiceNumber': 'SI-000003',
    'invoiceDate': '2026-12-03',
    'status': 'posted',
    'totalAmount': '50.0000',
    'party': {'nameAr': 'مؤسسة النور', 'nameEn': 'Al Nour'},
  },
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
        exportCapabilitiesProvider.overrideWith(
          (ref) async => ExportCapabilities.unknown,
        ),
      ],
      child: MaterialApp(
        locale: const Locale('ar'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: const Scaffold(body: InvoiceListScreen(kind: InvoiceKind.sales)),
      ),
    ),
  );
  await tester.pumpAndSettle();
  return client;
}

void main() {
  testWidgets('one thin line says how many invoices are on the table',
      (tester) async {
    await _pump(tester);

    expect(find.text('الفواتير: 3'), findsOneWidget);
  });

  testWidgets('the line sits above the table it describes', (tester) async {
    await _pump(tester);

    final line = tester.getTopLeft(find.text('الفواتير: 3')).dy;
    final firstRow = tester.getTopLeft(find.text('SI-000001')).dy;
    expect(line, lessThan(firstRow));
  });

  testWidgets('the status filter still narrows the table and the count',
      (tester) async {
    await _pump(tester);

    await tester.tap(find.text('كل الحالات'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('مُرحَّل').last);
    await tester.pumpAndSettle();

    expect(find.text('الفواتير: 2'), findsOneWidget);
    expect(find.text('SI-000002'), findsNothing);
  });

  testWidgets('an empty list still says what to do next', (tester) async {
    await _pump(tester, api: _Api(rows: const []));

    expect(find.text('الفواتير: 0'), findsOneWidget);
    expect(find.textContaining('لا توجد فواتير بيع بعد'), findsOneWidget);
  });
}
