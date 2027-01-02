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

/// Photographs the core screens Ahmed asked to be simplified, on the program
/// the shop actually runs.
///
/// The pictures are taken from the program's own window while it is running,
/// at the size a laptop shows it (1366x768), by opening each screen on the
/// program's own router and reading the painted frame back. Nothing here calls
/// an endpoint or builds a screen by hand: what is photographed is what the
/// installed program draws.
///
/// Run:
///   flutter test integration_test/core_screens_test.dart -d windows \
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

/// The company to sign in as. Empty on an installation with one company; the
/// two-company proof passes the second company's code here so the picture it
/// takes is that company's own menu, not whichever company the program picked.
const _company = String.fromEnvironment('KAYAN_LOGIN_COMPANY');

/// Which of the screens to photograph, by name, comma separated. Empty means
/// all of them; the two-company proof asks for the dashboard alone, because
/// the menu is what it is proving.
const _only = String.fromEnvironment('KAYAN_SHOT_ONLY');

/// Section names the menu must show, and must not show, comma separated. The
/// two-company proof passes each company's own add-on here, so the picture and
/// the check say the same thing: this company has its add-on and not the
/// other's.
const _expectMenu = String.fromEnvironment('KAYAN_EXPECT_MENU');
const _expectNoMenu = String.fromEnvironment('KAYAN_EXPECT_NO_MENU');

/// The menu section an add-on draws, by the add-on's own id. The proof passes
/// ids rather than Arabic names: the command line it builds is plain ASCII, so
/// nothing about the runner's code page can change what is being checked.
// An add-on is not a menu section of its own: its screens are drawn inside the
// core section their work belongs to, and the add-on's name appears nowhere in
// the menu (see `_activityItems` in erp_shell.dart). What the menu must show for
// a company with an activity is that activity's own screens, so each entry here
// is the title of one of its list screens.
const _sectionOf = <String, String>{
  'agriculture': 'الأراضي',
  'manufacturing': 'عمليات الإنتاج',
  'manufacturing-pro': 'أوامر الإنتاج',
  'maintenance': 'أوامر الصيانة',
  'dairy': 'القطيع',
};

List<String> _names(String value) => value
    .split(',')
    .map((name) => name.trim())
    .where((name) => name.isNotEmpty)
    .toList();

/// `KAYAN_MENU_DUMP=1` reads the whole side menu instead of photographing
/// screens: every section it draws, and every entry inside it, printed as
/// "section :: entry" for the company that is signed in. The proof compares
/// that list with the screens the server says the company's add-ons offer, so
/// a screen that no section carries is caught by name.
const _menuDump = String.fromEnvironment('KAYAN_MENU_DUMP');

/// The menu's sections, in the order the column draws them, with the heading
/// each one shows. A section the company has nothing for is not drawn at all,
/// which is why the dump reports it as absent rather than empty.
const _menuGroups = <String, String>{
  'overview': 'نظرة عامة',
  'operations': 'العمليات',
  'assets': 'الأصول',
  'parties': 'العملاء والموردون',
  'inventory': 'المخزون',
  'sales': 'المبيعات',
  'purchases': 'المشتريات',
  'accounting': 'المحاسبة',
  'insights': 'التحليل',
  'settings': 'الإعدادات',
  'administration': 'الإدارة والبيانات',
};

/// The heading each section draws, in both languages. The runner's window is
/// English unless the proof switches the program to Arabic, and a dump that
/// only knew the Arabic heading read every section as empty.
const _menuGroupHeadings = <String, List<String>>{
  'overview': ['نظرة عامة', 'Overview'],
  'operations': ['العمليات', 'Operations'],
  'assets': ['الأصول', 'Assets'],
  'parties': ['العملاء والموردون', 'Parties'],
  'inventory': ['المخزون', 'Inventory'],
  'sales': ['المبيعات', 'Sales'],
  'purchases': ['المشتريات', 'Purchasing'],
  'accounting': ['المحاسبة', 'Accounting'],
  'insights': ['التحليل', 'Insights'],
  'settings': ['الإعدادات', 'Settings'],
  'administration': ['الإدارة والبيانات', 'Administration'],
};

/// Every heading, in either language: what is *not* an entry.
final _allHeadings = _menuGroupHeadings.values.expand((names) => names).toSet();

/// The section each activity's screens are drawn in, by the add-on's id. The
/// menu has no section named after an add-on: its screens sit under the work
/// they belong to, so the check has to open that section before looking.
const _groupOf = <String, String>{
  'agriculture': 'assets',
  'manufacturing': 'operations',
  'manufacturing-pro': 'operations',
  'maintenance': 'operations',
  'dairy': 'assets',
};

const _width = 1366.0;
const _height = 768.0;

/// The four screens, in the order the proof reads them.
const _screens = <({String name, String route})>[
  (name: '01-dashboard', route: AppRoutes.dashboard),
  (name: '02-items', route: AppRoutes.items),
  (name: '03-stock-documents', route: AppRoutes.stockDocuments),
  (name: '04-sales-invoices', route: AppRoutes.salesInvoices),
  (name: '05-customers', route: AppRoutes.customers),
  (name: '06-withholding', route: AppRoutes.withholding),
  (name: '07-notifications', route: AppRoutes.notifications),
  (name: '08-backup', route: AppRoutes.backup),
  (name: '09-import', route: AppRoutes.importData),
  (name: '10-licence', route: AppRoutes.licence),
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

/// Opens one section of the menu by the key its heading carries.
Future<void> _openGroup(WidgetTester tester, String key) async {
  final heading = find.byKey(ValueKey('nav-group-$key'), skipOffstage: false);
  if (heading.evaluate().isEmpty) return;
  await tester.ensureVisible(heading);
  await tester.pump(const Duration(milliseconds: 200));
  await tester.tap(heading, warnIfMissed: false);
  await tester.pump(const Duration(milliseconds: 600));
}

/// Reads every label the column is drawing right now, including the rows a
/// scroll has pushed out of the viewport: the list builds its rows lazily, so
/// reading only the first frame misses everything below the fold - which is
/// most of the menu once operations carries twenty-seven entries.
Future<List<String>> _labelsOnScreen(WidgetTester tester) async {
  final menu = find.byKey(const Key('erp-shell-nav-list'));
  final labels = <String>[];
  for (final widget in tester.widgetList<Text>(
    find.descendant(of: menu, matching: find.byType(Text, skipOffstage: false)),
  )) {
    final text = widget.data ?? '';
    if (text.trim().isNotEmpty) labels.add(text);
  }
  return labels;
}

/// Scrolls the column from top to bottom, collecting every label it draws.
Future<List<String>> _walkMenu(WidgetTester tester) async {
  final menu = find.byKey(const Key('erp-shell-nav-list'));
  final scrollable = find.descendant(of: menu, matching: find.byType(Scrollable));
  final seen = <String>[];
  void absorb(List<String> labels) {
    for (final label in labels) {
      if (!seen.contains(label)) seen.add(label);
    }
  }

  // Back to the top first: a previous section left the column scrolled.
  await tester.drag(scrollable, const Offset(0, 4000));
  await tester.pump(const Duration(milliseconds: 250));
  absorb(await _labelsOnScreen(tester));
  for (var step = 0; step < 60; step++) {
    await tester.drag(scrollable, const Offset(0, -200));
    await tester.pump(const Duration(milliseconds: 90));
    final before = seen.length;
    absorb(await _labelsOnScreen(tester));
    if (seen.length == before && step > 4) break;
  }
  return seen;
}

/// Opens one section and prints it: the heading, then every entry inside it.
///
/// Only one section is open at a time, so every label that is not a heading
/// belongs to the section that was opened.
Future<int> _dumpSection(WidgetTester tester, String key) async {
  final heading = find.byKey(ValueKey('nav-group-$key'), skipOffstage: false);
  if (heading.evaluate().isEmpty) {
    // ignore: avoid_print
    print('MENU-SECTION $key :: absent for this company');
    return 0;
  }
  await _openGroup(tester, key);
  final labels = await _walkMenu(tester);
  final items = labels.where((label) => !_allHeadings.contains(label)).toList();
  // ignore: avoid_print
  print('MENU-SECTION $key :: ${_menuGroups[key]} :: ${items.length} entries');
  for (final item in items) {
    // ignore: avoid_print
    print('MENU-ITEM $key :: ${_menuGroups[key]} :: $item');
  }
  return items.length;
}

/// Prints the whole menu for the company that is signed in.
Future<void> _dumpMenu(WidgetTester tester) async {
  var total = 0;
  for (final key in _menuGroups.keys) {
    total += await _dumpSection(tester, key);
  }
  // ignore: avoid_print
  print('MENU-TOTAL $total');
}

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('the ten screens Ahmed asked about are photographed', (tester) async {
    if (_liveApi.isEmpty || _shotDir.isEmpty) {
      // ignore: avoid_print
      print('skipped: KAYAN_LIVE_API / KAYAN_SHOT_DIR were not given, so there is no program to photograph');
      return;
    }

    tester.view.physicalSize = const Size(_width, _height);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    if (_company.isNotEmpty) {
      // The program remembers the session in the machine's keystore. A picture
      // of "this company's menu" is worthless if the program simply reopened
      // the company that was signed in before it, so the stored session and
      // the remembered login are dropped and the sign-in screen is the start.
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

    await _until(tester, () => loginShown() || find.byType(Scaffold).evaluate().isNotEmpty);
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
        expect(code, findsWidgets,
            reason: 'signing in as a named company needs the company code field');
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
      expect(await _until(tester, () => !loginShown()), isTrue,
          reason: 'signing in must leave the sign-in screen');
    }

    expect(find.byType(Scaffold).evaluate().isNotEmpty, isTrue, reason: 'the program must be running');

    if (_menuDump.isNotEmpty) {
      await _dumpMenu(tester);
      return;
    }

    // A section's entries are drawn only while it is open, and an add-on's
    // screens sit under the work they belong to - the harvest under operations,
    // the recipes under inventory. Opening those sections is what a person does
    // before looking for them, so the test does the same instead of reading a
    // collapsed menu and calling the screens missing.
    for (final group in _names(_expectMenu).map((id) => _groupOf[id]).whereType<String>().toSet()) {
      await _openGroup(tester, group);
    }

    // The column is read the same way the dump reads it: the section the work
    // belongs to is opened, then the whole column is scrolled and every label
    // collected. A plain text finder is not enough - the list builds its rows
    // lazily, so an entry below the fold is not in the tree to be found.
    //
    // The window is made tall first. A section with twenty-seven entries does
    // not fit in a laptop's 768 pixels, and a column read a screenful at a time
    // stopped collecting before it reached the entry it was looking for - which
    // is why this step failed while the dump of the same menu passed.
    tester.view.physicalSize = const Size(1440, 2400);
    await tester.pump(const Duration(milliseconds: 800));
    final menuLabels = <String>{};
    for (final id in _names(_expectMenu)) {
      final section = _sectionOf[id] ?? id;
      final group = _groupOf[id];
      if (group != null) await _openGroup(tester, group);
      menuLabels.addAll(await _walkMenu(tester));
      // Exact text: one add-on's title is a prefix of another's
      // ("وصفات التصنيع" and "وصفات التصنيع المتقدم"), and a contains-match made
      // the negative check below pass on the wrong add-on.
      expect(menuLabels.contains(section), isTrue,
          reason: 'the menu must show the add-on screen "$section" for this company');
      // ignore: avoid_print
      print('MENU has $section');
    }
    for (final id in _names(_expectNoMenu)) {
      final section = _sectionOf[id] ?? id;
      expect(menuLabels.contains(section), isFalse,
          reason: 'the menu must not show the "$section" screen for this company');
      // ignore: avoid_print
      print('MENU has no $section');
    }

    // Back to the laptop size the pictures are taken at: the tall window was
    // only so the column could be read whole.
    tester.view.physicalSize = const Size(_width, _height);
    await tester.pump(const Duration(milliseconds: 600));

    final wanted = _only.isEmpty
        ? _screens
        : _screens
              .where((screen) => _only.split(',').map((name) => name.trim()).contains(screen.name))
              .toList();
    expect(wanted, isNotEmpty, reason: 'KAYAN_SHOT_ONLY named no screen this test photographs');

    for (final screen in wanted) {
      final context = tester.element(find.byType(Scaffold).first);
      GoRouter.of(context).go(screen.route);
      final opened = await _until(tester, () => find.byType(Scaffold).evaluate().isNotEmpty, seconds: 45);
      expect(opened, isTrue, reason: 'the screen ${screen.name} must open');
      // The screen fetches its rows after it is built; the frame is read after
      // the program has had the time a person gives it to fill the table.
      await tester.pump(const Duration(seconds: 4));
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
