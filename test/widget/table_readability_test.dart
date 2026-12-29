import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/app/theme/design_tokens.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/common/presentation/providers/resource_providers.dart';
import 'package:erp_kayan/features/invoicing/presentation/providers/invoice_providers.dart';
import 'package:erp_kayan/features/invoicing/presentation/screens/invoice_editor_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:erp_kayan/shared/widgets/item_choice_label.dart';
import 'package:erp_kayan/shared/widgets/records_table.dart';
import 'package:erp_kayan/shared/widgets/table_stripes.dart';
import 'package:data_table_2/data_table_2.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

/// The three readability promises, proved on the real widgets:
///
///  * every list row is striped, and the selected row keeps its own colour in
///    both themes;
///  * the add-item bar stays in view under a long invoice, and the focus comes
///    back to its box after an add;
///  * an item's name wraps onto a second line and its whole text stays in a
///    tooltip.

class _FakeApi extends ApiClient {
  _FakeApi()
    : super(
        const AppConfig(
          environment: AppEnvironment.development,
          apiBaseUrl: 'https://test.invalid/api/v1',
          connectTimeout: Duration(seconds: 1),
          receiveTimeout: Duration(seconds: 1),
        ),
        FakeTokenStore(),
      );

  // The editor asks for the items' thumbnails once; an answer of "no pictures"
  // keeps the request from reaching a real connection and outliving the frame.
  @override
  Future<Map<String, dynamic>> get(
    String path, {
    Map<String, dynamic>? query,
  }) async => {'pictures': const <Object>[]};

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async => [];

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    if (path.startsWith('/inventory/items/by-barcode/')) {
      return {
        'matched': 'item',
        'unit': 'piece',
        'factor': '1.000000',
        'quantityPerScan': '1.000000',
        'quantityPerScanFitsLedgerScale': true,
        'salePrice': '210.0000',
        'purchasePrice': '190.0000',
        'item': _item(),
        'units': _item()['units'],
      };
    }
    return const {};
  }

  @override
  Future<Map<String, dynamic>> post(
    String path, {
    Object? body,
    String? idempotencyKey,
  }) async => {'id': 'invoice-1'};
}

/// One item whose name is long enough that a narrow column cannot hold it on
/// one line - the case the shop complained about.
const _longName = 'زيت عافية عباد الشمس للطهي بالعبوة الاقتصادية عبوة ٤ لتر';

Map<String, dynamic> _item() => {
  'id': 'item-oil',
  'code': 'OIL-4L',
  'nameEn': 'Afia sunflower cooking oil, family pack, 4 litres',
  'nameAr': _longName,
  'unit': 'piece',
  'isActive': true,
  'isStockTracked': true,
  'taxRate': '0.0000',
  'salePrice': '210.0000',
  'purchasePrice': '190.0000',
  'units': [
    {
      'id': 'unit-piece',
      'unit': 'piece',
      'factor': '1.000000',
      'isActive': true,
      'isBase': true,
      'salePrice': null,
      'isDefaultSale': true,
      'isDefaultPurchase': true,
    },
  ],
};

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  Widget wrap(Widget child, {ThemeData? theme}) => MaterialApp(
    localizationsDelegates: AppLocalizations.localizationsDelegates,
    supportedLocales: AppLocalizations.supportedLocales,
    theme: theme ?? AppTheme.light(),
    home: Scaffold(body: child),
  );

  group('striped rows', () {
    testWidgets('every second row is tinted and the selected row is not', (
      tester,
    ) async {
      await tester.pumpWidget(
        wrap(
          RecordsTable(
            columns: [
              ColumnSpec('الكود', value: (row) => row['code'] as String),
              ColumnSpec('الاسم', value: (row) => row['name'] as String),
            ],
            rows: const [
              {'code': 'A', 'name': 'صنف أول'},
              {'code': 'B', 'name': 'صنف تاني'},
              {'code': 'C', 'name': 'صنف تالت'},
              {'code': 'D', 'name': 'صنف رابع'},
            ],
            isSelected: (row) => row['code'] == 'C',
          ),
        ),
      );
      await tester.pumpAndSettle();

      final table = tester.widget<DataTable2>(find.byType(DataTable2));
      final states = <WidgetState>{};
      expect(
        table.rows[0].color!.resolve(states),
        isNull,
        reason: 'the first row shows the surface',
      );
      expect(table.rows[1].color!.resolve(states), AppColors.rowStripe);
      expect(
        table.rows[2].color!.resolve(states),
        AppColors.rowSelected,
        reason: 'the selected row keeps its colour over the stripe',
      );
      expect(table.rows[3].color!.resolve(states), AppColors.rowStripe);
      // The stripe is not a hairline: a reader has to see it.
      expect(
        AppColors.rowStripe,
        isNot(equals(AppColors.surface)),
        reason: 'a stripe the same colour as the surface is not a stripe',
      );
    });

    testWidgets('the dark theme has its own stripe and selected colour', (
      tester,
    ) async {
      await tester.pumpWidget(
        wrap(
          RecordsTable(
            columns: [
              ColumnSpec('الكود', value: (row) => row['code'] as String),
            ],
            rows: const [
              {'code': 'A'},
              {'code': 'B'},
            ],
            isSelected: (row) => row['code'] == 'A',
          ),
          theme: AppTheme.dark(),
        ),
      );
      await tester.pumpAndSettle();

      final table = tester.widget<DataTable2>(find.byType(DataTable2));
      expect(
        table.rows[0].color!.resolve(<WidgetState>{}),
        AppColors.darkRowSelected,
      );
      expect(
        table.rows[1].color!.resolve(<WidgetState>{}),
        AppColors.darkRowStripe,
      );
      expect(AppColors.darkRowStripe, isNot(equals(AppColors.rowStripe)));
    });

    testWidgets('a screen that builds its own DataRows inherits the stripe', (
      tester,
    ) async {
      late BuildContext captured;
      await tester.pumpWidget(
        wrap(
          Builder(
            builder: (context) {
              captured = context;
              return DataTable(
                columns: const [DataColumn(label: Text('x'))],
                rows: TableRowTint.rows(context, [
                  const DataRow(cells: [DataCell(Text('one'))]),
                  const DataRow(cells: [DataCell(Text('two'))]),
                ]),
              );
            },
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(TableRowTint.of(captured, 1), AppColors.rowStripe);
      expect(TableRowTint.of(captured, 0), isNull);
    });
  });

  group('the pinned add-item bar', () {
    Future<void> pumpEditor(
      WidgetTester tester, {
      InvoiceKind kind = InvoiceKind.sales,
    }) async {
      tester.view.physicalSize = const Size(1600, 900);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            apiClientProvider.overrideWithValue(_FakeApi()),
            activeItemsProvider.overrideWith((ref) async => [_item()]),
            activeCustomersProvider.overrideWith(
              (ref) async => [
                {
                  'id': 'customer-1',
                  'code': 'CUS-1',
                  'nameEn': 'Shop',
                  'nameAr': 'متجر',
                  'isActive': true,
                },
              ],
            ),
            activeSuppliersProvider.overrideWith(
              (ref) async => [
                {
                  'id': 'supplier-1',
                  'code': 'SUP-1',
                  'nameEn': 'Depot',
                  'nameAr': 'مخزن',
                  'isActive': true,
                },
              ],
            ),
          ],
          child: MaterialApp(
            localizationsDelegates: AppLocalizations.localizationsDelegates,
            supportedLocales: AppLocalizations.supportedLocales,
            theme: AppTheme.light(),
            home: InvoiceEditorScreen(kind: kind),
          ),
        ),
      );
      await tester.pumpAndSettle();
    }

    testWidgets('the bar stays in view while the invoice scrolls', (
      tester,
    ) async {
      await pumpEditor(tester);
      final box = find.byKey(const ValueKey('invoice-barcode'));
      expect(box, findsOneWidget);
      final before = tester.getRect(box);

      // Ten lines make the page taller than the window.
      for (var i = 0; i < 10; i++) {
        await tester.tap(find.byKey(const ValueKey('invoice-add-line')));
        await tester.pumpAndSettle();
      }
      await tester.drag(find.byType(ListView).first, const Offset(0, -900));
      await tester.pumpAndSettle();

      final after = tester.getRect(box);
      expect(
        after,
        before,
        reason: 'the add bar is pinned: scrolling must not move it',
      );
      expect(after.bottom, lessThanOrEqualTo(900));
    });

    testWidgets('Enter in the box adds a line and the focus comes back', (
      tester,
    ) async {
      await pumpEditor(tester);
      final box = find.byKey(const ValueKey('invoice-barcode'));
      await tester.tap(box);
      await tester.pumpAndSettle();
      await tester.enterText(box, 'OIL-4L');
      await tester.testTextInput.receiveAction(TextInputAction.done);
      await tester.pumpAndSettle();

      // The box is empty again and still has the cursor, ready for the next
      // scan without a click.
      final editable = find.descendant(
        of: box,
        matching: find.byType(EditableText),
      );
      expect(tester.widget<EditableText>(editable).controller.text, isEmpty);
      expect(
        find.byKey(const ValueKey('line-quantity-0')),
        findsOneWidget,
        reason: 'the scan added the line the operator was about to type',
      );
      expect(
        tester.widget<EditableText>(editable).focusNode.hasFocus,
        isTrue,
        reason: 'the scanner must be ready for the next label',
      );
    });

    testWidgets('the purchase invoice gets the same bar', (tester) async {
      await pumpEditor(tester, kind: InvoiceKind.purchase);
      expect(find.byKey(const ValueKey('invoice-add-line')), findsOneWidget);
      expect(find.byKey(const ValueKey('invoice-barcode')), findsOneWidget);
    });
  });

  group('an item name', () {
    testWidgets('wraps onto two lines and keeps the whole text in a tooltip', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(1600, 900);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            apiClientProvider.overrideWithValue(_FakeApi()),
            activeItemsProvider.overrideWith((ref) async => [_item()]),
            activeCustomersProvider.overrideWith((ref) async => const []),
            activeSuppliersProvider.overrideWith((ref) async => const []),
          ],
          child: MaterialApp(
            localizationsDelegates: AppLocalizations.localizationsDelegates,
            supportedLocales: AppLocalizations.supportedLocales,
            theme: AppTheme.light(),
            home: const InvoiceEditorScreen(kind: InvoiceKind.sales),
          ),
        ),
      );
      await tester.pumpAndSettle();

      await tester.drag(find.byType(ListView).first, const Offset(0, -700));
      await tester.pumpAndSettle();

      // Pick the item the way the operator does, from the dropdown.
      final dropdown = find.byKey(const ValueKey('item-choice-null')).first;
      await tester.ensureVisible(dropdown);
      await tester.pumpAndSettle();
      await tester.tap(dropdown);
      await tester.pumpAndSettle();
      await tester.tap(find.textContaining('OIL-4L').last);
      await tester.pumpAndSettle();

      // The closed field now holds the chosen name on two lines, in a plain
      // field rather than a dropdown's one-line display.
      expect(
        find.byType(ItemChoiceLabel),
        findsWidgets,
        reason: 'the invoice line names its item through the shared label',
      );
      final fieldBox = find.byKey(const ValueKey('item-choice-item-oil'));
      expect(fieldBox, findsOneWidget);
      final fieldText = find.descendant(
        of: fieldBox,
        matching: find.byType(Text),
      );
      expect(tester.widget<Text>(fieldText.first).maxLines, 2);
      final label = find.descendant(
        of: find.byType(ItemChoiceLabel).first,
        matching: find.byType(Text),
      );
      expect(tester.widget<Text>(label).maxLines, 2);
      final tooltip = tester.widget<Tooltip>(
        find.ancestor(of: label, matching: find.byType(Tooltip)).first,
      );
      // The tooltip carries the whole line the cell draws, name and code
      // together, whatever the app's language is.
      expect(tooltip.message, contains('OIL-4L'));
      expect(
        tooltip.message,
        contains('Afia sunflower cooking oil, family pack, 4 litres'),
      );
      expect(tooltip.message, tester.widget<Text>(label).data);
    });
  });
}
