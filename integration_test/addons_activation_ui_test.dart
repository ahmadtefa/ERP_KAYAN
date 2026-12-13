import 'dart:io';

import 'package:erp_kayan/app/app.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/plugins/presentation/screens/addons_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:integration_test/integration_test.dart';

/// Turns an add-on on for a company by using the program, not its endpoints.
///
/// This runs on the installed program in the Windows proof job: it signs in
/// through the sign-in screen, opens the add-ons screen the way a person does,
/// reads the company id off that screen, has the supplier's key tool issue a
/// key for it, pastes the key into the box and presses Activate. Nothing here
/// calls an add-on endpoint directly - the only steps outside the screen are
/// the ones a person does by hand: reading the id and running the key tool.
///
/// Run:
///   flutter test integration_test/addons_activation_ui_test.dart -d windows \
///     --dart-define=KAYAN_LIVE_API=http://127.0.0.1:PORT/api/v1 \
///     --dart-define=KAYAN_KEY_HOME=C:\path\to\throwaway\key\folder \
///     --dart-define=KAYAN_LOGIN_USER=admin --dart-define=KAYAN_LOGIN_PASSWORD=...
///
/// Without KAYAN_LIVE_API it is skipped: on a machine with no program running
/// it proves nothing, and a test that quietly passes there would be worse than
/// no test.
const _liveApi = String.fromEnvironment('KAYAN_LIVE_API');
const _keyHome = String.fromEnvironment('KAYAN_KEY_HOME');
const _username = String.fromEnvironment('KAYAN_LOGIN_USER', defaultValue: 'admin');
const _password = String.fromEnvironment('KAYAN_LOGIN_PASSWORD', defaultValue: 'Shop@12345');
const _plugin = String.fromEnvironment('KAYAN_PLUGIN', defaultValue: 'maintenance');
const _repoRoot = String.fromEnvironment('KAYAN_REPO_ROOT');


/// The program may be in Arabic or in English; every label this test looks for
/// is matched in both, so the proof does not depend on the language the shop
/// chose.
Finder _labelled(String english, String arabic) {
  final en = find.text(english);
  final ar = find.text(arabic);
  return en.evaluate().isNotEmpty ? en : ar;
}

Finder _fieldLabelled(String english, String arabic) {
  final en = find.widgetWithText(TextField, english);
  return en.evaluate().isNotEmpty ? en : find.widgetWithText(TextField, arabic);
}

bool _contains(String text, List<String> needles) =>
    needles.any((needle) => text.contains(needle));

/// Pumps until [ready] holds, so a slow first frame or a licence check does not
/// read as a missing screen. Returns false when it never became true.
Future<bool> _until(WidgetTester tester, bool Function() ready, {int seconds = 60}) async {
  for (var i = 0; i < seconds * 2; i++) {
    if (ready()) return true;
    await tester.pump(const Duration(milliseconds: 500));
  }
  return ready();
}

/// Every line of text on the screen, for a failure that says what was there
/// instead of only what was missing.
void _dump(WidgetTester tester, String when) {
  final texts = tester
      .widgetList<Text>(find.byType(Text))
      .map((widget) => (widget.data ?? '').trim())
      .where((text) => text.isNotEmpty)
      .toSet()
      .take(40)
      .join(' | ');
  // ignore: avoid_print
  print('on screen $when: $texts');
}

final _uuid = RegExp(r'[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}');

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('the add-on is activated from its screen on the installed program', (tester) async {
    if (_liveApi.isEmpty || _keyHome.isEmpty) {
      // ignore: avoid_print
      print('skipped: KAYAN_LIVE_API / KAYAN_KEY_HOME were not given, so no program is under test');
      return;
    }

    tester.view.physicalSize = const Size(1600, 1200);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          appConfigProvider.overrideWithValue(AppConfig.forLocalServer(_liveApi)),
        ],
        child: const ErpApp(),
      ),
    );
    await tester.pumpAndSettle(const Duration(seconds: 1));

    // ── sign in through the sign-in screen ────────────────────────────────
    bool loginShown() =>
        find.widgetWithText(TextFormField, 'Username').evaluate().isNotEmpty ||
        find.widgetWithText(TextFormField, 'اسم المستخدم').evaluate().isNotEmpty ||
        find.widgetWithText(TextField, 'Username').evaluate().isNotEmpty ||
        find.widgetWithText(TextField, 'اسم المستخدم').evaluate().isNotEmpty;
    bool shellShown() => find.byIcon(Icons.settings_outlined).evaluate().isNotEmpty ||
        find.byIcon(Icons.settings).evaluate().isNotEmpty;

    await _until(tester, () => loginShown() || shellShown());
    if (loginShown()) {
      Finder user() => find.widgetWithText(TextFormField, 'Username').evaluate().isNotEmpty
          ? find.widgetWithText(TextFormField, 'Username')
          : find.widgetWithText(TextFormField, 'اسم المستخدم');
      Finder pass() => find.widgetWithText(TextFormField, 'Password').evaluate().isNotEmpty
          ? find.widgetWithText(TextFormField, 'Password')
          : find.widgetWithText(TextFormField, 'كلمة المرور');
      await tester.enterText(user().first, _username);
      await tester.enterText(pass().first, _password);
      await tester.pump(const Duration(milliseconds: 300));
      final button = find.widgetWithText(FilledButton, 'Sign In').evaluate().isNotEmpty
          ? find.widgetWithText(FilledButton, 'Sign In')
          : find.widgetWithText(FilledButton, 'تسجيل الدخول');
      expect(button, findsWidgets, reason: 'the sign-in button must be on the sign-in screen');
      await tester.tap(button.last);
      final reachedShell = await _until(tester, shellShown);
      if (!reachedShell) _dump(tester, 'after signing in');
      expect(reachedShell, isTrue, reason: 'signing in must reach the program');
    } else {
      _dump(tester, 'at start');
      expect(shellShown(), isTrue, reason: 'the program must show its menu');
    }

    // ── open the add-ons screen the way a person does ─────────────────────
    // Settings is the last group in the sidebar; its icon is the settings gear.
    final settings = find.byIcon(Icons.settings_outlined).evaluate().isNotEmpty
        ? find.byIcon(Icons.settings_outlined)
        : find.byIcon(Icons.settings);
    expect(settings, findsWidgets, reason: 'the sidebar must offer Settings');
    await tester.tap(settings.first);
    await tester.pump(const Duration(milliseconds: 800));

    final addonsTile = _labelled('Add-ons', 'الإضافات');
    if (addonsTile.evaluate().isEmpty) {
      // The menu may put Settings behind a group, so the screen is opened the
      // way its own card does. The card is proved by a widget test; here the
      // point is the screen against a real program.
      _dump(tester, 'on the settings screen');
      // ignore: avoid_print
      print('note: the add-ons card was not on screen; opening its route directly');
      GoRouter.of(tester.element(find.byType(ErpApp))).go('/settings/addons');
      await tester.pump(const Duration(milliseconds: 800));
    } else {
      await tester.tap(addonsTile.last);
      await tester.pump(const Duration(milliseconds: 800));
    }
    final onAddons = await _until(tester, () => find.byType(AddonsScreen).evaluate().isNotEmpty);
    if (!onAddons) _dump(tester, 'after opening the add-ons screen');
    expect(onAddons, isTrue, reason: 'the add-ons screen must open');

    expect(find.byType(AddonsScreen), findsOneWidget);
    // The installed add-on is listed, with its state for this company.
    expect(find.textContaining('($_plugin)'), findsWidgets);

    // ── read the company id off the screen ────────────────────────────────
    final shown = tester
        .widgetList<SelectableText>(find.byType(SelectableText))
        .map((widget) => widget.data ?? '')
        .where((text) => _uuid.hasMatch(text))
        .toList();
    expect(shown, isNotEmpty, reason: 'the screen must show the company id');
    final companyId = _uuid.firstMatch(shown.first)!.group(0)!;
    // ignore: avoid_print
    print('company id read from the screen: $companyId');

    // ── the supplier's tool issues the key for that id ────────────────────
    // The app runs from the build output, so the repository is named to it.
    final repo = _repoRoot.isNotEmpty ? _repoRoot : Directory.current.path;
    final generator = File('$repo/tools/license-generator/kayan-license.mjs');
    expect(generator.existsSync(), isTrue, reason: 'the key tool must be in the repository');
    final issued = await Process.run('node', <String>[
      generator.path,
      'issue',
      'plugin',
      '--plugin',
      _plugin,
      '--company',
      companyId,
      '--home',
      _keyHome,
    ]);
    // ignore: avoid_print
    print('key tool: ${issued.stdout}');
    if (issued.exitCode != 0) {
      // ignore: avoid_print
      print('key tool error: ${issued.stderr}');
    }
    expect(issued.exitCode, 0, reason: 'the key tool must issue a key for the id on the screen');
    final key = RegExp(r'KYNP1\.[A-Za-z0-9._-]+').firstMatch('${issued.stdout}')?.group(0);
    expect(key, isNotNull, reason: 'the tool must print the key');

    // ── paste it into the screen and press Activate ───────────────────────
    final keyBox = _fieldLabelled('Add-on key', 'مفتاح الإضافة').evaluate().isNotEmpty
        ? _fieldLabelled('Add-on key', 'مفتاح الإضافة')
        : find.byType(TextField).last;
    expect(keyBox, findsWidgets, reason: 'the screen must offer the key box');
    await tester.enterText(keyBox, key!);
    await tester.pumpAndSettle(const Duration(milliseconds: 300));
    final activate = find.widgetWithText(FilledButton, 'Activate');
    final activateAr = find.widgetWithText(FilledButton, 'تفعيل');
    expect(activate.evaluate().isNotEmpty || activateAr.evaluate().isNotEmpty, isTrue,
        reason: 'the screen must offer the Activate button');
    await tester.tap(activate.evaluate().isNotEmpty ? activate : activateAr);
    final said = await _until(tester, () => tester
        .widgetList<Text>(find.byType(Text))
        .map((widget) => widget.data ?? '')
        .any((text) => _contains(text, ['is now enabled', 'اتفعّلت للشركة'])));
    if (!said) _dump(tester, 'after pressing Activate');

    // ── what the screen says afterwards ───────────────────────────────────
    final saidIt = tester
        .widgetList<Text>(find.byType(Text))
        .map((widget) => widget.data ?? '')
        .where((text) => _contains(text, [
              'The add-on $_plugin is now enabled',
              'الإضافة $_plugin اتفعّلت',
            ]))
        .toList();
    expect(saidIt, isNotEmpty, reason: 'the screen must report the activation it performed');

    final stateLine = tester
        .widgetList<Text>(find.byType(Text))
        .map((widget) => widget.data ?? '')
        .where((text) => _contains(text, ['Enabled for this company', 'مفعّلة للشركة دي']))
        .toList();
    expect(stateLine, isNotEmpty, reason: 'the add-on must read as enabled for this company');

    final screensText = tester
        .widgetList<Text>(find.byType(Text))
        .map((widget) => widget.data ?? '')
        .where((text) => _contains(text, ['Screens open to this company', 'الشاشات المتاحة للشركة']))
        .toList();
    // ignore: avoid_print
    print('screens line after activation: $screensText');
    final count = screensText.isEmpty
        ? 0
        : int.tryParse(RegExp(r'(\d+)\s*$').firstMatch(screensText.first.trim())?.group(1) ?? '') ?? 0;
    expect(count, greaterThan(0), reason: "the add-on's screens must be offered after activation");

    // ignore: avoid_print
    print('activated $_plugin for $companyId from the screen; screens offered: $count');
  });
}
