import 'dart:io';

import 'package:erp_kayan/app/router/app_router.dart';
import 'package:erp_kayan/app/shell/erp_shell.dart';
import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/json/json_utils.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/accounting/presentation/providers/chart_of_accounts_providers.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/dashboard/presentation/providers/dashboard_providers.dart';
import 'package:erp_kayan/features/dashboard/presentation/screens/dashboard_screen.dart';
import 'package:erp_kayan/features/invoicing/presentation/providers/invoice_providers.dart';
import 'package:erp_kayan/features/notifications/presentation/screens/notification_center_screen.dart';
import 'package:erp_kayan/features/invoicing/presentation/screens/invoice_list_screen.dart';
import 'package:erp_kayan/features/parties/presentation/screens/parties_screen.dart';
import 'package:erp_kayan/features/settings/presentation/providers/company_providers.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import '../widget/test_harness.dart';
import 'screenshot_fixtures.dart';
import '../support/golden_tolerance.dart';

/// Design screenshots, rendered from the real screens.
///
/// The normal CI job compares the current rendering to separately reviewed
/// committed goldens. A separate diagnostic job may render synthetic preview
/// images, but never updates the expected images used by that comparison.
class _FakeApiClient extends ApiClient {
  _FakeApiClient()
    : super(AppConfig.forLocalServer('http://screenshot.invalid'), FakeTokenStore());

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    return switch (path) {
      '/parties/customers' => _customers,
      '/sales/invoices' => _invoices,
      _ => const <Map<String, dynamic>>[],
    };
  }

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async => const <String, dynamic>{};
}

const _customers = <Map<String, dynamic>>[
  {
    'id': 'c1',
    'code': 'CUS-001',
    'nameEn': 'Noor Trading',
    'nameAr': 'شركة النور للتجارة',
    'phone': '+20 100 000 0001',
    'email': 'sales@noor.example',
    'creditLimit': '250000.0000',
    'isActive': true,
  },
  {
    'id': 'c2',
    'code': 'CUS-002',
    'nameEn': 'Delta Engineering',
    'nameAr': 'دلتا للهندسة والمقاولات',
    'phone': '+20 100 000 0002',
    'email': 'buyer@delta.example',
    'creditLimit': '500000.0000',
    'isActive': true,
  },
  {
    'id': 'c3',
    'code': 'CUS-003',
    'nameEn': 'Misr Foods',
    'nameAr': 'مصر للأغذية',
    'phone': '+20 100 000 0003',
    'email': 'orders@misr.example',
    'creditLimit': '0.0000',
    'isActive': false,
  },
];

const _invoices = <Map<String, dynamic>>[
  {
    'id': 'i1',
    'invoiceNumber': 'SI-2026-0042',
    'invoiceDate': '2026-10-12',
    'status': 'posted',
    'totalAmount': '125000.0000',
    'grossProfit': '21000.0000',
    'customer': {'nameEn': 'Noor Trading', 'nameAr': 'شركة النور للتجارة'},
  },
  {
    'id': 'i2',
    'invoiceNumber': 'SI-2026-0043',
    'invoiceDate': '2026-10-14',
    'status': 'draft',
    'totalAmount': '86400.0000',
    'grossProfit': '9800.0000',
    'customer': {'nameEn': 'Delta Engineering', 'nameAr': 'دلتا للهندسة'},
  },
  {
    'id': 'i3',
    'invoiceNumber': 'SI-2026-0044',
    'invoiceDate': '2026-10-15',
    'status': 'posted',
    'totalAmount': '43250.0000',
    'grossProfit': '6100.0000',
    'customer': {'nameEn': 'Misr Foods', 'nameAr': 'مصر للأغذية'},
  },
];


final Json _summary = <String, dynamic>{
  'allowedSections': <String>[
    'sales',
    'purchases',
    'revenue',
    'profit',
    'cash',
    'movements',
    'receivables',
    'payables',
    'stock',
    'charts',
    'top',
    'recent',
  ],
  'from': '2026-01-01',
  'to': '2026-10-15',
  'hasData': true,
  'documentsInPeriod': 12,
  'sales': <String, dynamic>{
    'total': '150000.0000',
    'net': '130434.7826',
    'tax': '19565.2174',
    'invoices': 8,
    'returns': <String, dynamic>{'total': '0.0000', 'net': '0.0000', 'count': 0},
  },
  'purchases': <String, dynamic>{
    'total': '90000.0000',
    'net': '78260.8696',
    'tax': '11739.1304',
    'invoices': 4,
    'notes': <String, dynamic>{'total': '0.0000', 'count': 0},
  },
  'receipts': <String, dynamic>{'total': '120000.0000', 'vouchers': 6},
  'payments': <String, dynamic>{'total': '70000.0000', 'vouchers': 3},
  'revenue': '130434.7826',
  'expenses': '110000.0000',
  'costOfSales': '80000.0000',
  'operatingExpenses': '30000.0000',
  'grossProfit': '50434.7826',
  'grossResult': '20434.7826',
  'profitIncomplete': false,
  'zeroCostSales': <String, dynamic>{'lines': 0, 'items': 0},
  'cashPosition': '55000.0000',
  'cashAccounts': <Map<String, dynamic>>[
    <String, dynamic>{
      'id': 'ca-1',
      'code': 'CASH-1',
      'nameAr': 'الخزينة الرئيسية',
      'nameEn': 'Main cash box',
      'kind': 'CASH',
      'balance': '55000.0000',
    },
  ],
  'receivables': '30000.0000',
  'payables': '20000.0000',
  'overdue': <String, dynamic>{'total': '5000.0000', 'invoices': 1},
  'outstanding': <String, dynamic>{'total': '30000.0000', 'invoices': 3},
  'parties': <String, dynamic>{
    'customers': <String, dynamic>{'count': 12, 'active': 10},
    'suppliers': <String, dynamic>{'count': 5, 'active': 5},
  },
  'stock': <String, dynamic>{
    'value': '80000.0000',
    'itemsInStock': 40,
    'negativeBalances': 0,
    'needsReorder': 2,
  },
  'topCustomers': <Map<String, dynamic>>[
    <String, dynamic>{
      'id': 'c-1',
      'nameAr': 'شركة النور',
      'nameEn': 'Noor Co',
      'total': '60000.0000',
      'invoices': 3,
    },
  ],
  'topItems': <Map<String, dynamic>>[
    <String, dynamic>{
      'id': 'i-1',
      'nameAr': 'منتج ألف',
      'nameEn': 'Product Alpha',
      'quantity': '120.0000',
      'total': '40000.0000',
    },
  ],
  'recentDocuments': <Map<String, dynamic>>[],
};

final Json _monthly = <String, dynamic>{
  'from': '2025-11-01',
  'months': <Map<String, dynamic>>[
    for (var index = 0; index < 12; index += 1)
      <String, dynamic>{
        'month': '2026-${((index % 12) + 1).toString().padLeft(2, '0')}',
        'sales': '${(index + 1) * 1000}.0000',
        'salesCount': index + 1,
        'purchases': '${(index + 1) * 400}.0000',
        'purchasesCount': index,
        'receipts': '0.0000',
        'payments': '0.0000',
        'revenue': '${(index + 1) * 1100}.0000',
        'expenses': '${(index + 1) * 300}.0000',
        'result': '${(index + 1) * 800}.0000',
      },
  ],
};

/// The test runner defaults to Ahem and does not load application fonts. Load
/// the exact bundled files and Flutter SDK icon font rather than accepting
/// unreadable boxes or a machine-dependent system fallback as a golden.
Future<void> _loadScreenshotFonts() async {
  final loader = FontLoader('IBMPlexSansArabic');
  for (final weight in ['Regular', 'Medium', 'SemiBold', 'Bold']) {
    final bytes = await File(
      'assets/fonts/IBMPlexSansArabic-$weight.ttf',
    ).readAsBytes();
    loader.addFont(Future.value(ByteData.sublistView(bytes)));
  }
  await loader.load();

  final roots = <String>{
    ?Platform.environment['FLUTTER_ROOT'],
    for (final part in (Platform.environment['PATH'] ?? '').split(
      Platform.isWindows ? ';' : ':',
    ))
      if (part.isNotEmpty) File(part).parent.path,
  };
  File? icons;
  for (final root in roots) {
    final candidate = File(
      '$root/bin/cache/artifacts/material_fonts/MaterialIcons-Regular.otf',
    );
    if (await candidate.exists()) {
      icons = candidate;
      break;
    }
  }
  if (icons == null) {
    throw StateError('Flutter SDK MaterialIcons font is required for screenshot tests');
  }
  final iconBytes = await icons.readAsBytes();
  final iconLoader = FontLoader('MaterialIcons')
    ..addFont(Future.value(ByteData.sublistView(iconBytes)));
  await iconLoader.load();
}

Future<void> _pumpShot(
  WidgetTester tester, {
  required String route,
  required Widget child,
}) async {
  tester.view.physicalSize = const Size(1440, 900);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(() {
    tester.view.resetPhysicalSize();
    tester.view.resetDevicePixelRatio();
  });

  final router = GoRouter(
    initialLocation: route,
    routes: [
      GoRoute(
        path: route,
        builder: (context, state) =>
            ErpShell(currentPath: route, child: child),
      ),
    ],
  );

  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        tokenStoreProvider.overrideWithValue(FakeTokenStore()),
        authRepositoryProvider.overrideWithValue(FakeAuthRepository()),
        apiClientProvider.overrideWithValue(_FakeApiClient()),
        currentUserProvider.overrideWithValue(screenshotAdmin),
        chartOfAccountsProvider.overrideWith(
          FakeChartOfAccountsController.new,
        ),
        companyProfileProvider.overrideWith(FakeCompanyProfileController.new),
        branchesProvider.overrideWith(FakeBranchesController.new),
        dashboardSummaryProvider.overrideWith((ref) async => _summary),
        dashboardMonthlyProvider.overrideWith((ref) async => _monthly),
        // The bell and the dashboard panel are part of the picture, but this
        // fixture must not reach the network to draw it: two fixed alerts, so
        // the screenshot shows the badge and the panel without a live server.
        notificationCountProvider.overrideWith((ref) async => 2),
        notificationFeedProvider.overrideWith(
          (ref) async => <Json>[_screenshotAlert1, _screenshotAlert2],
        ),
      ],
      child: MaterialApp.router(
        debugShowCheckedModeBanner: false,
        locale: const Locale('ar'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        theme: AppTheme.light(),
        routerConfig: router,
      ),
    ),
  );
  await tester.pumpAndSettle();
  // Decode the actual bundled logo before capturing the first screen too;
  // otherwise later screenshots see a warmed cache while the first is blank.
  await tester.runAsync(() async {
    await precacheImage(
      const AssetImage('1.png'),
      tester.element(find.byType(MaterialApp)),
    );
  });
  await tester.pumpAndSettle();
  expect(find.byWidgetPredicate((widget) => widget is ListTile && widget.selected), findsNothing);

}

const Json _screenshotAlert1 = <String, dynamic>{
  'id': 'n1',
  'type': 'INVOICE_OVERDUE',
  'severity': 'CRITICAL',
  'titleEn': 'Invoice SI-1042 is 12 day(s) overdue',
  'titleAr': 'الفاتورة SI-1042 متأخرة 12 يوم',
  'actionPath': '/sales/invoices?invoice=si-1042',
  'isRead': false,
};

const Json _screenshotAlert2 = <String, dynamic>{
  'id': 'n2',
  'type': 'STOCK_EXPIRY_SOON',
  'severity': 'WARNING',
  'titleEn': 'Carton 12 is expiring in 9 days',
  'titleAr': 'كرتونة 12 تنتهي خلال 9 أيام',
  'actionPath': '/inventory/batches?batch=b-12',
  'isRead': false,
};

void main() {
  allowNearEnoughGoldens('test/screenshots/design_screenshots_test.dart');

  TestWidgetsFlutterBinding.ensureInitialized();

  setUpAll(_loadScreenshotFonts);

  testWidgets('screenshot: dashboard inside the shell (Arabic RTL)', (
    tester,
  ) async {
    await _pumpShot(
      tester,
      route: AppRoutes.dashboard,
      child: const DashboardScreen(),
    );
    // The cards now carry the figures before tax, so these are the pre-tax
    // sales and purchases of the fixture, not the tax-inclusive totals.
    expect(find.text('130,435'), findsOneWidget);
    expect(find.text('78,261'), findsOneWidget);
    await expectLater(
      find.byType(MaterialApp),
      matchesGoldenFile('goldens/dashboard_ar.png'),
    );
  });

  testWidgets('screenshot: customers section selected (Arabic RTL)', (
    tester,
  ) async {
    await _pumpShot(
      tester,
      route: AppRoutes.customers,
      child: const PartiesScreen(kind: PartyKind.customer),
    );
    expect(find.text('CUS-001'), findsOneWidget);
    expect(find.text('شركة النور للتجارة'), findsOneWidget);
    await expectLater(
      find.byType(MaterialApp),
      matchesGoldenFile('goldens/customers_ar.png'),
    );
  });

  testWidgets('screenshot: sales invoices section selected (Arabic RTL)', (
    tester,
  ) async {
    await _pumpShot(
      tester,
      route: AppRoutes.salesInvoices,
      child: const InvoiceListScreen(kind: InvoiceKind.sales),
    );
    expect(find.text('SI-2026-0042'), findsOneWidget);
    expect(find.text('شركة النور للتجارة'), findsOneWidget);
    await expectLater(
      find.byType(MaterialApp),
      matchesGoldenFile('goldens/sales_invoices_ar.png'),
    );
  });
}
