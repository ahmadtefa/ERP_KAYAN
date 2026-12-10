import 'dart:io';
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/router/app_router.dart';
import 'package:erp_kayan/app/shell/erp_shell.dart';
import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/accounting/presentation/providers/chart_of_accounts_providers.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/settings/presentation/providers/company_providers.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:erp_kayan/shared/widgets/authorized_company_logo.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import '../widget/test_harness.dart';
import 'screenshot_fixtures.dart';

/// The company's own uploaded logo in the side bar, which is where a person
/// spends the day looking at it.
///
/// The sign-in screen already has its picture (`login_brand_screenshots_test`).
/// This is the other half of the same claim: the mark the office uploaded is
/// what the shell draws at the top of the menu, in place of the built-in
/// emblem, and the company name beside it is the one the server reports.
///
/// The bytes come from the branding the server would send, through the same
/// provider the running program uses; nothing here draws a logo by hand.
class _ShellApi extends ApiClient {
  _ShellApi()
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
  if (icons != null) {
    final iconLoader = FontLoader('MaterialIcons')
      ..addFont(Future.value(ByteData.sublistView(await icons.readAsBytes())));
    await iconLoader.load();
  }
}

/// The mark the office uploaded, as the bytes the API would answer with.
final Uint8List _uploadedLogo = File(
  'test/fixtures/company_logo_uploaded.png',
).readAsBytesSync();

const _branding = <String, dynamic>{
  'id': 'company-1',
  'nameAr': 'شركة النور للمقاولات',
  'nameEn': 'Al Nour Contracting',
  'logoUrl': '/companies/logo/company-1',
  'hasLogo': true,
};

final _shot = GlobalKey();

Future<void> _pumpShell(WidgetTester tester) async {
  tester.view.physicalSize = const Size(1440, 900);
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

  await tester.pumpWidget(
    RepaintBoundary(
      key: _shot,
      child: ProviderScope(
        overrides: [
          tokenStoreProvider.overrideWithValue(FakeTokenStore()),
          authRepositoryProvider.overrideWithValue(FakeAuthRepository()),
          apiClientProvider.overrideWithValue(_ShellApi()),
          currentUserProvider.overrideWithValue(screenshotAdmin),
          companyBrandingProvider.overrideWith((ref) async => _branding),
          companyLogoBytesProvider.overrideWith((ref, key) async => _uploadedLogo),
          chartOfAccountsProvider.overrideWith(
            FakeChartOfAccountsController.new,
          ),
          companyProfileProvider.overrideWith(FakeCompanyProfileController.new),
          branchesProvider.overrideWith(FakeBranchesController.new),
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
      MemoryImage(_uploadedLogo),
      tester.element(find.byType(ErpShell)),
    );
  });
  await tester.pumpAndSettle();
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUpAll(_loadFonts);

  testWidgets('screenshot: the side bar draws the company logo that was uploaded', (
    tester,
  ) async {
    await _pumpShell(tester);

    // The picture is only proof if what is drawn is the company's own bytes
    // and not the emblem that ships with the program.
    expect(
      find.byWidgetPredicate(
        (widget) => widget is Image && widget.image is MemoryImage,
      ),
      findsWidgets,
    );
    expect(find.text('شركة النور للمقاولات'), findsWidgets);
    expect(tester.takeException(), isNull);

    await tester.runAsync(() async {
      final boundary =
          _shot.currentContext!.findRenderObject()! as RenderRepaintBoundary;
      final image = await boundary.toImage();
      final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
      await screenshotFile(
        'company-logo-shell-ar.png',
      ).writeAsBytes(bytes!.buffer.asUint8List());
      image.dispose();
    });
  });
}
