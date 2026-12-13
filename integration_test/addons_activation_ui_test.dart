import 'dart:io';

import 'package:erp_kayan/app/app.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/plugins/presentation/screens/addons_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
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
    final usernameField = _fieldLabelled('Username', 'اسم المستخدم');
    if (usernameField.evaluate().isNotEmpty) {
      await tester.enterText(usernameField.first, _username);
      await tester.enterText(_fieldLabelled('Password', 'كلمة المرور').first, _password);
      await tester.tap(find.widgetWithText(FilledButton, 'Sign In'));
      if (find.widgetWithText(FilledButton, 'Sign In').evaluate().isEmpty) {
        await tester.tap(find.widgetWithText(FilledButton, 'تسجيل الدخول'));
      }
      await tester.pumpAndSettle(const Duration(seconds: 2));
    } else {
      // ignore: avoid_print
      print('note: the program was already signed in');
    }

    // ── open the add-ons screen the way a person does ─────────────────────
    // Settings is the last group in the sidebar; its icon is the settings gear.
    final settings = find.byIcon(Icons.settings_outlined).evaluate().isNotEmpty
        ? find.byIcon(Icons.settings_outlined)
        : find.byIcon(Icons.settings);
    expect(settings, findsWidgets, reason: 'the sidebar must offer Settings');
    await tester.tap(settings.first);
    await tester.pumpAndSettle(const Duration(seconds: 1));

    final addonsTile = _labelled('Add-ons', 'الإضافات');
    expect(addonsTile, findsWidgets, reason: 'Settings must offer the Add-ons card');
    await tester.tap(addonsTile.last);
    await tester.pumpAndSettle(const Duration(seconds: 2));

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
    final keyBox = _fieldLabelled('Add-on key', 'مفتاح الإضافة');
    expect(keyBox, findsOneWidget);
    await tester.enterText(keyBox, key!);
    await tester.pumpAndSettle(const Duration(milliseconds: 300));
    final activate = find.widgetWithText(FilledButton, 'Activate');
    final activateAr = find.widgetWithText(FilledButton, 'تفعيل');
    expect(activate.evaluate().isNotEmpty || activateAr.evaluate().isNotEmpty, isTrue,
        reason: 'the screen must offer the Activate button');
    await tester.tap(activate.evaluate().isNotEmpty ? activate : activateAr);
    await tester.pumpAndSettle(const Duration(seconds: 3));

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
