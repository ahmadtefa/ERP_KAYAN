import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/inventory/presentation/screens/inventory_reports_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:erp_kayan/core/platform/browser_actions.dart';
import 'package:erp_kayan/shared/widgets/download_feedback.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

/// Serves the catalogue the backend keeps in `catalogue()`, and one report per
/// slug in the `{slug, rows, totals?}` envelope every report returns.
class _ReportsApi extends ApiClient {
  _ReportsApi({
    this.failCatalogue = false,
    this.failReport = false,
    this.pdfAvailable = true,
    this.bilingual = false,
  })
    : super(
        AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'),
        FakeTokenStore(),
      );

  bool failCatalogue;
  bool failReport;

  /// Whether this installation can build a PDF itself, as the catalogue says.
  bool pdfAvailable;

  /// Whether the rows carry each name in both languages, as the real report
  /// does for the item and the warehouse.
  bool bilingual;
  final reportCalls = <String>[];
  final reportQueries = <Map<String, dynamic>?>[];
  @override
  Future<List<Map<String, dynamic>>> getList(String path, {Map<String, dynamic>? query}) async {
    if (path == '/inventory/warehouses') {
      return [
      {'id': 'wh-1', 'code': 'MAIN', 'nameEn': 'Main store', 'nameAr': 'Main'},
      {'id': 'wh-2', 'code': 'BR2', 'nameEn': 'Second store', 'nameAr': 'Second'},
      ];
    }
    return [];
  }


  @override
  Future<Map<String, dynamic>> get(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    if (path == '/inventory/reports') {
      if (failCatalogue) throw StateError('CATALOGUE_FAILED');
      return {
        'capabilities': {'pdf': pdfAvailable},
        'reports': [
          {
            'slug': 'balance-by-warehouse',
            'titleEn': 'Balance by warehouse',
            'titleAr': 'الرصيد حسب المخزن',
            'filters': ['warehouseId', 'itemId', 'categoryId'],
          },
          {
            'slug': 'expiring',
            'titleEn': 'Expiring soon',
            'titleAr': 'قرب انتهاء الصلاحية',
            'filters': ['days', 'warehouseId'],
          },
          {
            'slug': 'item-card',
            'titleEn': 'Item card',
            'titleAr': 'بطاقة الصنف',
            'filters': ['itemId', 'warehouseId', 'from', 'to'],
            'requires': ['itemId'],
          },
        ],
      };
    }
    reportCalls.add(path);
    reportQueries.add(query);
    if (failReport) throw StateError('REPORT_FAILED');
    if (path.endsWith('/expiring')) {
      return {
        'slug': 'expiring',
        'rows': [
          {
            'batchNumber': 'LOT-A',
            'itemCode': 'I-1',
            'quantity': '40.0000',
            'expiryDate': '2026-12-01',
          },
        ],
        'totals': {'lots': 1},
      };
    }
    final bilingual = this.bilingual;
    return {
      'slug': 'balance-by-warehouse',
      'rows': [
        {
          'warehouseCode': 'MAIN',
          'warehouseNameEn': 'Main store',
          if (bilingual) 'warehouseNameAr': 'المخزن الرئيسي',
          'itemCode': 'I-1',
          if (bilingual) 'itemNameEn': 'Item one',
          if (bilingual) 'itemNameAr': 'صنف أول',
          'quantity': '125.5000',
        },
        {
          'warehouseCode': 'BR2',
          'warehouseNameEn': 'Second store',
          if (bilingual) 'warehouseNameAr': 'المخزن الثاني',
          'itemCode': 'I-2',
          if (bilingual) 'itemNameEn': 'Item two',
          if (bilingual) 'itemNameAr': 'صنف ثان',
          'quantity': '7.0000',
        },
      ],
      'totals': {'quantity': '132.5000'},
    };
  }
}

void main() {
  Future<void> pump(
    WidgetTester tester,
    _ReportsApi api, {
    Locale locale = const Locale('en'),
    List<String> permissions = const [
      'inventory.stock.read',
      'inventory.export',
    ],
    Widget screen = const InventoryReportsScreen(),
  }) async {
    tester.view.physicalSize = const Size(1700, 1000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          apiClientProvider.overrideWithValue(api),
          currentUserProvider.overrideWithValue(
            AppUser(
              id: 'u',
              username: 'u',
              fullName: 'User',
              companyId: 'c',
              permissions: permissions,
            ),
          ),
        ],
        child: MaterialApp(
          locale: locale,
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: Scaffold(body: screen),
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  /// Opens the report menu and picks one by the name it is offered under.
  ///
  /// The names used to be a column of tiles down the side of the screen; they
  /// are now the items of one menu, so a name is only on screen once the menu
  /// is open.
  Future<void> chooseReport(WidgetTester tester, String name) async {
    await tester.tap(find.byKey(const ValueKey('inventory-report-picker')));
    await tester.pumpAndSettle();
    await tester.tap(find.text(name).last);
    await tester.pumpAndSettle();
  }

  testWidgets('builds its list from the server catalogue, not a local table', (
    tester,
  ) async {
    await pump(tester, _ReportsApi());
    expect(find.text('Balance by warehouse'), findsWidgets);
    await tester.tap(find.byKey(const ValueKey('inventory-report-picker')));
    await tester.pumpAndSettle();
    expect(find.text('Expiring soon'), findsWidgets);
    expect(tester.takeException(), isNull);
  });

  testWidgets('opens the first report without being asked to choose', (
    tester,
  ) async {
    final api = _ReportsApi();
    await pump(tester, api);
    expect(api.reportCalls, contains('/inventory/reports/balance-by-warehouse'));
    expect(find.text('MAIN'), findsOneWidget);
    expect(find.text('BR2'), findsOneWidget);
  });

  testWidgets('the columns use readable headings', (tester) async {
    await pump(tester, _ReportsApi());
    expect(find.text('Warehouse code'), findsOneWidget);
    expect(find.text('Item code'), findsOneWidget);
    expect(find.text('Quantity'), findsOneWidget);
  });

  testWidgets('the totals the report returns are shown', (tester) async {
    await pump(tester, _ReportsApi());
    expect(find.textContaining('Quantity: 132.5'), findsOneWidget);
    // The line names how many rows are on screen out of how many exist.
    expect(find.text('2 of 2 rows'), findsOneWidget);
  });

  testWidgets('choosing another report asks for that one', (tester) async {
    final api = _ReportsApi();
    await pump(tester, api);
    await chooseReport(tester, 'Expiring soon');
    expect(api.reportCalls, contains('/inventory/reports/expiring'));
    expect(find.text('LOT-A'), findsOneWidget);
    expect(find.text('MAIN'), findsNothing);
  });

  testWidgets('the export button appears only with the export grant', (
    tester,
  ) async {
    await pump(tester, _ReportsApi());
    expect(find.text('Export CSV'), findsOneWidget);
  });

  testWidgets('without the export grant the button is absent', (tester) async {
    await pump(
      tester,
      _ReportsApi(),
      permissions: const ['inventory.stock.read'],
    );
    expect(find.text('Balance by warehouse'), findsWidgets);
    expect(find.text('Export CSV'), findsNothing);
  });

  testWidgets('a failed catalogue offers a retry instead of a blank pane', (
    tester,
  ) async {
    await pump(tester, _ReportsApi(failCatalogue: true));
    expect(find.textContaining('CATALOGUE_FAILED'), findsNothing);
    expect(find.text('Retry'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('a failed report offers a retry without losing the catalogue', (
    tester,
  ) async {
    await pump(tester, _ReportsApi(failReport: true));
    expect(find.text('Balance by warehouse'), findsWidgets);
    expect(find.text('Retry'), findsWidgets);
    expect(tester.takeException(), isNull);
  });

  testWidgets('refresh reloads the selected report, not only its catalogue', (tester) async {
    final api = _ReportsApi();
    await pump(tester, api);
    await chooseReport(tester, 'Expiring soon');
    final before = api.reportCalls.where((p) => p.endsWith('/expiring')).length;
    await tester.tap(find.byTooltip('Refresh'));
    await tester.pumpAndSettle();
    expect(api.reportCalls.where((p) => p.endsWith('/expiring')).length, greaterThan(before));
  });

  testWidgets('warehouse scope apply, cancel and all-assigned send only intended filters', (tester) async {
    final api = _ReportsApi();
    await pump(tester, api);
    await tester.tap(find.text('All assigned warehouses'));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(CheckboxListTile, 'BR2 · Second store'));
    await tester.tap(find.text('Apply'));
    await tester.pumpAndSettle();
    expect(api.reportQueries.last, {'warehouseIds': 'wh-1', 'page': 1, 'pageSize': 50});
    await tester.tap(find.text('Warehouses: 1'));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(CheckboxListTile, 'BR2 · Second store'));
    await tester.tap(find.text('Cancel'));
    await tester.pumpAndSettle();
    expect(api.reportQueries.last, {'warehouseIds': 'wh-1', 'page': 1, 'pageSize': 50});
    await tester.tap(find.text('Warehouses: 1'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('All assigned'));
    await tester.pumpAndSettle();
    // Clearing the warehouse filter still asks for the page: the page is the
    // shape of every report request, not a filter.
    expect(api.reportQueries.last, {'page': 1, 'pageSize': 50});
  });

  testWidgets('an item opens its own card: the report is asked for that item', (
    tester,
  ) async {
    // What the item screen's two actions push.
    expect(
      itemReportRoute('item-card', 'item-42'),
      '/inventory/reports?report=item-card&itemId=item-42',
    );
    final api = _ReportsApi();
    await pump(
      tester,
      api,
      screen: const InventoryReportsScreen(
        initialReportSlug: 'item-card',
        initialItemId: 'item-42',
      ),
    );
    // The card was asked for, with the item the action named.
    expect(api.reportCalls.last, '/inventory/reports/item-card');
    expect(api.reportQueries.last?['itemId'], 'item-42');
  });

  testWidgets('Arabic reads the Arabic titles and mirrors', (tester) async {
    await pump(tester, _ReportsApi(), locale: const Locale('ar'));
    expect(find.text('الرصيد حسب المخزن'), findsWidgets);
    expect(find.text('Balance by warehouse'), findsNothing);
    expect(
      Directionality.of(tester.element(find.text('تقارير المخزون'))),
      TextDirection.rtl,
    );
  });

  testWidgets('the header names the module and offers a way back', (
    tester,
  ) async {
    await pump(tester, _ReportsApi());
    expect(find.text('Inventory reports'), findsOneWidget);
    expect(find.text('INVENTORY'), findsOneWidget);
    expect(find.byIcon(Icons.arrow_back_rounded), findsOneWidget);
  });

  testWidgets('Excel and PDF sit beside the CSV export', (tester) async {
    await pump(tester, _ReportsApi());
    expect(find.text('Export CSV'), findsOneWidget);
    expect(find.text('Excel'), findsOneWidget);
    expect(find.text('PDF'), findsOneWidget);
  });

  testWidgets('Excel asks for the workbook with the filters on screen', (
    tester,
  ) async {
    final asked = <String>[];
    downloadFileHandler = (request) async {
      asked.add(request.url);
      return null;
    };
    addTearDown(() => downloadFileHandler = downloadFile);
    await pump(tester, _ReportsApi());
    await tester.tap(find.text('All assigned warehouses'));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(CheckboxListTile, 'BR2 · Second store'));
    await tester.tap(find.text('Apply'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Excel'));
    await tester.pumpAndSettle();
    expect(asked, hasLength(1));
    expect(
      asked.single,
      contains('/inventory/reports/balance-by-warehouse/export.xlsx'),
    );
    // The file is the report the person is looking at, filters included.
    expect(asked.single, contains('warehouseIds=wh-1'));
    expect(asked.single, isNot(contains('/expiring/')));
  });

  testWidgets('PDF asks for the PDF when the server can build one', (
    tester,
  ) async {
    final files = <String>[];
    final pages = <String>[];
    downloadFileHandler = (request) async {
      files.add(request.url);
      return null;
    };
    openInNewTabHandler = (url) async => pages.add(url);
    addTearDown(() => downloadFileHandler = downloadFile);
    addTearDown(() => openInNewTabHandler = openInNewTab);
    await pump(tester, _ReportsApi());
    await tester.tap(find.text('PDF'));
    await tester.pumpAndSettle();
    expect(files.single, contains('/export.pdf'));
    expect(pages, isEmpty);
  });

  testWidgets('without a PDF builder the print page opens and says how to save', (
    tester,
  ) async {
    final pages = <String>[];
    openInNewTabHandler = (url) async => pages.add(url);
    addTearDown(() => openInNewTabHandler = openInNewTab);
    await pump(
      tester,
      _ReportsApi(pdfAvailable: false),
      locale: const Locale('ar'),
    );
    await tester.tap(find.text('PDF'));
    await tester.pumpAndSettle();
    expect(pages.single, contains('/inventory/reports/balance-by-warehouse/export.html'));
    // The page prints itself, so the person is one step from the file.
    expect(pages.single, contains('auto=true'));
    expect(find.textContaining('حفظ كـPDF'), findsOneWidget);
  });

  testWidgets('a refused print page is reported instead of a false success', (
    tester,
  ) async {
    openInNewTabHandler = (url) async =>
        throw const DownloadFailure('No web browser could be opened');
    addTearDown(() => openInNewTabHandler = openInNewTab);
    await pump(tester, _ReportsApi(pdfAvailable: false));
    await tester.tap(find.text('PDF'));
    await tester.pumpAndSettle();
    // No false success: the person is told the page did not open, and is not
    // told to print a page that never appeared.
    expect(find.textContaining('حفظ كـPDF'), findsNothing);
    expect(find.byType(AlertDialog), findsOneWidget);
  });

  testWidgets('Arabic names each column once and in Arabic', (tester) async {
    await pump(
      tester,
      _ReportsApi(bilingual: true),
      locale: const Locale('ar'),
    );
    // The name the report sends in both languages is one column, in Arabic.
    expect(find.text('المخزن'), findsOneWidget);
    expect(find.text('صنف أول'), findsOneWidget);
    expect(find.text('Main store'), findsNothing);
    expect(find.text('Item one'), findsNothing);
    // No heading is left in the server's own words.
    for (final heading in [
      'warehouseNameAr',
      'warehouseNameEn',
      'Warehouse name en',
      'itemNameEn',
      'Item name en',
    ]) {
      expect(find.text(heading), findsNothing, reason: heading);
    }
  });

  testWidgets('English keeps the English name and hides the Arabic one', (
    tester,
  ) async {
    await pump(tester, _ReportsApi(bilingual: true));
    expect(find.text('Warehouse'), findsOneWidget);
    expect(find.text('Item'), findsOneWidget);
    expect(find.text('Item name'), findsNothing);
    expect(find.text('المخزن الرئيسي'), findsNothing);
    expect(find.text('صنف أول'), findsNothing);
  });

  testWidgets('a PDF the server cannot build falls back to the print page', (
    tester,
  ) async {
    final files = <String>[];
    final pages = <String>[];
    downloadFileHandler = (request) async {
      files.add(request.url);
      throw const DownloadFailure('PDF_RENDER_E115');
    };
    openInNewTabHandler = (url) async => pages.add(url);
    addTearDown(() => downloadFileHandler = downloadFile);
    addTearDown(() => openInNewTabHandler = openInNewTab);
    await pump(
      tester,
      _ReportsApi(pdfAvailable: true),
      locale: const Locale('ar'),
    );
    await tester.tap(find.text('PDF'));
    await tester.pumpAndSettle();
    // It asked for the PDF, and when that failed it opened the page that
    // prints to the same file instead of leaving an error and no report.
    expect(files.single, contains('/export.pdf'));
    expect(pages.single, contains('/export.html'));
    expect(find.textContaining('حفظ كـPDF'), findsOneWidget);
    expect(find.byType(AlertDialog), findsNothing);
  });
}
