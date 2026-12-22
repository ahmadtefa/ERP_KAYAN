import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/app.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/plugins/presentation/screens/plugin_screen_page.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:integration_test/integration_test.dart';

/// Photographs the agriculture add-on's settings screen in the running program.
///
/// The add-on is switched on for the company before this runs, and the screen is
/// opened on the program's own router and read back from the frame it paints, at
/// the size a laptop shows it (1366x768). Nothing here builds a screen by hand:
/// what is photographed is what the installed program draws for a farm that has
/// just opened its settings.
///
/// Run:
///   flutter test integration_test/agriculture_settings_screens_test.dart -d windows \
///     --dart-define=KAYAN_LIVE_API=http://127.0.0.1:PORT/api/v1 \
///     --dart-define=KAYAN_SHOT_DIR=C:\path\to\shots
///
/// Without both values it is skipped: a machine with no program under test has
/// nothing to photograph, and a test that quietly passed there would be worse
/// than no test.
const _liveApi = String.fromEnvironment('KAYAN_LIVE_API');
const _shotDir = String.fromEnvironment('KAYAN_SHOT_DIR');
const _username = String.fromEnvironment('KAYAN_LOGIN_USER', defaultValue: 'admin');
const _password = String.fromEnvironment('KAYAN_LOGIN_PASSWORD', defaultValue: 'Shop@12345');
/// The two screens a farm reads before it changes anything: the settings
/// themselves, and the accounts a cycle's cost is posted to.
const _screens = <({String name, String route})>[
  (name: '01-agriculture-settings', route: '/addons/agriculture/settings'),
  (name: '02-agriculture-settings-accounts', route: '/addons/agriculture/settings-accounts'),
];

const _width = 1366.0;
const _height = 768.0;

Future<bool> _until(WidgetTester tester, bool Function() ready, {int seconds = 60}) async {
  for (var i = 0; i < seconds * 2; i++) {
    if (ready()) return true;
    await tester.pump(const Duration(milliseconds: 500));
  }
  return ready();
}

/// Writes the frame the program is painting to a PNG and returns its size.
Future<Size> _capture(WidgetTester tester, String path) async {
  final view = tester.binding.renderViews.first;
  final layer = view.debugLayer! as OffsetLayer;
  final image = await layer.toImage(Offset.zero & view.size);
  final data = await image.toByteData(format: ui.ImageByteFormat.png);
  final file = File(path);
  file.parent.createSync(recursive: true);
  file.writeAsBytesSync(data!.buffer.asUint8List());
  return view.size;
}

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('the agriculture settings and its posting accounts are photographed', (tester) async {
    if (_liveApi.isEmpty || _shotDir.isEmpty) {
      // ignore: avoid_print
      print('skipped: KAYAN_LIVE_API / KAYAN_SHOT_DIR were not given, so there is no program to photograph');
      return;
    }

    tester.view.physicalSize = const Size(_width, _height);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    await tester.pumpWidget(
      ProviderScope(
        overrides: [appConfigProvider.overrideWithValue(AppConfig.forLocalServer(_liveApi))],
        child: const ErpApp(),
      ),
    );
    await tester.pumpAndSettle(const Duration(seconds: 1));

    bool loginShown() =>
        find.widgetWithText(TextFormField, 'Username').evaluate().isNotEmpty ||
        find.widgetWithText(TextFormField, 'اسم المستخدم').evaluate().isNotEmpty;

    await _until(tester, () => loginShown() || find.byType(Scaffold).evaluate().isNotEmpty);
    if (loginShown()) {
      final user = find.widgetWithText(TextFormField, 'Username').evaluate().isNotEmpty
          ? find.widgetWithText(TextFormField, 'Username')
          : find.widgetWithText(TextFormField, 'اسم المستخدم');
      final pass = find.widgetWithText(TextFormField, 'Password').evaluate().isNotEmpty
          ? find.widgetWithText(TextFormField, 'Password')
          : find.widgetWithText(TextFormField, 'كلمة المرور');
      await tester.enterText(user.first, _username);
      await tester.enterText(pass.first, _password);
      await tester.pump(const Duration(milliseconds: 300));
      final button = find.widgetWithText(FilledButton, 'Sign In').evaluate().isNotEmpty
          ? find.widgetWithText(FilledButton, 'Sign In')
          : find.widgetWithText(FilledButton, 'تسجيل الدخول');
      expect(button, findsWidgets, reason: 'the sign-in button must be on the sign-in screen');
      await tester.tap(button.last);
      expect(await _until(tester, () => !loginShown()), isTrue,
          reason: 'signing in must leave the sign-in screen');
    }

    expect(find.byType(Scaffold).evaluate().isNotEmpty, isTrue, reason: 'the program must be running');

    for (final screen in _screens) {
      final context = tester.element(find.byType(Scaffold).first);
      GoRouter.of(context).go(screen.route);
      final opened = await _until(tester, () => find.byType(PluginScreenPage).evaluate().isNotEmpty, seconds: 45);
      expect(opened, isTrue, reason: 'the screen ${screen.name} must open');
      // The screen fetches its rows after it is built; the frame is read after
      // the program has had the time a person gives it to fill it in.
      await tester.pump(const Duration(seconds: 3));
      await tester.pumpAndSettle(const Duration(seconds: 2));

      final path = '$_shotDir/${screen.name}.png';
      final size = await _capture(tester, path);
      expect(File(path).existsSync(), isTrue, reason: 'the picture ${screen.name} must be written');
      expect(File(path).lengthSync() > 20000, isTrue,
          reason: 'a picture of a filled screen is not a blank file: ${screen.name}');
      // ignore: avoid_print
      print('SHOT ${screen.name}: $path at ${size.width.toInt()}x${size.height.toInt()}');
    }
  });
}
