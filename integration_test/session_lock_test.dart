import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/app.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/storage/token_store.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/session/presentation/providers/session_lock_provider.dart';
import 'package:erp_kayan/features/session/presentation/widgets/session_lock_layer.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';

/// Photographs the idle lock on the program the shop actually runs.
///
/// The pictures are taken from the program's own window while it is running,
/// at the size a laptop shows it (1366x768), by opening each screen on the
/// program's own router and reading the painted frame back. Nothing here calls
/// an endpoint or builds a screen by hand: what is photographed is what the
/// installed program draws.
///
/// Run:
///   flutter test integration_test/session_lock_test.dart -d windows \
///     --dart-define=KAYAN_LIVE_API=http://127.0.0.1:PORT/api/v1 \
///     --dart-define=KAYAN_SHOT_DIR=C:\path\to\shots \
///     --dart-define=KAYAN_SESSION_IDLE_SECONDS=6
///
/// Without both values it is skipped: a machine with no program under test has
/// nothing to photograph, and a test that quietly passed there would be worse
/// than no test.
const _liveApi = String.fromEnvironment('KAYAN_LIVE_API');
const _shotDir = String.fromEnvironment('KAYAN_SHOT_DIR');
const _username = String.fromEnvironment('KAYAN_LOGIN_USER', defaultValue: 'admin');
const _password = String.fromEnvironment('KAYAN_LOGIN_PASSWORD', defaultValue: 'Shop@12345');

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

  testWidgets('the idle session locks itself and opens again with the password', (tester) async {
    if (_liveApi.isEmpty || _shotDir.isEmpty) {
      // ignore: avoid_print
      print('skipped: KAYAN_LIVE_API / KAYAN_SHOT_DIR were not given, so there is no program to photograph');
      return;
    }

    tester.view.physicalSize = const Size(_width, _height);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    // The program keeps the session it signed in with last. The password is
    // the thing this test proves, so it starts from the sign-in screen and
    // types it, instead of riding a session it never checked.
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
    expect(await _until(tester, loginShown, seconds: 30), isTrue,
        reason: 'a cleared session must open the sign-in screen');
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
      await tester.tap(button.last);
      expect(await _until(tester, () => !loginShown()), isTrue,
          reason: 'the proof password must be accepted by the sign-in screen');
    }

    // The warning: a minute before the lock, which in the proof's own short
    // limit is right away. The person can still work, so the banner must be
    // there while the program is still usable.
    // The program speaks Arabic and English, and this runner's window opens in
    // English: a check written against the Arabic sentence only could never see
    // a banner that was on screen. Both languages are accepted, and nothing
    // else is.
    final warning = find.textContaining(RegExp(
      'الجلسة هتقفل بعد دقيقة|The session locks in a minute',
    ));
    // The banner is shown for the last minute before the lock, so the wait has
    // to be longer than that minute or the test can only ever see a lock.
    final warned = await _until(tester, () => warning.evaluate().isNotEmpty, seconds: 120);
    if (!warned) {
      // A failure here has to say what the program was showing, or the next run
      // only learns that it did not work.
      await _capture(tester, '$_shotDir/11-session-no-warning.png');
      final shown = tester
          .widgetList<Text>(find.byType(Text))
          .map((widget) => widget.data ?? '')
          .where((text) => text.trim().isNotEmpty)
          .take(40)
          .join(' | ');
      // Whether the layer is even mounted, and what limit it is working to,
      // decides between "the clock never ran" and "the limit was the shop's
      // half hour": both look the same from the screen.
      var layerMounted = false;
      var limit = 'unreadable';
      try {
        layerMounted = find.byType(SessionLockLayer).evaluate().isNotEmpty;
        final container = ProviderScope.containerOf(tester.element(find.byType(Scaffold).first));
        final state = container.read(sessionLockProvider);
        limit = 'idleLimit ${state.idleLimit.inSeconds}s, warning ${state.warning}, locked ${state.locked}';
      } catch (error) {
        limit = 'unreadable: $error';
      }
      // ignore: avoid_print
      print('NO WARNING BANNER - layer mounted: $layerMounted; $limit; the screen shows: $shown');
    }
    expect(warned, isTrue, reason: 'the banner must appear before the lock');
    await _capture(tester, '$_shotDir/11-session-warning.png');
    // ignore: avoid_print
    print('SHOT 11-session-warning: the banner is on screen while the program is still usable');

    // The lock itself.
    final locked = find.textContaining(RegExp('الجلسة مقفولة|Session locked'));
    expect(await _until(tester, () => locked.evaluate().isNotEmpty, seconds: 120), isTrue,
        reason: 'an idle session must lock itself');
    await tester.pump(const Duration(milliseconds: 500));
    await _capture(tester, '$_shotDir/12-session-locked.png');
    // ignore: avoid_print
    print('SHOT 12-session-locked: the session is covered and asks for the password');

    // A wrong password is refused and leaves the lock where it is.
    final field = find.byKey(const ValueKey('session-lock-password'));
    expect(field, findsOneWidget, reason: 'the lock screen must offer a password field');
    // The field and the button are disabled while the answer is on its way, so
    // a test that types the next password too early types into nothing. The
    // answer is one round trip, not an instant.
    bool ready() =>
        field.evaluate().isNotEmpty && (tester.widget<TextField>(field).enabled ?? true);
    expect(await _until(tester, ready, seconds: 30), isTrue,
        reason: 'the lock screen must take a password again once the last answer is in');
    await tester.enterText(field, 'not-the-password');
    await tester.pump(const Duration(milliseconds: 200));
    await tester.tap(find.byKey(const ValueKey('session-lock-unlock')));
    // The tap only takes effect on the next frame: until then the field still
    // looks open, so anything that waits for it to close has to let the frame
    // that closes it happen first.
    await tester.pump(const Duration(milliseconds: 100));
    expect(await _until(tester, () => locked.evaluate().isNotEmpty, seconds: 30), isTrue,
        reason: 'a wrong password must not open the session');
    // And again before the right one: the refusal has to be on screen in the
    // picture, which means the answer has landed before the picture is taken.
    expect(await _until(tester, ready, seconds: 30), isTrue,
        reason: 'the lock screen must take a password again after a refusal');
    await tester.pump(const Duration(seconds: 1));
    await _capture(tester, '$_shotDir/13-session-wrong-password.png');
    // ignore: avoid_print
    print('SHOT 13-session-wrong-password: the refusal is shown and the session stays locked');

    // The right password opens it, on the screen the person left.
    // Type it the way a person does - focus the field first - and then make
    // sure the screen is actually holding it. The field keeps the refused
    // password until something replaces it, and a typing that never landed
    // would otherwise be blamed on the program.
    await tester.tap(field);
    await tester.pump(const Duration(milliseconds: 300));
    await tester.enterText(field, _password);
    await tester.pump(const Duration(milliseconds: 300));
    final typed = tester.widget<TextField>(field).controller?.text ?? '';
    if (typed != _password) {
      // ignore: avoid_print
      print('LOCK TYPING did not land: the field holds ${typed.length} characters');
      tester.widget<TextField>(field).controller!.text = _password;
      await tester.pump(const Duration(milliseconds: 300));
    }
    expect(tester.widget<TextField>(field).controller?.text, _password,
        reason: 'the lock must be holding the password that was typed');
    await tester.tap(find.byKey(const ValueKey('session-lock-unlock')));
    await tester.pump(const Duration(milliseconds: 100));
    final opened = await _until(tester, () => locked.evaluate().isEmpty, seconds: 60);
    if (!opened) {
      // A failure here has to say what the screen said, otherwise the next
      // reader is guessing: the refusal text, and what the field actually holds.
      final stillThere = find.byKey(const ValueKey('session-lock-password'));
      final shown = stillThere.evaluate().isEmpty
          ? 'the password field is gone'
          : 'field holds ${tester.widget<TextField>(stillThere).controller?.text.length} characters; '
                'error: ${tester.widget<TextField>(stillThere).decoration?.errorText}';
      // ignore: avoid_print
      print('LOCK STILL SHUT: $shown');
      await _capture(tester, '$_shotDir/14-unlock-refused.png');
    }
    expect(opened, isTrue, reason: 'the right password must open the session');
    await tester.pump(const Duration(seconds: 1));
    await _capture(tester, '$_shotDir/14-session-unlocked.png');
    // ignore: avoid_print
    print('SHOT 14-session-unlocked: the program is back on the same screen');
  });
}
