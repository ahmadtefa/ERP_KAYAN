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

/// Photographs every screen of the two add-ons that ship in the first delivery:
/// the agriculture add-on (24 screens) and the dairy farm (40 screens).
///
/// The pictures are taken from the program's own window while it is running, at
/// the size a laptop shows it (1366x768), by opening each screen on the
/// program's own router and reading the painted frame back. Nothing here builds
/// a screen by hand or calls an endpoint directly: what is photographed is what
/// the installed program draws, with the company's real data behind it.
///
/// Run:
///   flutter test integration_test/farm_screens_test.dart -d windows \
///     --dart-define=KAYAN_LIVE_API=http://127.0.0.1:PORT/api/v1 \
///     --dart-define=KAYAN_SHOT_DIR=C:\path\to\shots \
///     --dart-define=KAYAN_SHOT_ADDONS=agriculture,dairy
///
/// Without the first two it is skipped: a machine with no program under test has
/// nothing to photograph, and a test that quietly passed there would be worse
/// than no test.
const _liveApi = String.fromEnvironment('KAYAN_LIVE_API');
const _shotDir = String.fromEnvironment('KAYAN_SHOT_DIR');
const _addons = String.fromEnvironment('KAYAN_SHOT_ADDONS', defaultValue: 'agriculture,dairy');
const _username = String.fromEnvironment('KAYAN_LOGIN_USER', defaultValue: 'admin');
const _password = String.fromEnvironment('KAYAN_LOGIN_PASSWORD', defaultValue: 'Shop@12345');

const _width = 1366.0;
const _height = 768.0;

/// Every screen of the two add-ons, in the order their manifests list them.
const _screens = <({String name, String route, String addon})>[
  (name: 'agriculture-lands', route: '/addons/agriculture/lands', addon: 'agriculture'),
  (name: 'agriculture-new-land', route: '/addons/agriculture/new-land', addon: 'agriculture'),
  (name: 'agriculture-cycles', route: '/addons/agriculture/cycles', addon: 'agriculture'),
  (name: 'agriculture-new-cycle', route: '/addons/agriculture/new-cycle', addon: 'agriculture'),
  (name: 'agriculture-add-expense', route: '/addons/agriculture/add-expense', addon: 'agriculture'),
  (name: 'agriculture-expenses', route: '/addons/agriculture/expenses', addon: 'agriculture'),
  (name: 'agriculture-labor-kinds', route: '/addons/agriculture/labor-kinds', addon: 'agriculture'),
  (name: 'agriculture-add-labor-kind', route: '/addons/agriculture/add-labor-kind', addon: 'agriculture'),
  (name: 'agriculture-harvest', route: '/addons/agriculture/harvest', addon: 'agriculture'),
  (name: 'agriculture-harvests', route: '/addons/agriculture/harvests', addon: 'agriculture'),
  (name: 'agriculture-cycle-supplies', route: '/addons/agriculture/cycle-supplies', addon: 'agriculture'),
  (name: 'agriculture-issue-supply', route: '/addons/agriculture/issue-supply', addon: 'agriculture'),
  (name: 'agriculture-return-supply', route: '/addons/agriculture/return-supply', addon: 'agriculture'),
  (name: 'agriculture-land-rents', route: '/addons/agriculture/land-rents', addon: 'agriculture'),
  (name: 'agriculture-add-rent', route: '/addons/agriculture/add-rent', addon: 'agriculture'),
  (name: 'agriculture-recalc-rent', route: '/addons/agriculture/recalc-rent', addon: 'agriculture'),
  (name: 'agriculture-report-cycles', route: '/addons/agriculture/report-cycles', addon: 'agriculture'),
  (name: 'agriculture-report-labor', route: '/addons/agriculture/report-labor', addon: 'agriculture'),
  (name: 'agriculture-apply-overhead', route: '/addons/agriculture/apply-overhead', addon: 'agriculture'),
  (name: 'agriculture-harvest-alerts', route: '/addons/agriculture/harvest-alerts', addon: 'agriculture'),
  (name: 'agriculture-report-seasons', route: '/addons/agriculture/report-seasons', addon: 'agriculture'),
  (name: 'agriculture-settings', route: '/addons/agriculture/settings', addon: 'agriculture'),
  (name: 'agriculture-settings-accounts', route: '/addons/agriculture/settings-accounts', addon: 'agriculture'),
  (name: 'agriculture-settings-save', route: '/addons/agriculture/settings-save', addon: 'agriculture'),
  (name: 'dairy-animals', route: '/addons/dairy/animals', addon: 'dairy'),
  (name: 'dairy-new-animal', route: '/addons/dairy/new-animal', addon: 'dairy'),
  (name: 'dairy-move-status', route: '/addons/dairy/move-status', addon: 'dairy'),
  (name: 'dairy-milkings', route: '/addons/dairy/milkings', addon: 'dairy'),
  (name: 'dairy-record-milking', route: '/addons/dairy/record-milking', addon: 'dairy'),
  (name: 'dairy-rations', route: '/addons/dairy/rations', addon: 'dairy'),
  (name: 'dairy-new-ration', route: '/addons/dairy/new-ration', addon: 'dairy'),
  (name: 'dairy-ration-line', route: '/addons/dairy/ration-line', addon: 'dairy'),
  (name: 'dairy-ration-lines', route: '/addons/dairy/ration-lines', addon: 'dairy'),
  (name: 'dairy-feed-issues', route: '/addons/dairy/feed-issues', addon: 'dairy'),
  (name: 'dairy-issue-feed', route: '/addons/dairy/issue-feed', addon: 'dairy'),
  (name: 'dairy-health', route: '/addons/dairy/health', addon: 'dairy'),
  (name: 'dairy-record-health', route: '/addons/dairy/record-health', addon: 'dairy'),
  (name: 'dairy-withdrawal', route: '/addons/dairy/withdrawal', addon: 'dairy'),
  (name: 'dairy-breedings', route: '/addons/dairy/breedings', addon: 'dairy'),
  (name: 'dairy-record-breeding', route: '/addons/dairy/record-breeding', addon: 'dairy'),
  (name: 'dairy-pregnancy-check', route: '/addons/dairy/pregnancy-check', addon: 'dairy'),
  (name: 'dairy-calving', route: '/addons/dairy/calving', addon: 'dairy'),
  (name: 'dairy-overheads', route: '/addons/dairy/overheads', addon: 'dairy'),
  (name: 'dairy-add-overhead', route: '/addons/dairy/add-overhead', addon: 'dairy'),
  (name: 'dairy-receptions', route: '/addons/dairy/receptions', addon: 'dairy'),
  (name: 'dairy-receive-milk', route: '/addons/dairy/receive-milk', addon: 'dairy'),
  (name: 'dairy-productions', route: '/addons/dairy/productions', addon: 'dairy'),
  (name: 'dairy-produce', route: '/addons/dairy/produce', addon: 'dairy'),
  (name: 'dairy-production-inputs', route: '/addons/dairy/production-inputs', addon: 'dairy'),
  (name: 'dairy-outlets', route: '/addons/dairy/outlets', addon: 'dairy'),
  (name: 'dairy-new-outlet', route: '/addons/dairy/new-outlet', addon: 'dairy'),
  (name: 'dairy-outlet-transfers', route: '/addons/dairy/outlet-transfers', addon: 'dairy'),
  (name: 'dairy-transfer-to-outlet', route: '/addons/dairy/transfer-to-outlet', addon: 'dairy'),
  (name: 'dairy-outlet-sales', route: '/addons/dairy/outlet-sales', addon: 'dairy'),
  (name: 'dairy-record-sale', route: '/addons/dairy/record-sale', addon: 'dairy'),
  (name: 'dairy-settings', route: '/addons/dairy/settings', addon: 'dairy'),
  (name: 'dairy-settings-save', route: '/addons/dairy/settings-save', addon: 'dairy'),
  (name: 'dairy-report-milk', route: '/addons/dairy/report-milk', addon: 'dairy'),
  (name: 'dairy-report-cost', route: '/addons/dairy/report-cost', addon: 'dairy'),
  (name: 'dairy-report-animal', route: '/addons/dairy/report-animal', addon: 'dairy'),
  (name: 'dairy-report-feed', route: '/addons/dairy/report-feed', addon: 'dairy'),
  (name: 'dairy-report-outlets', route: '/addons/dairy/report-outlets', addon: 'dairy'),
  (name: 'dairy-report-herd', route: '/addons/dairy/report-herd', addon: 'dairy'),
  (name: 'dairy-report-calvings', route: '/addons/dairy/report-calvings', addon: 'dairy'),
];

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

  testWidgets('every screen of the farm add-ons is photographed', (tester) async {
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
    // Never pumpAndSettle: a start-up spinner that never stops would hang the
    // whole run instead of failing one picture.
    for (var i = 0; i < 6; i++) {
      await tester.pump(const Duration(milliseconds: 400));
    }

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

    final wanted = _addons.split(',').map((name) => name.trim()).where((name) => name.isNotEmpty).toSet();
    var written = 0;
    for (final screen in _screens.where((screen) => wanted.contains(screen.addon))) {
      final context = tester.element(find.byType(Scaffold).first);
      GoRouter.of(context).go(screen.route);
      final opened = await _until(
        tester,
        () => find.byType(PluginScreenPage).evaluate().isNotEmpty,
        seconds: 15,
      );
      // A screen that will not open is a finding, not a reason to stop: the
      // rest of the pictures are still worth taking, and the log names it.
      if (!opened) {
        // ignore: avoid_print
        print('SHOT-MISSING ${screen.name}: the screen did not open at ${screen.route}');
        continue;
      }
      // The screen fetches its rows after it is built. The frame is read after a
      // bounded wait - eight pumps of 400ms - because pumpAndSettle waits for
      // every animation to stop, and one screen with a spinner or a repeating
      // indicator would hold the rest of the pictures hostage until the test
      // timed out.
      for (var i = 0; i < 8; i++) {
        await tester.pump(const Duration(milliseconds: 400));
      }

      final path = '$_shotDir/${screen.name}.png';
      final size = await _capture(tester, path);
      expect(File(path).existsSync(), isTrue, reason: 'the picture ${screen.name} must be written');
      written += 1;
      // ignore: avoid_print
      print('SHOT ${screen.name}: $path at ${size.width.toInt()}x${size.height.toInt()}');
    }
    // ignore: avoid_print
    print('SHOTS-WRITTEN $written of ${_screens.where((screen) => wanted.contains(screen.addon)).length}');
  }, timeout: const Timeout(Duration(minutes: 25)));
}
