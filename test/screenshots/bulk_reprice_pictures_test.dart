import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/shell/erp_shell.dart';
import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/accounting/presentation/providers/chart_of_accounts_providers.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/inventory/presentation/screens/items_screen.dart';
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

/// Pictures of the bulk reprice as a person meets it: the button on the items
/// screen, the form, and the preview with its warnings.
///
/// These are evidence for a person to look at, not a golden comparison: the
/// dialog is new, and the thing worth checking is whether the numbers, the
/// warnings and the two actions read clearly in Arabic on a real screen.
class _Api extends ApiClient {
  _Api() : super(AppConfig.forLocalServer('http://screenshot.invalid/api/v1'), FakeTokenStore());

  @override
  Future<List<Map<String, dynamic>>> getList(String path, {Map<String, dynamic>? query}) async =>
      switch (path) {
        '/inventory/items' => _items,
        '/inventory/categories' => _categories,
        _ => const <Map<String, dynamic>>[],
      };

  @override
  Future<Map<String, dynamic>> post(String path, {Object? body, String? idempotencyKey}) async =>
      switch (path) {
        '/inventory/items/reprice/preview' => _preview,
        _ => const <String, dynamic>{},
      };
}

const _categories = <Map<String, dynamic>>[
  {'id': 'cat-1', 'nameAr': 'أدوات كهربائية'},
  {'id': 'cat-2', 'nameAr': 'مواسير'},
];

const _items = <Map<String, dynamic>>[
  {'id': 'i1', 'code': '2001', 'nameAr': 'مفك كهرباء', 'nameEn': 'Screwdriver', 'unit': 'قطعة', 'salePrice': '21.0000'},
  {'id': 'i2', 'code': '2002', 'nameAr': 'مفتاح إنجليزي', 'nameEn': 'Spanner', 'unit': 'قطعة', 'salePrice': '40.0000'},
  {'id': 'i3', 'code': '2003', 'nameAr': 'كابل ٢ مم', 'nameEn': 'Cable', 'unit': 'متر', 'salePrice': '10.0000'},
];

const _preview = <String, dynamic>{
  'percent': '10.00',
  'direction': 'increase',
  'rounding': '0.50',
  'counts': {'total': 3, 'changing': 2, 'belowCost': 1, 'unchanged': 1},
  'fingerprint': 'abc',
  'rows': [
    {
      'itemId': 'i1',
      'code': '2001',
      'nameAr': 'مفك كهرباء',
      'unit': 'قطعة',
      'currentPrice': '21.00',
      'newPrice': '23.00',
      'averageCost': '18.40',
      'newMarginPercent': '20.00',
      'warnings': [],
    },
    {
      'itemId': 'i2',
      'code': '2002',
      'nameAr': 'مفتاح إنجليزي',
      'unit': 'قطعة',
      'currentPrice': '40.00',
      'newPrice': '44.00',
      'averageCost': '46.00',
      'newMarginPercent': '-4.55',
      'warnings': ['BELOW_COST'],
    },
    {
      'itemId': 'i3',
      'code': '2003',
      'nameAr': 'كابل ٢ مم',
      'unit': 'متر',
      'currentPrice': '10.00',
      'newPrice': '10.00',
      'averageCost': '6.00',
      'newMarginPercent': '40.00',
      'warnings': ['UNCHANGED'],
    },
  ],
};

Future<void> _loadFonts() async {
  final loader = FontLoader('IBMPlexSansArabic');
  for (final weight in ['Regular', 'Medium', 'SemiBold', 'Bold']) {
    final bytes = await File('assets/fonts/IBMPlexSansArabic-$weight.ttf').readAsBytes();
    loader.addFont(Future.value(ByteData.sublistView(bytes)));
  }
  await loader.load();
  final roots = <String>{
    ?Platform.environment['FLUTTER_ROOT'],
    for (final part in (Platform.environment['PATH'] ?? '').split(Platform.isWindows ? ';' : ':'))
      if (part.isNotEmpty) File(part).parent.path,
  };
  File? icons;
  for (final root in roots) {
    final candidate = File('$root/bin/cache/artifacts/material_fonts/MaterialIcons-Regular.otf');
    if (await candidate.exists()) {
      icons = candidate;
      break;
    }
  }
  if (icons == null) throw StateError('Flutter SDK MaterialIcons font is required');
  final iconLoader = FontLoader('MaterialIcons')
    ..addFont(Future.value(ByteData.sublistView(await icons.readAsBytes())));
  await iconLoader.load();
}

Future<void> _shoot(
  WidgetTester tester, {
  required String name,
  bool openDialog = false,
  bool preview = false,
}) async {
  final key = GlobalKey();
  tester.view.physicalSize = const Size(1440, 900);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);

  final router = GoRouter(
    initialLocation: '/',
    routes: [
      GoRoute(
        path: '/',
        builder: (context, state) =>
            const ErpShell(currentPath: '/', child: ItemsScreen()),
      ),
    ],
  );

  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        tokenStoreProvider.overrideWithValue(FakeTokenStore()),
        authRepositoryProvider.overrideWithValue(FakeAuthRepository()),
        apiClientProvider.overrideWithValue(_Api()),
        currentUserProvider.overrideWithValue(screenshotAdmin),
        chartOfAccountsProvider.overrideWith(FakeChartOfAccountsController.new),
        companyProfileProvider.overrideWith(FakeCompanyProfileController.new),
        branchesProvider.overrideWith(FakeBranchesController.new),
      ],
      // The boundary is around the whole application, not around the route:
      // a dialog is painted in the app's own overlay, which a boundary inside
      // the route does not contain - and a picture of the screen with no
      // dialog on it proves nothing about the dialog.
      child: RepaintBoundary(
        key: key,
        child: MaterialApp.router(
          debugShowCheckedModeBanner: false,
          locale: const Locale('ar'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          theme: AppTheme.light(),
          routerConfig: router,
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();

  if (openDialog) {
    // The reprice lives in the list's more menu, so the menu is opened first:
    // tapping a control that is not on the screen only proves the test can fail.
    await tester.tap(find.byIcon(Icons.more_horiz).first);
    await tester.pumpAndSettle();
    await tester.tap(find.text('إعادة تسعير جماعي').last);
    await tester.pumpAndSettle();
    expect(find.text('إعادة تسعير جماعي'), findsWidgets, reason: 'the dialog has to be on screen before the picture');
  }
  if (preview) {
    await tester.tap(find.text('معاينة'));
    await tester.pumpAndSettle();
    expect(find.text('تحت التكلفة'), findsOneWidget, reason: 'the preview table has to be on screen before the picture');
  }

  await tester.runAsync(() async {
    final boundary = key.currentContext!.findRenderObject() as RenderRepaintBoundary;
    final image = await boundary.toImage();
    final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
    await screenshotFile('$name.png').writeAsBytes(bytes!.buffer.asUint8List());
  });
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUpAll(_loadFonts);

  testWidgets('the bulk reprice button on the items screen', (tester) async {
    await _shoot(tester, name: 'items-bulk-reprice-button');
  });

  testWidgets('the bulk reprice form', (tester) async {
    await _shoot(tester, name: 'bulk-reprice-form', openDialog: true);
  });

  testWidgets('the bulk reprice preview', (tester) async {
    await _shoot(tester, name: 'bulk-reprice-preview', openDialog: true, preview: true);
  });
}
