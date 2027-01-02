import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/app.dart';
import 'package:erp_kayan/app/router/app_router.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/storage/token_store.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:integration_test/integration_test.dart';

/// Photographs the screens a restored company has to look right on: the boxes
/// and banks, the stock, the reports, and the farm.
///
/// The proof restores a company file and then runs this: a file that restores
/// without error but leaves a negative box, an empty stock figure or a farm
/// with no cycles has not been proved. The pictures are the program's own
/// window, read back from the painted frame, not a screen built by hand.
///
/// Run:
///   flutter test integration_test/restore_screens_test.dart -d windows \
///     --dart-define=KAYAN_LIVE_API=http://127.0.0.1:PORT/api/v1 \
///     --dart-define=KAYAN_SHOT_DIR=C:\path\to\shots
const _liveApi = String.fromEnvironment('KAYAN_LIVE_API');
const _shotDir = String.fromEnvironment('KAYAN_SHOT_DIR');
const _username = String.fromEnvironment('KAYAN_LOGIN_USER', defaultValue: 'admin');
const _password = String.fromEnvironment('KAYAN_LOGIN_PASSWORD', defaultValue: 'Admin@12345');

const _width = 1366.0;
const _height = 900.0;

const _screens = <({String name, String route})>[
  (name: '01-cash', route: AppRoutes.cash),
  (name: '02-stock', route: AppRoutes.stock),
  (name: '03-reports', route: AppRoutes.reports),
  (name: '04-agriculture-lands', route: '/addons/agriculture/lands'),
  (name: '05-agriculture-cycles', route: '/addons/agriculture/cycles'),
  (name: '06-agriculture-expenses', route: '/addons/agriculture/expenses'),
];

Future<bool> _until(WidgetTester tester, bool Function() ready, {int seconds = 60}) async {
  for (var i = 0; i < seconds * 2; i++) {
    if (ready()) return true;
    await tester.pump(const Duration(milliseconds: 500));
  }
  return ready();
}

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

  testWidgets('the restored company opens on the screens that matter', (tester) async {
    if (_liveApi.isEmpty || _shotDir.isEmpty) {
      // ignore: avoid_print
      print('skipped: KAYAN_LIVE_API / KAYAN_SHOT_DIR were not given, so there is no program to photograph');
      return;
    }

    tester.view.physicalSize = const Size(_width, _height);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    await TokenStore().clear();
    await TokenStore().clearRememberedLogin();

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
      expect(await _until(tester, () => !loginShown()), isTrue, reason: 'signing in must leave the sign-in screen');
    }
    expect(find.byType(Scaffold).evaluate().isNotEmpty, isTrue, reason: 'the program must be running');

    for (final screen in _screens) {
      final context = tester.element(find.byType(Scaffold).first);
      GoRouter.of(context).go(screen.route);
      final opened = await _until(tester, () => find.byType(Scaffold).evaluate().isNotEmpty, seconds: 45);
      expect(opened, isTrue, reason: 'the screen ${screen.name} must open');
      // The rows come from the server after the screen is built: the frame is
      // read after the program has had the time a person gives it.
      await tester.pump(const Duration(seconds: 4));
      await tester.pumpAndSettle(const Duration(seconds: 2));
      final path = '$_shotDir/${screen.name}.png';
      final size = await _capture(tester, path);
      // ignore: avoid_print
      print('SHOT ${screen.name}: $path at ${size.width.toInt()}x${size.height.toInt()}');
    }
  });
}
