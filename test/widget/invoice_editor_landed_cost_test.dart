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

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async => {'pricesIncludeTax': true};

  Object? refuse;
  String? postPath;
  Map<String, dynamic>? postBody;

  @override
  Future<Map<String, dynamic>> post(
    String path, {
    Object? body,
    String? idempotencyKey,
  }) async {
    postPath = path;
    postBody = Map<String, dynamic>.from(body! as Map);
    if (refuse != null) throw refuse!;
    return {'id': 'draft-id'};
  }

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async => [];
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  testWidgets(
    'purchase editor sends multiple named landed-cost charges and their total',
    (tester) async {
      tester.view.physicalSize = const Size(1600, 1000);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      final api = _FakeApiClient();
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            apiClientProvider.overrideWithValue(api),
            // The item picker reads the catalogue itself, so the same one
            // item is offered there.
            itemsProvider.overrideWith(
              (ref) async => [
                {
                  'id': 'item-1',
                  'code': 'ITEM-1',
                  'nameEn': 'Tracked item',
                  'nameAr': 'صنف مخزني',
                  'unit': 'piece',
                  'isActive': true,
                  'isStockTracked': true,
                  'taxRate': '0.0000',
                  'purchasePrice': '10.0000',
                },
              ],
            ),
            activeItemsProvider.overrideWith(
              (ref) async => [
                {
                  'id': 'item-1',
                  'code': 'ITEM-1',
                  'nameEn': 'Tracked item',
                  'nameAr': 'صنف مخزني',
                  'unit': 'piece',
                  'isActive': true,
                  'isStockTracked': true,
                  'taxRate': '0.0000',
                  'purchasePrice': '10.0000',
                },
              ],
            ),
            activeSuppliersProvider.overrideWith(
              (ref) async => [
                {
                  'id': 'supplier-1',
                  'code': 'SUP-1',
                  'nameEn': 'Test supplier',
                  'nameAr': 'مورد تجريبي',
                  'isActive': true,
                },
              ],
            ),
          ],
          child: MaterialApp(
            localizationsDelegates: AppLocalizations.localizationsDelegates,
            supportedLocales: AppLocalizations.supportedLocales,
            home: Builder(
              builder: (context) => Scaffold(
                body: Center(
                  child: TextButton(
                    onPressed: () => Navigator.of(context).push(
                      MaterialPageRoute<void>(
                        builder: (_) => const InvoiceEditorScreen(
                          kind: InvoiceKind.purchase,
                        ),
                      ),
                    ),
                    child: const Text('Open editor'),
                  ),
                ),
              ),
            ),
          ),
        ),
      );

      await tester.tap(find.text('Open editor'));
      await tester.pumpAndSettle();

      expect(find.byKey(const ValueKey('line-unit-0')), findsOneWidget);
      await tester.tap(find.byKey(const ValueKey('invoice-party')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('SUP-1 — Test supplier').last);
      await tester.pumpAndSettle();

      // The item is chosen from the picker the search button opens: the field
      // itself is a plain box, not a dropdown.
      await tester.tap(find.byIcon(Icons.search).last);
      await tester.pumpAndSettle();
      // The picker's row action is the last button in the dialog; its label
      // is the same word as the search button's tooltip, in either language.
      await tester.tap(find.byType(TextButton).last);
      await tester.pumpAndSettle();

      // A fixed invoice-wide discount travels independently of landed costs:
      // the discount reduces the goods value, the charges are added after it.
      // It sits under «Advanced options» now.
      await tester.tap(find.text('Advanced options'));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('document-discount')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Fixed amount').last);
      await tester.pumpAndSettle();
      await tester.enterText(
        find.byKey(const ValueKey('document-discount-value')),
        '5',
      );
      await tester.pump();
      // Fold the section back, as a person would, so the charge rows below
      // stay in view.
      await tester.tap(find.text('Advanced options'));
      await tester.pumpAndSettle();

      await tester.tap(find.text('Add charge'));
      await tester.pumpAndSettle();
      await tester.enterText(
        find.byKey(const ValueKey('landed-cost-description-0')),
        'Freight',
      );
      await tester.enterText(
        find.byKey(const ValueKey('landed-cost-amount-0')),
        '7.00',
      );
      await tester.pump();

      await tester.tap(find.text('Add charge'));
      await tester.pumpAndSettle();
      await tester.enterText(
        find.byKey(const ValueKey('landed-cost-description-1')),
        'Insurance',
      );
      await tester.enterText(
        find.byKey(const ValueKey('landed-cost-amount-1')),
        '3.00',
      );
      await tester.pump();

      await tester.enterText(find.byKey(const ValueKey('landed-cost-amount-0')), '-1');
      await tester.tap(find.text('Save'));
      await tester.pumpAndSettle();
      expect(api.postPath, isNull);
      expect(tester.widget<TextField>(find.byKey(const ValueKey('landed-cost-amount-0'))).decoration?.errorText, isNotNull);
      await tester.enterText(find.byKey(const ValueKey('landed-cost-amount-0')), '7.00');
      api.refuse = const ApiFailure('Validation failed', statusCode: 422,
        fieldErrors: {'landedCostCharges.1.amount': 'Charge amount rejected'});
      await tester.tap(find.text('Save'));
      await tester.pumpAndSettle();
      expect(tester.widget<TextField>(find.byKey(const ValueKey('landed-cost-amount-1'))).decoration?.errorText, 'Charge amount rejected');
      await tester.enterText(find.byKey(const ValueKey('landed-cost-amount-1')), '3.0');
      await tester.pump();
      expect(find.text('Charge amount rejected'), findsNothing);
      api.refuse = null;
      await tester.tap(find.text('Save'));
      await tester.pumpAndSettle();

      expect(api.postPath, '/purchases/invoices');
      expect(api.postBody?['discountType'], 'AMOUNT');
      expect(api.postBody?['discountAmount'], '5');
      expect(api.postBody?['landedCostAmount'], '10');
      expect(api.postBody?['landedCostCharges'], [
        {'description': 'Freight', 'amount': '7'},
        {'description': 'Insurance', 'amount': '3'},
      ]);
    },
  );

  testWidgets('sales editor submits independently taxed charges', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1600, 1050);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final api = _FakeApiClient();
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          apiClientProvider.overrideWithValue(api),
          activeItemsProvider.overrideWith((ref) async => []),
          activeCustomersProvider.overrideWith(
            (ref) async => [
              {'id': 'customer-1', 'code': 'CUS-1', 'nameEn': 'Test customer'},
            ],
          ),
        ],
        child: MaterialApp(
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: const InvoiceEditorScreen(kind: InvoiceKind.sales),
        ),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('invoice-party')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('CUS-1 — Test customer').last);
    await tester.pumpAndSettle();

    for (final (index, name, amount, tax) in [
      (0, 'Freight', '20', '14'),
      (1, 'Handling', '5', ''),
    ]) {
      await tester.tap(find.text('Add charge'));
      await tester.pumpAndSettle();
      await tester.enterText(
        find.byKey(ValueKey('landed-cost-description-$index')),
        name,
      );
      await tester.enterText(
        find.byKey(ValueKey('landed-cost-amount-$index')),
        amount,
      );
      await tester.enterText(
        find.byKey(ValueKey('landed-cost-tax-$index')),
        tax,
      );
      await tester.pump();
    }

    final total = find.text('27.80');
    await tester.scrollUntilVisible(
      total,
      160,
      scrollable: find.byType(Scrollable).first,
    );
    expect(total, findsOneWidget);
    api.refuse = const ApiFailure('Validation failed', statusCode: 422,
      fieldErrors: {'lines.1.unitPrice': 'Additional charge amount rejected'});
    await tester.tap(find.text('Save'));
    await tester.pumpAndSettle();
    expect(tester.widget<TextField>(find.byKey(const ValueKey('landed-cost-amount-1'))).decoration?.errorText,
      'Additional charge amount rejected');
    await tester.enterText(find.byKey(const ValueKey('landed-cost-amount-1')), '5.0');
    await tester.pump();
    expect(find.text('Additional charge amount rejected'), findsNothing);
    await tester.enterText(find.byKey(const ValueKey('landed-cost-amount-1')), '5');
    api.refuse = null;
    await tester.tap(find.text('Save'));
    await tester.pumpAndSettle();
    expect(api.postPath, '/sales/invoices');
    expect(api.postBody, isNot(contains('landedCostAmount')));
    expect(api.postBody?['lines'], [
      {
        'description': 'Freight',
        'isAdditionalCharge': true,
        'quantity': '1',
        'unitPrice': '20',
        'taxRate': '14',
      },
      {
        'description': 'Handling',
        'isAdditionalCharge': true,
        'quantity': '1',
        'unitPrice': '5',
        'taxRate': '0',
      },
    ]);
  });
}
