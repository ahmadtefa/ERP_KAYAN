import 'dart:io';

import 'package:erp_kayan/app/app.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/storage/token_store.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/plugins/presentation/screens/addons_screen.dart';
import 'package:erp_kayan/features/plugins/presentation/screens/plugin_screen_page.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:integration_test/integration_test.dart';

/// Turns an add-on on and uses it by driving the program's own window.
///
/// This runs on the installed program in the Windows proof job: it signs in
/// through the sign-in screen, opens the add-ons screen, reads the company id
/// off that screen, has the supplier's key tool issue a key for it, pastes the
/// key and presses Activate, then opens a maintenance screen from the card and
/// writes a maintenance order through that screen's own form. Nothing here
/// calls an add-on endpoint by hand: the only steps outside the screen are the
/// ones a person does - reading the id and running the key tool.
///
/// Each step is a phase and reports itself. A phase that cannot complete does
/// not throw: it is printed as `PHASE <name>: failed: <why>` with the text that
/// was on screen, so the proof report carries the truth instead of a single
/// anonymous failure.
///
/// Run:
///   flutter test integration_test/addons_activation_ui_test.dart -d windows \
///     --dart-define=KAYAN_LIVE_API=http://127.0.0.1:PORT/api/v1 \
///     --dart-define=KAYAN_KEY_HOME=C:\path\to\throwaway\key\folder \
///     --dart-define=KAYAN_REPO_ROOT=C:\path\to\repo
///
/// Without KAYAN_LIVE_API it is skipped: on a machine with no program running
/// it proves nothing, and a test that quietly passes there would be worse than
/// no test.
const _liveApi = String.fromEnvironment('KAYAN_LIVE_API');
const _keyHome = String.fromEnvironment('KAYAN_KEY_HOME');
const _repoRoot = String.fromEnvironment('KAYAN_REPO_ROOT');
const _username = String.fromEnvironment('KAYAN_LOGIN_USER', defaultValue: 'admin');

/// The company to sign in as. Empty on an installation with one company. The
/// installed proof creates a second company before this runs, and the program
/// keeps the session it signed in with last, so without this the screen path
/// would be walked on whichever company the machine happened to hold.
const _company = String.fromEnvironment('KAYAN_LOGIN_COMPANY');
const _password = String.fromEnvironment('KAYAN_LOGIN_PASSWORD', defaultValue: 'Shop@12345');
const _plugin = String.fromEnvironment('KAYAN_PLUGIN', defaultValue: 'maintenance');

final _uuid = RegExp(r'[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}');

bool _contains(String text, List<String> needles) =>
    needles.any((needle) => text.contains(needle));

/// Every line of text the program is showing.
///
/// The screen's own messages are drawn as SelectableText - a refusal, a success
/// notice, the company id - so a reader that only looked at Text saw the screen
/// as if those messages were not there, and a phase failed on a screen that had
/// already done what it was asked.
List<String> _texts(WidgetTester tester) => [
      ...tester.widgetList<Text>(find.byType(Text)).map((widget) => widget.data ?? ''),
      ...tester
          .widgetList<SelectableText>(find.byType(SelectableText))
          .map((widget) => widget.data ?? ''),
    ].map((text) => text.trim()).where((text) => text.isNotEmpty).toList();

/// Pumps until [ready] holds, so a slow first frame or a licence check does not
/// read as a missing screen. Returns false when it never became true.
Future<bool> _until(WidgetTester tester, bool Function() ready, {int seconds = 60}) async {
  for (var i = 0; i < seconds * 2; i++) {
    if (ready()) return true;
    await tester.pump(const Duration(milliseconds: 500));
  }
  return ready();
}

/// Brings a widget into view: the add-ons screen is a long list and the key box
/// and its button sit below the fold on a laptop window.
Future<void> _reveal(WidgetTester tester, Finder finder) async {
  if (finder.evaluate().isEmpty) {
    final scrollables = find.byType(Scrollable);
    if (scrollables.evaluate().isNotEmpty) {
      for (var i = 0; i < 8 && finder.evaluate().isEmpty; i++) {
        await tester.drag(scrollables.last, const Offset(0, -400));
        await tester.pump(const Duration(milliseconds: 250));
      }
    }
  }
  if (finder.evaluate().isNotEmpty) {
    await tester.ensureVisible(finder.first);
    await tester.pump(const Duration(milliseconds: 300));
  }
}

/// Every line of text on the screen, for a failure that says what was there
/// instead of only what was missing.
void _dump(WidgetTester tester, String when) {
  final texts = _texts(tester).toSet().take(40).join(' | ');
  // ignore: avoid_print
  print('on screen $when: $texts');
}

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('the add-on is turned on and used from its own screens', (tester) async {
    if (_liveApi.isEmpty || _keyHome.isEmpty) {
      // ignore: avoid_print
      print('skipped: KAYAN_LIVE_API / KAYAN_KEY_HOME were not given, so no program is under test');
      return;
    }

    tester.view.physicalSize = const Size(1600, 1200);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final results = <String, String>{};
    Future<void> phase(String name, Future<void> Function() body) async {
      try {
        await body();
        results[name] = 'ok';
        // ignore: avoid_print
        print('PHASE $name: ok');
      } catch (error) {
        results[name] = 'failed: $error';
        // ignore: avoid_print
        print('PHASE $name: failed: $error');
        _dump(tester, 'in $name');
      }
    }

    if (_company.isNotEmpty) {
      // The machine keeps the session it signed in with last, and the proof has
      // just signed in as another company to photograph its menu. Signing in as
      // the company named here means starting from the sign-in screen.
      await TokenStore().clear();
      await TokenStore().clearRememberedLogin();
    }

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
    bool appUp() => find.byType(Scaffold).evaluate().isNotEmpty;

    String companyId = '';

    await phase('signin', () async {
      await _until(tester, () => loginShown() || appUp());
      if (loginShown()) {
        final user = find.widgetWithText(TextFormField, 'Username').evaluate().isNotEmpty
            ? find.widgetWithText(TextFormField, 'Username')
            : find.widgetWithText(TextFormField, 'اسم المستخدم');
        final pass = find.widgetWithText(TextFormField, 'Password').evaluate().isNotEmpty
            ? find.widgetWithText(TextFormField, 'Password')
            : find.widgetWithText(TextFormField, 'كلمة المرور');
        await tester.enterText(user.first, _username);
        if (_company.isNotEmpty) {
          final code = find.widgetWithText(TextFormField, 'Company code').evaluate().isNotEmpty
              ? find.widgetWithText(TextFormField, 'Company code')
              : find.widgetWithText(TextFormField, 'كود الشركة');
          expect(code, findsWidgets, reason: 'signing in as a named company needs the company code field');
          await tester.enterText(code.first, _company);
          await tester.pump(const Duration(milliseconds: 200));
        }
        await tester.enterText(pass.first, _password);
        await tester.pump(const Duration(milliseconds: 300));
        final button = find.widgetWithText(FilledButton, 'Sign In').evaluate().isNotEmpty
            ? find.widgetWithText(FilledButton, 'Sign In')
            : find.widgetWithText(FilledButton, 'تسجيل الدخول');
        expect(button, findsWidgets, reason: 'the sign-in button must be on the sign-in screen');
        await tester.tap(button.last);
        final signedIn = await _until(tester, () => !loginShown());
        expect(signedIn, isTrue, reason: 'signing in must leave the sign-in screen');
      } else {
        // The runner's program is already signed in: that is not a failure.
        // ignore: avoid_print
        print('note: the program was already signed in');
      }
      expect(appUp(), isTrue, reason: 'the program must be running');
    });

    // The menu keeps its sections in group popups; the card that opens this
    // screen from Settings is proved by a widget test, so the screen is opened
    // on its own route through the program's router.
    Future<void> openAddons() async {
      final context = tester.element(
        find.byType(Scaffold).evaluate().isNotEmpty ? find.byType(Scaffold).first : find.byType(ErpApp),
      );
      GoRouter.of(context).go('/settings/addons');
      final opened = await _until(tester, () => find.byType(AddonsScreen).evaluate().isNotEmpty);
      expect(opened, isTrue, reason: 'the add-ons screen must open');
    }

    await phase('open-addons', openAddons);

    await phase('read-company-id', () async {
      // The card is drawn from the first frame, but the program still has to
      // paint it: read it only once it is on screen.
      final ready = await _until(tester, () => find.byType(SelectableText).evaluate().isNotEmpty, seconds: 30);
      if (!ready) _dump(tester, 'waiting for the company card');
      final shown = tester
          .widgetList<SelectableText>(find.byType(SelectableText))
          .map((widget) => widget.data ?? '')
          .where((text) => _uuid.hasMatch(text))
          .toList();
      expect(shown, isNotEmpty, reason: 'the screen must show the company id');
      companyId = _uuid.firstMatch(shown.first)!.group(0)!;
      // ignore: avoid_print
      print('company id read from the screen: $companyId');
    });

    var key = '';
    var pluginOnScreen = '';
    Future<void> issueKey() async {
      expect(companyId, isNotEmpty, reason: 'no company id was read from the screen');
      expect(pluginOnScreen, isNotEmpty, reason: 'the screen must say which add-on the key is for');
      final repo = _repoRoot.isNotEmpty ? _repoRoot : Directory.current.path;
      final generator = File('$repo/tools/license-generator/kayan-license.mjs');
      expect(generator.existsSync(), isTrue, reason: 'the key tool must be in the repository');
      final issued = await Process.run('node', <String>[
        generator.path,
        'issue',
        'plugin',
        '--plugin',
        pluginOnScreen,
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
      key = RegExp(r'KYNP1\.[A-Za-z0-9._-]+').firstMatch('${issued.stdout}')?.group(0) ?? '';
      expect(key, isNotEmpty, reason: 'the tool must print the key');
    }

    // The add-on the screen is asking a key for. Read from the screen rather
    // than assumed: a key for one add-on pasted into a form naming another is
    // refused by design, and minting the key first meant the test could only
    // pass if its own guess about the form's default was right.
    final selectedId = RegExp(r'\(([a-z][a-z0-9-]*)\)');
    String readSelected() {
      final texts = tester
          .widgetList<Text>(find.descendant(
            of: find.byType(DropdownButtonFormField<String>),
            matching: find.byType(Text),
          ))
          .map((widget) => widget.data ?? '')
          .join(' ');
      return selectedId.firstMatch(texts)?.group(1) ?? '';
    }

    await phase('choose-addon', () async {
      // The form is drawn after the installed list arrives, so the selector is
      // waited for rather than assumed present.
      final ready = await _until(
        tester,
        () => find.byType(DropdownButtonFormField<String>).evaluate().isNotEmpty,
        seconds: 40,
      );
      if (!ready) _dump(tester, 'waiting for the add-on selector');
      final selector = find.byType(DropdownButtonFormField<String>);
      expect(selector, findsOneWidget, reason: 'the screen must offer the add-on selector');
      final current = readSelected();
      if (current.isNotEmpty && current == _plugin) {
        // The screen is already naming the add-on this test is about, and a
        // tap that changes nothing is one more chance for a tap to land wrong.
        pluginOnScreen = current;
        // ignore: avoid_print
        print('the screen already names the add-on: $current');
        return;
      }
      await _reveal(tester, selector);
      await tester.tap(selector);
      await tester.pumpAndSettle();
      final option = find.textContaining('($_plugin)');
      expect(option, findsWidgets, reason: 'the selector must list the add-on this proof is about');
      await tester.tap(option.last);
      await tester.pumpAndSettle();
      if (find.byType(AddonsScreen).evaluate().isEmpty) {
        await openAddons();
      }
      pluginOnScreen = readSelected();
      expect(pluginOnScreen, _plugin, reason: 'the selector must now name the add-on this proof is about');
    });

    await phase('issue-key', issueKey);

    await phase('activate', () async {
      expect(key, isNotEmpty, reason: 'no key was issued');
      // Choosing the add-on closes the selector and rebuilds the list, and on a
      // real window that has left the screen before the key card was drawn: the
      // screen is opened again when it is no longer the one on show, which is
      // what a person does too, and the box is only read inside it.
      if (find.byType(AddonsScreen).evaluate().isEmpty) {
        await openAddons();
      }
      // The add-on list and the key card load after the company card, so wait
      // for the key box to be drawn before looking for it.
      // The field is labelled by the program's own string, and the string is
      // "Activity key" / «مفتاح النشاط» - the screen calls the add-on an
      // activity. The old "Add-on key" / «مفتاح الإضافة» was a name the program
      // never drew, so this step failed on a screen that was working.
      Finder keyField() {
        for (final label in const ['Activity key', 'مفتاح النشاط', 'Add-on key', 'مفتاح الإضافة']) {
          final field = find.widgetWithText(TextField, label);
          if (field.evaluate().isNotEmpty) return field;
        }
        return find.widgetWithText(TextField, 'Activity key');
      }

      final boxReady = await _until(
        tester,
        () => keyField().evaluate().isNotEmpty,
        seconds: 40,
      );
      if (!boxReady) _dump(tester, 'waiting for the key box');
      final keyBox = keyField();
      expect(keyBox, findsWidgets, reason: 'the screen must offer the key box');
      await _reveal(tester, keyBox);
      await tester.enterText(keyBox, key);
      await tester.pump(const Duration(milliseconds: 300));
      // The button is labelled by the program's own string: "Turn on" in
      // English, «تفعيل» in Arabic. The old "Activate" was a name the program
      // never drew, so the step failed on a screen that was working.
      Finder activateButton() {
        for (final label in const ['Turn on', 'Activate', 'تفعيل']) {
          final button = find.widgetWithText(FilledButton, label);
          if (button.evaluate().isNotEmpty) return button;
        }
        return find.widgetWithText(FilledButton, 'Turn on');
      }

      final button = activateButton();
      expect(button, findsWidgets, reason: 'the screen must offer the button that turns the activity on');
      await _reveal(tester, button);
      await tester.tap(button);
      // And the confirmation it draws: "The activity … is on for this company."
      final said = await _until(tester, () => _texts(tester).any((text) => _contains(
            text,
            ['is on for this company', 'اتفعّل للشركة', 'is now enabled', 'اتفعّلت للشركة'],
          )));
      expect(said, isTrue, reason: 'the screen must report the activation it performed');
      // The add-on's screens are the menu's job, and they are not a section of
      // their own: the work they do is filed under the section that work
      // belongs to, so the maintenance orders appear inside «العمليات» as soon
      // as the add-on is enabled.
      final sectionReady = await _until(
        tester,
        () => find.byKey(const ValueKey('nav-group-operations'), skipOffstage: false).evaluate().isNotEmpty,
        seconds: 40,
      );
      if (!sectionReady) _dump(tester, 'waiting for the operations section');
      expect(
        find.byKey(const ValueKey('nav-group-operations'), skipOffstage: false),
        findsOneWidget,
        reason: 'the section the add-on work belongs to must be in the menu after activation',
      );
    });

    await phase('open-addon-screen', () async {
      // From the menu: the add-on's screens are entries inside the section
      // their work belongs to - never a section named after the add-on.
      final section = find.byKey(const ValueKey('nav-group-operations'), skipOffstage: false);
      expect(section, findsOneWidget, reason: 'the section the add-on work belongs to must be in the menu');
      await _reveal(tester, section);
      await tester.tap(section);
      await tester.pump(const Duration(milliseconds: 600));

      // The orders screen is an entry of the maintenance add-on, and it can sit
      // well below the fold: operations alone carries twenty-seven entries.
      final entry = find.text('أوامر الصيانة');
      // The menu builds its rows lazily, so an entry below the fold is not in
      // the tree yet: the column itself is scrolled until it is.
      final navList = find.byKey(const Key('erp-shell-nav-list'));
      for (var step = 0; step < 25 && entry.evaluate().isEmpty; step++) {
        if (navList.evaluate().isEmpty) break;
        await tester.drag(navList, const Offset(0, -200));
        await tester.pump(const Duration(milliseconds: 120));
      }
      expect(entry, findsWidgets, reason: "the add-on's list screens must be menu entries");
      await _reveal(tester, entry.first);
      await tester.tap(entry.first);
      final opened = await _until(tester, () => find.byType(PluginScreenPage).evaluate().isNotEmpty);
      expect(opened, isTrue, reason: "the add-on's own screen must open from the menu");
      // Reading: the list draws rows the program returned.
      await tester.pump(const Duration(seconds: 2));
      // ignore: avoid_print
      print('add-on screen rows: ${_texts(tester).take(12).join(' | ')}');
      expect(_texts(tester).length, greaterThan(3), reason: 'the screen must draw something');
    });

    await phase('create-order-from-screen', () async {
      // Writing: the action the orders screen declares is a button on it, and
      // the form it opens is the add-on's own.
      final action = find.byKey(const ValueKey('plugin-action-new-order'));
      if (action.evaluate().isNotEmpty) {
        await _reveal(tester, action);
        await tester.tap(action.first);
        await tester.pump(const Duration(milliseconds: 600));
      } else {
        final context = tester.element(find.byType(Scaffold).first);
        GoRouter.of(context).go('/addons/$_plugin/new-order');
      }
      final opened = await _until(tester, () => find.byType(PluginScreenPage).evaluate().isNotEmpty);
      expect(opened, isTrue, reason: 'the new-order form must open');
      await tester.pump(const Duration(seconds: 1));

      // The customer is chosen from the program's own picker. The field is
      // found by its key: the shell draws each field's label above the field,
      // so the label is no longer part of the field widget to search for.
      final customerField = find.byKey(const ValueKey('plugin-field-customerId'));
      expect(customerField, findsOneWidget, reason: 'the form must offer the customer field');
      await _reveal(tester, customerField.first);
      await tester.tap(customerField.first);
      await tester.pump(const Duration(seconds: 2));
      final firstRow = find.byType(InkWell);
      expect(firstRow, findsWidgets, reason: 'the customer picker must list customers');
      // Pick the first customer row the picker draws.
      await tester.tap(firstRow.last);
      await tester.pump(const Duration(seconds: 2));

      final fault = find.byKey(const ValueKey('plugin-field-fault'));
      expect(fault, findsOneWidget, reason: 'the form must offer the fault field');
      await _reveal(tester, fault);
      await tester.enterText(fault, 'عطل من الشاشة');
      final device = find.byKey(const ValueKey('plugin-field-deviceName'));
      if (device.evaluate().isNotEmpty) await tester.enterText(device, 'جهاز من الشاشة');
      await tester.pump(const Duration(milliseconds: 300));

      // The button is labelled in the program's own language: the runner draws
      // English unless the proof switches it, so "Save" is the label here.
      Finder saveButton() {
        for (final label in const ['حفظ', 'Save']) {
          final button = find.widgetWithText(FilledButton, label);
          if (button.evaluate().isNotEmpty) return button;
        }
        return find.widgetWithText(FilledButton, 'حفظ');
      }

      final save = saveButton();
      expect(save, findsWidgets, reason: 'the form must offer Save');
      await _reveal(tester, save);
      await tester.tap(save.first);
      final saved = await _until(tester, () => _texts(tester).any((text) => _contains(
            text,
            ['تم الحفظ', 'Saved'],
          )), seconds: 20);
      if (!saved) _dump(tester, 'after pressing Save');
      expect(saved, isTrue, reason: 'the order must be saved from the screen');
      // ignore: avoid_print
      print('order saved from the screen: ${_texts(tester).take(10).join(' | ')}');
    });

    // ignore: avoid_print
    print('SCREEN PROOF ${results.entries.map((e) => '${e.key}=${e.value}').join(' | ')}');

    // A phase records its failure instead of throwing, so that one broken step
    // still prints what the next steps saw. That must not let the test end
    // green: every phase has to be ok for this run to count as proof, or a
    // report can show success while the add-on never activated.
    final failedPhases = results.entries
        .where((entry) => entry.value != 'ok')
        .map((entry) => '${entry.key}: ${entry.value}')
        .toList(growable: false);
    expect(failedPhases, isEmpty, reason: 'the screen path did not complete: ${failedPhases.join(' | ')}');
  });
}
