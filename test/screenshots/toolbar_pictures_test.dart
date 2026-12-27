import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/shell/erp_shell.dart';
import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/json/json_utils.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/accounting/presentation/providers/chart_of_accounts_providers.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/inventory/presentation/screens/items_screen.dart';
import 'package:erp_kayan/features/invoicing/presentation/providers/invoice_providers.dart';
import 'package:erp_kayan/features/invoicing/presentation/screens/invoice_list_screen.dart';
import 'package:erp_kayan/features/parties/presentation/screens/parties_screen.dart';
import 'package:erp_kayan/features/reports/presentation/reports_screen.dart';
import 'package:erp_kayan/features/settings/presentation/providers/company_providers.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import '../widget/test_harness.dart';
import 'screenshot_fixtures.dart';

/// Pictures of the list screens' toolbars, rendered from the real screens.
///
/// The toolbar is what a customer complained about: the search box, the
/// filters and the buttons that act on the list took more room than the list
/// itself. These renders are the before and after of that complaint; they are
/// evidence for a person to look at, not a golden comparison.
class _Api extends ApiClient {
  _Api()
    : super(
        AppConfig.forLocalServer('http://screenshot.invalid/api/v1'),
        FakeTokenStore(),
      );

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async => switch (path) {
    '/parties/customers' => _customers,
    '/parties/suppliers' => _suppliers,
    '/inventory/items' => _items,
    '/sales/invoices' => _invoices,
    _ => const <Map<String, dynamic>>[],
  };

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async => switch (path) {
    '/reports/customer-classification' => _classification,
    _ => const <String, dynamic>{},
  };
}

const _customers = <Map<String, dynamic>>[
  {
    'id': 'c1',
    'code': 'CUS-001',
    'nameEn': 'Noor Trading',
    'nameAr': 'شركة النور للتجارة',
    'phone': '+20 100 000 0001',
    'creditLimit': '250000.0000',
    'isActive': true,
  },
  {
    'id': 'c2',
    'code': 'CUS-002',
    'nameEn': 'Delta Engineering',
    'nameAr': 'دلتا للهندسة والمقاولات',
    'phone': '+20 100 000 0002',
    'creditLimit': '500000.0000',
    'isActive': true,
  },
  {
    'id': 'c3',
    'code': 'CUS-003',
    'nameEn': 'Misr Foods',
    'nameAr': 'مصر للأغذية',
    'phone': '+20 100 000 0003',
    'creditLimit': '0.0000',
    'isActive': false,
  },
  {
    'id': 'c4',
    'code': 'CUS-004',
    'nameEn': 'Sphinx Cement',
    'nameAr': 'سفنكس للأسمنت',
    'phone': '+20 100 000 0004',
    'creditLimit': '120000.0000',
    'isActive': true,
  },
  {
    'id': 'c5',
    'code': 'CUS-005',
    'nameEn': 'Alex Pipes',
    'nameAr': 'الإسكندرية للمواسير',
    'phone': '+20 100 000 0005',
    'creditLimit': '75000.0000',
    'isActive': true,
  },
  {
    'id': 'c6',
    'code': 'CUS-006',
    'nameEn': 'Giza Hardware',
    'nameAr': 'الجيزة للأدوات',
    'phone': '+20 100 000 0006',
    'creditLimit': '30000.0000',
    'isActive': true,
  },
];

const _suppliers = <Map<String, dynamic>>[
  {
    'id': 's1',
    'code': 'SUP-001',
    'nameEn': 'Nile Steel',
    'nameAr': 'النيل للصلب',
    'phone': '+20 100 000 0101',
    'isActive': true,
  },
  {
    'id': 's2',
    'code': 'SUP-002',
    'nameEn': 'Cairo Paints',
    'nameAr': 'القاهرة للدهانات',
    'phone': '+20 100 000 0102',
    'isActive': true,
  },
];

const _items = <Map<String, dynamic>>[
  {
    'id': 'i1',
    'code': 'ITM-001',
    'nameAr': 'أسمنت بورتلاندي',
    'nameEn': 'Portland cement',
    'unit': 'شيكارة',
    'salePrice': '95.0000',
    'reorderLevel': '50.0000',
    'isActive': true,
  },
  {
    'id': 'i2',
    'code': 'ITM-002',
    'nameAr': 'حديد تسليح 12 مم',
    'nameEn': 'Rebar 12mm',
    'unit': 'طن',
    'salePrice': '38500.0000',
    'reorderLevel': '5.0000',
    'isActive': true,
  },
  {
    'id': 'i3',
    'code': 'ITM-003',
    'nameAr': 'رمل مغسول',
    'nameEn': 'Washed sand',
    'unit': 'متر',
    'salePrice': '180.0000',
    'reorderLevel': '20.0000',
    'isActive': true,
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

final Json _classification = <String, dynamic>{
  'asOf': '2026-12-16',
  'overdueDays': 30,
  'dormantDays': 90,
  'showReason': true,
  'counts': <String, dynamic>{
    'REGULAR': 3,
    'OVERDUE': 2,
    'DORMANT': 1,
    'UNCLASSIFIED': 0,
  },
  'rows': <Map<String, dynamic>>[
    {'customerId': 'c1', 'classification': 'REGULAR', 'daysOverdue': 0},
    {'customerId': 'c2', 'classification': 'OVERDUE', 'daysOverdue': 42},
    {'customerId': 'c3', 'classification': 'DORMANT', 'daysOverdue': 0},
    {'customerId': 'c4', 'classification': 'OVERDUE', 'daysOverdue': 12},
    {'customerId': 'c5', 'classification': 'REGULAR', 'daysOverdue': 0},
    {'customerId': 'c6', 'classification': 'REGULAR', 'daysOverdue': 0},
  ],
};

Future<void> _loadFonts() async {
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
    throw StateError('Flutter SDK MaterialIcons font is required');
  }
  final iconLoader = FontLoader('MaterialIcons')
    ..addFont(Future.value(ByteData.sublistView(await icons.readAsBytes())));
  await iconLoader.load();
}

Future<void> _shoot(
  WidgetTester tester, {
  required Widget child,
  required String name,
  Size size = const Size(1440, 900),
  bool openFirstMenu = false,
}) async {
  final key = GlobalKey();
  final appKey = GlobalKey();
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);

  final router = GoRouter(
    initialLocation: '/',
    routes: [
      GoRoute(
        path: '/',
        builder: (context, state) => RepaintBoundary(
          key: key,
          child: ErpShell(currentPath: '/', child: child),
        ),
      ),
    ],
  );

  final app = MaterialApp.router(
    debugShowCheckedModeBanner: false,
    locale: const Locale('ar'),
    localizationsDelegates: AppLocalizations.localizationsDelegates,
    supportedLocales: AppLocalizations.supportedLocales,
    theme: AppTheme.light(),
    routerConfig: router,
  );
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        tokenStoreProvider.overrideWithValue(FakeTokenStore()),
        authRepositoryProvider.overrideWithValue(FakeAuthRepository()),
        apiClientProvider.overrideWithValue(_Api()),
        currentUserProvider.overrideWithValue(screenshotAdmin),
        chartOfAccountsProvider.overrideWith(
          FakeChartOfAccountsController.new,
        ),
        companyProfileProvider.overrideWith(FakeCompanyProfileController.new),
        branchesProvider.overrideWith(FakeBranchesController.new),
      ],
      // A menu opens in the app's overlay, outside the page's own boundary.
      // Photographing the app itself is what puts the open menu in the picture.
      child: openFirstMenu ? RepaintBoundary(key: appKey, child: app) : app,
    ),
  );
  await tester.pumpAndSettle();
  if (openFirstMenu) {
    final menu = find.byType(PopupMenuButton<int>).first;
    await tester.tap(menu);
    await tester.pumpAndSettle();
  }
  await tester.runAsync(() async {
    final boundary = (openFirstMenu ? appKey.currentContext! : key.currentContext!)
        .findRenderObject() as RenderRepaintBoundary;
    final image = await boundary.toImage();
    final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
    await screenshotFile('$name.png').writeAsBytes(bytes!.buffer.asUint8List());
  });
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUpAll(_loadFonts);

  testWidgets('customers toolbar', (tester) async {
    await _shoot(
      tester,
      child: const PartiesScreen(kind: PartyKind.customer),
      name: 'customers-toolbar',
    );
  });

  testWidgets('items toolbar', (tester) async {
    await _shoot(tester, child: const ItemsScreen(), name: 'items-toolbar');
  });

  testWidgets('sales invoices toolbar', (tester) async {
    await _shoot(
      tester,
      child: const InvoiceListScreen(kind: InvoiceKind.sales),
      name: 'invoices-toolbar',
    );
  });

  testWidgets('reports toolbar', (tester) async {
    await _shoot(tester, child: const ReportsScreen(), name: 'reports-toolbar');
  });

  // The complaint was that the report names ran sideways and were cut at both
  // edges. This is the same screen with one of the new group menus open, so the
  // picture shows what a person actually chooses from.
  for (final width in [1366.0, 1024.0]) {
    testWidgets('reports menus at ${width.toInt()}', (tester) async {
      await _shoot(
        tester,
        child: const ReportsScreen(),
        name: 'reports-menus-${width.toInt()}',
        size: Size(width, 768),
      );
    });
  }

  testWidgets('reports toolbar with a group menu open', (tester) async {
    await _shoot(
      tester,
      child: const ReportsScreen(),
      name: 'reports-menu-open',
      openFirstMenu: true,
    );
  });

  testWidgets('customers toolbar in a narrow window', (tester) async {
    await _shoot(
      tester,
      child: const PartiesScreen(kind: PartyKind.customer),
      name: 'customers-toolbar-narrow',
      size: const Size(1120, 760),
    );
  });

  testWidgets('customers toolbar in a small window', (tester) async {
    await _shoot(
      tester,
      child: const PartiesScreen(kind: PartyKind.customer),
      name: 'customers-toolbar-small',
      size: const Size(900, 700),
    );
  });
}
