import 'dart:async';

import 'package:erp_kayan/app/router/app_router.dart';
import 'package:erp_kayan/app/router/draft_exit_guard.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/error/failure.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/common/presentation/providers/resource_providers.dart';
import 'package:erp_kayan/features/quotations/presentation/screens/quotation_editor_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import 'test_harness.dart';

class _FakeApiClient extends ApiClient {
  _FakeApiClient()
    : super(
        const AppConfig(
          environment: AppEnvironment.development,
          apiBaseUrl: 'https://test.invalid/api/v1',
          connectTimeout: Duration(seconds: 1),
          receiveTimeout: Duration(seconds: 1),
        ),
        FakeTokenStore(),
      );

  String? postPath;
  Map<String, dynamic>? postBody;
  Map<String, dynamic>? objectResponse;
  Completer<Map<String, dynamic>>? pendingPost;

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async => objectResponse ?? const {};

  @override
  Future<Map<String, dynamic>> post(
    String path, {
    Object? body,
    String? idempotencyKey,
  }) async {
    postPath = path;
    postBody = Map<String, dynamic>.from(body! as Map);
    return pendingPost == null ? {'id': 'quotation-id'} : await pendingPost!.future;
  }

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async => [];
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('a quotation sends its subject, tax flag, tables and discounts', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1600, 1100);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final api = _FakeApiClient()..pendingPost = Completer<Map<String, dynamic>>();
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          apiClientProvider.overrideWithValue(api),
          itemsProvider.overrideWith((ref) async => [
            {
              'id': 'item-1',
              'code': 'ITEM-1',
              'nameEn': 'Widget',
              'nameAr': 'صنف',
              'unit': 'piece',
              'isActive': true,
              'isStockTracked': true,
              'taxRate': '0.0000',
              'salePrice': '100.0000',
            },
          ]),
          customersProvider.overrideWith((ref) async => [
            {
              'id': 'customer-1',
              'code': 'CUS-1',
              'nameEn': 'Test customer',
              'nameAr': 'عميل تجريبي',
              'isActive': true,
            },
          ]),
        ],
        child: MaterialApp.router(
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          routerConfig: GoRouter(
            initialLocation: '/new',
            routes: [
              GoRoute(
                path: '/new',
                onExit: (context,state) => ProviderScope.containerOf(context).read(draftExitGuardProvider).canLeave(state.pageKey),
                builder: (context, state) => QuotationEditorScreen(navigationKey:state.pageKey),
              ),
              GoRoute(
                path: AppRoutes.quotations,
                builder: (context, state) =>
                    const Scaffold(body: Text('quotation list')),
              ),
            ],
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    // Customer.
    await tester.tap(find.byType(DropdownButtonFormField<String>).first);
    await tester.pumpAndSettle();
    await tester.tap(find.text('CUS-1 — Test customer').last);
    await tester.pumpAndSettle();

    // Subject: the offer's own headline, independent of the customer name.
    await tester.enterText(
      find.byKey(const ValueKey('quotation-subject')),
      'Renewal offer',
    );
    await tester.pump();

    // Per-offer tax flag: this quotation prints no tax number even though the
    // company profile has one. The API field is showTaxId.
    // The signature and display options now sit below the items; bring them into view.
    await tester.scrollUntilVisible(
      find.byKey(const ValueKey('quotation-show-tax-number')),
      300,
      scrollable: find.byType(Scrollable).first,
    );
    await tester.tap(find.byKey(const ValueKey('quotation-show-tax-number')));
    await tester.pumpAndSettle();
    await tester.scrollUntilVisible(
      find.byKey(const ValueKey('edit-columns-0')),
      -300,
      scrollable: find.byType(Scrollable).first,
    );
    // Built is not on screen: bring the button fully into view before tapping it.
    await tester.ensureVisible(find.byKey(const ValueKey('edit-columns-0')));
    await tester.pumpAndSettle();

    // The offer's own column layout: rename the description header, hide the
    // origin column and move the total above the unit price.
    await tester.tap(find.byKey(const ValueKey('edit-columns-0')));
    await tester.pumpAndSettle();
    await tester.enterText(
      find.byKey(const ValueKey('column-label-en-description')),
      'Scope',
    );
    await tester.tap(find.byKey(const ValueKey('column-visible-countryOfOrigin')));
    await tester.pumpAndSettle();
    await tester.ensureVisible(
      find.byKey(const ValueKey('column-up-lineTotal')),
    );
    await tester.tap(find.byKey(const ValueKey('column-up-lineTotal')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('save-columns')));
    await tester.pumpAndSettle();

    // Table title and its own fixed discount.
    await tester.enterText(
      find.byKey(const ValueKey('quotation-table-title-0')),
      'Main table',
    );
    await tester.tap(find.byKey(const ValueKey('quotation-table-discount-0')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Fixed amount').last);
    await tester.pumpAndSettle();
    await tester.enterText(
      find.byKey(const ValueKey('quotation-table-discount-value-0')),
      '10',
    );
    await tester.pump();

    // Line: item, quantity and a line discount.
    await tester.tap(find.byKey(const ValueKey('quotation-item-null')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('ITEM-1 — Widget').last);
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const ValueKey('quotation-qty-0-0')), '3');
    await tester.enterText(
      find.byKey(const ValueKey('quotation-price-0-0')),
      '100',
    );
    await tester.pump();

    await tester.enterText(find.byKey(const ValueKey('quotation-qty-0-0')), '-1');
    await tester.tap(find.text('Save'));
    await tester.pumpAndSettle();
    expect(api.postPath, isNull);
    final qtyField = tester.widget<TextField>(find.byKey(const ValueKey('quotation-qty-0-0')));
    expect(qtyField.decoration?.errorText, isNotNull);
    await tester.enterText(find.byKey(const ValueKey('quotation-qty-0-0')), '3');
    await tester.enterText(find.byKey(const ValueKey('quotation-price-0-0')), '-10');
    await tester.tap(find.text('Save'));
    await tester.pumpAndSettle();
    expect(api.postPath, isNull);
    expect(tester.widget<TextField>(find.byKey(const ValueKey('quotation-price-0-0'))).decoration?.errorText, isNotNull);
    await tester.enterText(find.byKey(const ValueKey('quotation-price-0-0')), '100');
    await tester.enterText(find.byKey(const ValueKey('quotation-table-discount-value-0')), '999999');
    await tester.tap(find.text('Save'));
    await tester.pumpAndSettle();
    expect(api.postPath, isNull);
    expect(tester.widget<TextField>(find.byKey(const ValueKey('quotation-table-discount-value-0'))).decoration?.errorText, isNotNull);
    await tester.enterText(find.byKey(const ValueKey('quotation-table-discount-value-0')), '10');
    final rowRefusal = api.pendingPost!;
    await tester.tap(find.text('Save'));
    await tester.pump();
    rowRefusal.completeError(const ApiFailure('Validation failed', statusCode: 422,
      fieldErrors: {'tables.0.lines.0.unitPrice': 'Price rejected by server',
        'validUntil': 'Expiry date rejected by server'}));
    await tester.pumpAndSettle();
    expect(tester.widget<TextField>(find.byKey(const ValueKey('quotation-price-0-0'))).decoration?.errorText, 'Price rejected by server');
    await tester.scrollUntilVisible(find.text('Expiry date rejected by server'), -300,
      scrollable: find.byType(Scrollable).first);
    expect(find.text('Expiry date rejected by server'), findsOneWidget);
    await tester.ensureVisible(find.byKey(const ValueKey('quotation-price-0-0')));
    await tester.enterText(find.byKey(const ValueKey('quotation-price-0-0')), '100.0');
    await tester.pump();
    expect(find.text('Price rejected by server'), findsNothing);
    await tester.enterText(find.byKey(const ValueKey('quotation-price-0-0')), '100');
    api.pendingPost = Completer<Map<String, dynamic>>();
    await tester.tap(find.text('Save'));
    await tester.pump();
    final formLock = find.byKey(const Key('quotation-edit-lock'));
    expect(tester.widget<AbsorbPointer>(formLock).absorbing,isTrue);
    expect(api.postPath, '/sales/quotations');
    // The fake transport throws before sending; a real unknown outcome still
    // requires reconciliation rather than assuming a retry is safe.
    api.pendingPost!.completeError(StateError('internal diagnostic must not be displayed'));
    await tester.pumpAndSettle();
    expect(find.text('OK'),findsOneWidget);
    expect(find.textContaining('internal diagnostic'),findsNothing);
    await tester.tap(find.text('OK')); await tester.pumpAndSettle();
    expect(tester.widget<AbsorbPointer>(formLock).absorbing,isFalse);
    expect(find.byType(QuotationEditorScreen),findsOneWidget);
    api.pendingPost = null;
    await tester.tap(find.text('Save')); await tester.pumpAndSettle();

    expect(find.text('quotation list'),findsOneWidget);
    expect(api.postPath, '/sales/quotations');
    final body = api.postBody!;
    expect(body['subject'], 'Renewal offer');
    expect(body['showTaxId'], isFalse);
    expect(body['customerId'], 'customer-1');

    final columns = (body['columns'] as List).cast<Map>();
    expect(columns, hasLength(6));
    final byKey = {for (final column in columns) column['key']: column};
    expect(byKey['description']!['labelEn'], 'Scope');
    expect(byKey['countryOfOrigin']!['visible'], isFalse);
    expect(
      columns.map((column) => column['key']).toList(),
      ['description', 'countryOfOrigin', 'unit', 'quantity', 'lineTotal', 'unitPrice'],
    );

    final tables = (body['tables'] as List).cast<Map>();
    expect(tables, hasLength(1));
    expect(tables.single['title'], 'Main table');
    // The layout travels with its table as well as at the top level.
    final tableColumns = (tables.single['columns'] as List).cast<Map>();
    expect(
      tableColumns.map((column) => column['key']).toList(),
      ['description', 'countryOfOrigin', 'unit', 'quantity', 'lineTotal', 'unitPrice'],
    );
    expect(tables.single['discountType'], 'AMOUNT');
    expect(tables.single['discountAmount'], '10');

    final lines = (tables.single['lines'] as List).cast<Map>();
    expect(lines, hasLength(1));
    expect(lines.single['itemId'], 'item-1');
    expect(lines.single['quantity'], '3');
    expect(lines.single['unitPrice'], '100');
  });
}
