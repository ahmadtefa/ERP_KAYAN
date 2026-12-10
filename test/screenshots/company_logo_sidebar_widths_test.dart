import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/router/app_router.dart';
import 'package:erp_kayan/app/shell/erp_shell.dart';
import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/accounting/presentation/providers/chart_of_accounts_providers.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/settings/presentation/providers/appearance_provider.dart';
import 'package:erp_kayan/features/settings/presentation/providers/company_providers.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:erp_kayan/shared/widgets/authorized_company_logo.dart';
import 'package:erp_kayan/shared/widgets/company_brand_mark.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import '../widget/test_harness.dart';
import 'screenshot_fixtures.dart';

/// The side-bar header, at the widths a shop actually runs, with the menu open
/// and collapsed: the company's uploaded mark must sit whole inside the window
/// on every one of them, with room to its right.
///
/// A wide logo (three to one is the common shape) used to be drawn inside a
/// square tile, which squeezed it into a thin sliver that read as a cropped
/// logo. The tile now follows the mark, and this file is what keeps that true:
/// it measures where the mark lands instead of trusting the eye, and writes the
/// pictures the reviewer looks at.
class _Api extends ApiClient {
  _Api()
    : super(
        AppConfig.forLocalServer('http://screenshot.invalid/api/v1'),
        FakeTokenStore(),
      );

  @override
  Future<Map<String, dynamic>> get(
    String path, {
    Map<String, dynamic>? query,
  }) async => {'blocked': false};

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async => {'blocked': false};
}

class _FixedAppearance extends AppearanceController {
  @override
  Future<Appearance> build() async => const Appearance();
}

final Uint8List _logo = File(
  'test/fixtures/company_logo_uploaded.png',
).readAsBytesSync();

const _branding = <String, dynamic>{
  'id': 'company-1',
  'nameAr': 'شركة النور للمقاولات',
  'nameEn': 'Al Nour Contracting',
  'logoUrl': '/companies/logo/company-1',
  'hasLogo': true,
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
  for (final root in roots) {
    final candidate = File(
      '$root/bin/cache/artifacts/material_fonts/MaterialIcons-Regular.otf',
    );
    if (await candidate.exists()) {
      final iconLoader = FontLoader('MaterialIcons')
        ..addFont(Future.value(ByteData.sublistView(await candidate.readAsBytes())));
      await iconLoader.load();
      break;
    }
  }
}

Future<GlobalKey> _pumpShell(
  WidgetTester tester,
  double width, {
  Map<String, dynamic> branding = _branding,
}) async {
  tester.view.physicalSize = Size(width, 900);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);

  final router = GoRouter(
    initialLocation: AppRoutes.dashboard,
    routes: [
      GoRoute(
        path: AppRoutes.dashboard,
        builder: (context, state) => ErpShell(
          currentPath: AppRoutes.dashboard,
          child: const Text('Dashboard'),
        ),
      ),
    ],
  );
  addTearDown(router.dispose);

  final shot = GlobalKey();
  await tester.pumpWidget(
    RepaintBoundary(
      key: shot,
      child: ProviderScope(
        overrides: [
          tokenStoreProvider.overrideWithValue(FakeTokenStore()),
          authRepositoryProvider.overrideWithValue(FakeAuthRepository()),
          apiClientProvider.overrideWithValue(_Api()),
          currentUserProvider.overrideWithValue(screenshotAdmin),
          companyBrandingProvider.overrideWith((ref) async => branding),
          companyLogoBytesProvider.overrideWith((ref, key) async => _logo),
          chartOfAccountsProvider.overrideWith(
            FakeChartOfAccountsController.new,
          ),
          companyProfileProvider.overrideWith(FakeCompanyProfileController.new),
          branchesProvider.overrideWith(FakeBranchesController.new),
          appearanceProvider.overrideWith(_FixedAppearance.new),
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
    ),
  );
  await tester.pumpAndSettle();
  await tester.runAsync(() async {
    await precacheImage(
      MemoryImage(_logo),
      tester.element(find.byType(ErpShell)),
    );
  });
  await tester.pumpAndSettle();
  return shot;
}

Future<void> _shoot(WidgetTester tester, GlobalKey shot, String name) async {
  await tester.runAsync(() async {
    final boundary =
        shot.currentContext!.findRenderObject()! as RenderRepaintBoundary;
    final image = await boundary.toImage(pixelRatio: 1.0);
    final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
    await screenshotFile(name).writeAsBytes(bytes!.buffer.asUint8List());
    image.dispose();
  });
}

/// Where the mark landed, and how much room is left to its right.
void _expectInside(
  WidgetTester tester,
  double width, {
  required bool extended,
  String companyName = 'شركة النور للمقاولات',
}) {
  final marks = find.byType(CompanyBrandMark);
  expect(marks, findsOneWidget, reason: 'the header draws one company mark');
  final rect = tester.getRect(marks);
  final screen = tester.view.physicalSize.width / tester.view.devicePixelRatio;
  expect(
    rect.right,
    lessThanOrEqualTo(screen - 8),
    reason: 'the mark must keep a margin at the right edge of a '
        '$width-wide window (menu ${extended ? 'open' : 'collapsed'})',
  );
  expect(rect.left, greaterThan(0));
  expect(rect.height, greaterThan(10));

  // The company's name is never shortened: it is one line, and the header
  // scales it down rather than ending it with an ellipsis.
  if (extended) {
    final name = tester.widget<Text>(find.text(companyName));
    expect(name.overflow, isNot(TextOverflow.ellipsis));
    expect(name.maxLines, 1);
    expect(find.text('نظام إدارة الأعمال'), findsOneWidget);
  }
  expect(tester.takeException(), isNull);
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUpAll(_loadFonts);

  for (final width in [1280.0, 1366.0, 1920.0]) {
    testWidgets('the side-bar logo sits whole at ${width.toInt()} (menu open)', (
      tester,
    ) async {
      final shot = await _pumpShell(tester, width);
      _expectInside(tester, width, extended: true);
      await _shoot(tester, shot, 'sidebar-header-open-${width.toInt()}.png');
    });

    testWidgets(
      'the side-bar logo sits whole at ${width.toInt()} (menu collapsed)',
      (tester) async {
        final shot = await _pumpShell(tester, width);
        await tester.tap(find.byTooltip('تصغير القائمة الجانبية'));
        await tester.pumpAndSettle();
        _expectInside(tester, width, extended: false);
        await _shoot(
          tester,
          shot,
          'sidebar-header-collapsed-${width.toInt()}.png',
        );
      },
    );
  }

  testWidgets('a long company name is scaled to fit at 1280, never cut short', (
    tester,
  ) async {
    const long = 'شركة النور للمقاولات والتوريدات العمومية والتجارة الدولية';
    await _pumpShell(
      tester,
      1280,
      branding: {..._branding, 'nameAr': long},
    );
    _expectInside(tester, 1280, extended: true, companyName: long);
    // Drawn whole: the text keeps every character, and the header scales it
    // down instead of replacing the end with an ellipsis.
    final fitted = tester.widget<FittedBox>(find.byType(FittedBox).first);
    expect(fitted.fit, BoxFit.scaleDown);
    expect(tester.takeException(), isNull);
  });
}
