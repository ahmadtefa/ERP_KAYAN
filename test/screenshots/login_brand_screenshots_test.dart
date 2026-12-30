import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/core/storage/credentials_store.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/auth/presentation/screens/login_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:erp_kayan/shared/widgets/authorized_company_logo.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../widget/test_harness.dart';
import '../support/golden_tolerance.dart';

/// The sign-in screen with the company's own logo, and without one.
///
/// The two pictures are the proof that a saved logo reaches the screen a
/// person actually starts on: the first is drawn from branding the server
/// reports with a mark, the second from branding that has none, where the
/// built-in emblem must still appear.
class _SignInApi implements ApiClient {
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);

  @override
  Future<Map<String, dynamic>> get(
    String path, {
    Map<String, dynamic>? query,
  }) async => {'needsSetup': false, 'recoveryRequired': false};

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async => const [
    {'code': 'NOOR', 'nameEn': 'Noor Trading', 'nameAr': 'شركة النور للتجارة'},
  ];
}

/// A deliberately recognisable test mark: a navy tile with a green chevron.
/// Never the customer's own logo - a screenshot is a file that leaves this
/// machine.
Future<Uint8List> _testLogo() async {
  final recorder = ui.PictureRecorder();
  final canvas = Canvas(recorder, const Rect.fromLTWH(0, 0, 256, 256));
  final tile = Paint()..color = const Color(0xFF10243F);
  canvas.drawRRect(
    RRect.fromRectAndRadius(const Rect.fromLTWH(0, 0, 256, 256), const Radius.circular(48)),
    tile,
  );
  final mark = Paint()
    ..color = const Color(0xFF2FA36B)
    ..style = PaintingStyle.fill;
  final chevron = Path()
    ..moveTo(56, 96)
    ..lineTo(128, 168)
    ..lineTo(200, 96)
    ..lineTo(200, 136)
    ..lineTo(128, 208)
    ..lineTo(56, 136)
    ..close();
  canvas.drawPath(chevron, mark);
  final image = await recorder.endRecording().toImage(256, 256);
  final data = await image.toByteData(format: ui.ImageByteFormat.png);
  return data!.buffer.asUint8List();
}

Future<void> _loadScreenshotFonts() async {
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
  if (icons == null) {
    throw StateError('Flutter SDK MaterialIcons font is required for screenshot tests');
  }
  final iconBytes = await icons.readAsBytes();
  final iconLoader = FontLoader('MaterialIcons')
    ..addFont(Future.value(ByteData.sublistView(iconBytes)));
  await iconLoader.load();
}

Future<void> _pumpLogin(
  WidgetTester tester, {
  required Map<String, dynamic> branding,
  Uint8List? logo,
}) async {
  tester.view.physicalSize = const Size(1440, 900);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(() {
    tester.view.resetPhysicalSize();
    tester.view.resetDevicePixelRatio();
  });

  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        tokenStoreProvider.overrideWithValue(FakeTokenStore()),
        authRepositoryProvider.overrideWithValue(FakeAuthRepository()),
        apiClientProvider.overrideWithValue(_SignInApi()),
        companyBrandingProvider.overrideWith((ref) async => branding),
        if (logo != null)
          companyLogoBytesProvider.overrideWith((ref, key) async => logo),
      ],
      // The real theme, not a bare MaterialApp: the picture is proof of what a
      // person sees, and the Arabic font comes from the theme.
      child: MaterialApp(
        debugShowCheckedModeBanner: false,
        locale: const Locale('ar'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        theme: AppTheme.light(),
        home: LoginScreen(
          credentialsStore: CredentialsStore(
            canStorePassword: false,
            deleteSecret: (_) async {},
          ),
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
  if (logo != null) {
    // Decode the mark before the picture is taken, or the tile is captured
    // while the image is still a future.
    await tester.runAsync(() async {
      await precacheImage(MemoryImage(logo), tester.element(find.byType(LoginScreen)));
    });
    await tester.pumpAndSettle();
  }
}

void main() {
  allowNearEnoughGoldens('test/screenshots/login_brand_screenshots_test.dart');

  TestWidgetsFlutterBinding.ensureInitialized();

  setUpAll(_loadScreenshotFonts);

  testWidgets('screenshot: sign-in screen with the company logo (Arabic)', (tester) async {
    // Drawing the mark needs the real event loop: the test's fake clock never
    // completes `toImage`.
    final logo = await tester.runAsync(_testLogo);
    await _pumpLogin(
      tester,
      branding: const {
        'nameAr': 'شركة النور للتجارة',
        'nameEn': 'Noor Trading',
        'logoUrl': '/companies/logo?v=1735689600000',
      },
      logo: logo,
    );
    // The picture is only proof if the mark is really the company's bytes and
    // not the bundled emblem drawn in its place.
    expect(
      find.byWidgetPredicate((widget) => widget is Image && widget.image is MemoryImage),
      findsWidgets,
    );
    await expectLater(
      find.byType(MaterialApp),
      matchesGoldenFile('goldens/login_company_logo_ar.png'),
    );
  });

  testWidgets('screenshot: sign-in screen before a logo is saved (Arabic)', (tester) async {
    await _pumpLogin(
      tester,
      branding: const {
        'nameAr': 'شركة النور للتجارة',
        'nameEn': 'Noor Trading',
        'logoUrl': null,
      },
    );
    // With no logo saved, the emblem is what a person sees - and the company's
    // name is still the one the server reports.
    expect(
      find.byWidgetPredicate((widget) => widget is Image && widget.image is MemoryImage),
      findsNothing,
    );
    expect(find.text('شركة النور للتجارة'), findsWidgets);
    await expectLater(
      find.byType(MaterialApp),
      matchesGoldenFile('goldens/login_no_logo_ar.png'),
    );
  });
}
