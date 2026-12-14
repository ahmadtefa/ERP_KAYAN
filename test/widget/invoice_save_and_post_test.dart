import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/error/failure.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/common/presentation/providers/resource_providers.dart';
import 'package:erp_kayan/features/invoicing/presentation/providers/invoice_providers.dart';
import 'package:erp_kayan/features/invoicing/presentation/screens/invoice_editor_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

/// One press of «حفظ وترحيل» saves the invoice and posts it, and a refused
/// posting leaves the saved draft in place with the reason on screen.
class _Api extends ApiClient {
  _Api()
    : super(
        const AppConfig(
          environment: AppEnvironment.development,
          apiBaseUrl: 'https://test.invalid/api/v1',
          connectTimeout: Duration(seconds: 1),
          receiveTimeout: Duration(seconds: 1),
        ),
        FakeTokenStore(),
      );

  final calls = <String>[];
  final bodies = <Map<String, dynamic>>[];

  /// The refusal the posting answers with, when the test wants one.
  Failure? postRefusal;

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async => const [];

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async => const {};

  @override
  Future<Map<String, dynamic>> post(
    String path, {
    Object? body,
    String? idempotencyKey,
  }) async {
    calls.add('POST $path');
    if (body is Map<String, dynamic>) bodies.add(body);
    if (path.endsWith('/post')) {
      final refusal = postRefusal;
      if (refusal != null) throw refusal;
      return {'status': 'posted'};
    }
    return {'id': 'inv-1', 'status': 'draft'};
  }

  @override
  Future<Map<String, dynamic>> put(
    String path, {
    Object? body,
    String? idempotencyKey,
  }) async {
    calls.add('PUT $path');
    if (body is Map<String, dynamic>) bodies.add(body);
    return {'id': 'inv-1', 'status': 'draft'};
  }
}

const _warehouses = [
  {
    'id': 'wh-1',
    'code': 'KDM-MAIN',
    'nameAr': 'المخزن الرئيسي',
    'nameEn': 'Main store',
    'isDefault': true,
    'isActive': true,
  },
  {
    'id': 'wh-2',
    'code': 'KDM-2',
    'nameAr': 'مخزن الفرع الثاني',
    'nameEn': 'Second store',
    'isDefault': false,
    'isActive': true,
  },
];

Future<_Api> _open(WidgetTester tester, {bool withWarehouses = true}) async {
  tester.view.physicalSize = const Size(1600, 1100);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  final api = _Api();
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        apiClientProvider.overrideWithValue(api),
        activeItemsProvider.overrideWith((ref) async => const []),
        activeCustomersProvider.overrideWith(
          (ref) async => const [
            {'id': 'cust-1', 'code': 'C-001', 'nameAr': 'العميل الأول', 'isActive': true},
          ],
        ),
        activeSuppliersProvider.overrideWith((ref) async => const []),
        warehousesProvider.overrideWith(
          (ref) async => withWarehouses ? _warehouses : const [],
        ),
      ],
      child: MaterialApp(
        locale: const Locale('ar'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: const InvoiceEditorScreen(kind: InvoiceKind.sales),
      ),
    ),
  );
  await tester.pumpAndSettle();
  await tester.tap(find.byKey(const ValueKey('invoice-party')));
  await tester.pumpAndSettle();
  await tester.tap(find.text('C-001 — العميل الأول').last);
  await tester.pumpAndSettle();
  await tester.enterText(find.byKey(const ValueKey('line-quantity-0')), '1');
  await tester.enterText(find.byKey(const ValueKey('line-price-0')), '2000');
  await tester.pump();
  return api;
}

void main() {
  testWidgets('save and post does both in one press, in that order', (tester) async {
    final api = await _open(tester);

    await tester.tap(find.text('حفظ وترحيل'));
    await tester.pumpAndSettle();

    expect(api.calls, ['POST /sales/invoices', 'POST /sales/invoices/inv-1/post']);
    expect(find.text('حفظ وترحيل'), findsNothing, reason: 'the screen closes once the invoice is posted');
  });

  testWidgets('a refused posting keeps the saved draft and says why', (tester) async {
    final api = await _open(tester);
    api.postRefusal = const ApiFailure(
      'synthetic server body that must not be shown',
      statusCode: 400,
      code: 'SALES_ZERO_COST_ITEM',
      params: {'line': '1', 'code': 'ACC-003'},
    );

    await tester.tap(find.text('حفظ وترحيل'));
    await tester.pumpAndSettle();

    expect(api.calls, ['POST /sales/invoices', 'POST /sales/invoices/inv-1/post']);
    // The draft is saved, the screen stays on it, and the reason is named.
    expect(find.text('حفظ وترحيل'), findsOneWidget);
    expect(find.textContaining('تكلفة الصنف'), findsOneWidget);
    expect(find.textContaining('ACC-003'), findsOneWidget);
    expect(find.textContaining('SALES_ZERO_COST_ITEM'), findsOneWidget);
    expect(find.textContaining('synthetic server body'), findsNothing);

    // Pressing again updates the same draft instead of creating a second one.
    api.postRefusal = null;
    await tester.tap(find.text('حسنًا'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('حفظ وترحيل'));
    await tester.pumpAndSettle();
    expect(api.calls, [
      'POST /sales/invoices',
      'POST /sales/invoices/inv-1/post',
      'PUT /sales/invoices/inv-1',
      'POST /sales/invoices/inv-1/post',
    ]);
  });

  testWidgets('the branch default warehouse is filled in and sent', (tester) async {
    final api = await _open(tester);

    expect(find.text('KDM-MAIN — المخزن الرئيسي'), findsOneWidget);
    await tester.tap(find.text('حفظ'));
    await tester.pumpAndSettle();
    expect(api.bodies.single['warehouseId'], 'wh-1');
  });

  testWidgets('the warehouse can be changed before saving', (tester) async {
    final api = await _open(tester);

    await tester.tap(find.byKey(const ValueKey('invoice-warehouse')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('KDM-2 — مخزن الفرع الثاني').last);
    await tester.pumpAndSettle();
    await tester.tap(find.text('حفظ'));
    await tester.pumpAndSettle();
    expect(api.bodies.single['warehouseId'], 'wh-2');
  });

  testWidgets('without a warehouse list the invoice still saves and names none', (tester) async {
    final api = await _open(tester, withWarehouses: false);

    await tester.tap(find.text('حفظ'));
    await tester.pumpAndSettle();
    expect(api.bodies.single, isNot(contains('warehouseId')));
  });

  testWidgets('the rare fields are folded away until asked for', (tester) async {
    await _open(tester);

    expect(find.text('خيارات متقدمة'), findsOneWidget);
    expect(find.text('كاش'), findsNothing);
    await tester.tap(find.text('خيارات متقدمة'));
    await tester.pumpAndSettle();
    expect(find.text('كاش'), findsOneWidget);
  });
}
