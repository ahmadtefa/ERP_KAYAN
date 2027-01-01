import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/router/app_router.dart';
import 'package:erp_kayan/app/shell/erp_shell.dart';
import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/accounting/presentation/providers/chart_of_accounts_providers.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/plugins/data/plugins_data_source.dart';
import 'package:erp_kayan/features/plugins/domain/plugin_screen.dart';
import 'package:erp_kayan/features/plugins/presentation/providers/plugins_providers.dart';
import 'package:erp_kayan/features/settings/presentation/providers/appearance_provider.dart';
import 'package:erp_kayan/features/settings/presentation/providers/company_providers.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import '../widget/test_harness.dart';
import 'screenshot_fixtures.dart';

/// Where an add-on's screens sit in the side menu, drawn and asserted.
///
/// The requirement is Ahmed's own words: an asset is used and not sold, a crop
/// cycle is work and not stock, a harvest *receipt* is stock and the harvest
/// itself is work, and anything that moves goods belongs in inventory. The map
/// in `erp_shell.dart` is that sentence; this test is what stops it drifting.
///
/// The screens below are the real ones each package declares, read from the
/// manifests, so a screen a newer package adds and nobody files is caught here
/// rather than by a shop that cannot find it.
class _ScreensApi implements PluginsDataSource {
  _ScreensApi(this.screens);

  final List<PluginScreen> screens;

  @override
  Future<List<PluginScreen>> fetchScreens() async => screens;

  @override
  Future<List<Map<String, dynamic>>> fetchRows(PluginScreen screen, {Map<String, dynamic>? query}) async =>
      const [];

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _ShellApi extends ApiClient {
  _ShellApi()
      : super(
          AppConfig.forLocalServer('http://screenshot.invalid/api/v1'),
          FakeTokenStore(),
        );

  @override
  Future<Map<String, dynamic>> get(String path, {Map<String, dynamic>? query}) async => {'blocked': false};

  @override
  Future<Map<String, dynamic>> getObject(String path, {Map<String, dynamic>? query}) async => {'blocked': false};
}

PluginScreen _screen(String pluginId, String pluginNameAr, String id, String titleAr,
        {PluginScreenType type = PluginScreenType.list, String? permission}) =>
    PluginScreen(
      pluginId: pluginId,
      pluginNameAr: pluginNameAr,
      id: id,
      titleAr: titleAr,
      type: type,
      endpoint: '/plugins/$pluginId/$id',
      permission: permission ?? 'plugin.$pluginId.$id.read',
      columns: const [],
      fields: const [],
      actions: const [],
      rowActions: const [],
    );

/// Every screen the five shipped activities declare, with the type and
/// permission the package gives it.
final _activityScreens = <PluginScreen>[
  // الزراعة
  _screen('agriculture', 'الزراعة', 'lands', 'الأراضي'),
  _screen('agriculture', 'الزراعة', 'new-land', 'أرض جديدة', type: PluginScreenType.form),
  _screen('agriculture', 'الزراعة', 'cycles', 'الدورات الزراعية'),
  _screen('agriculture', 'الزراعة', 'harvests', 'الحصاد'),
  _screen('agriculture', 'الزراعة', 'harvest-alerts', 'حصاد مستحق قريب'),
  _screen('agriculture', 'الزراعة', 'cycle-supplies', 'مستلزمات الدورة'),
  _screen('agriculture', 'الزراعة', 'expenses', 'مصروفات الدورات'),
  _screen('agriculture', 'الزراعة', 'land-rents', 'إيجار الأراضي'),
  _screen('agriculture', 'الزراعة', 'labor-kinds', 'أنواع العمالة'),
  _screen('agriculture', 'الزراعة', 'report-cycles', 'تكلفة الدورات'),
  _screen('agriculture', 'الزراعة', 'report-seasons', 'مقارنة المواسم'),
  _screen('agriculture', 'الزراعة', 'settings', 'إعدادات الزراعة'),
  // الصيانة
  _screen('maintenance', 'الصيانة', 'devices', 'الأجهزة'),
  _screen('maintenance', 'الصيانة', 'device-history', 'سجل صيانة الأجهزة'),
  _screen('maintenance', 'الصيانة', 'orders', 'أوامر الصيانة'),
  _screen('maintenance', 'الصيانة', 'report-orders', 'ربحية أوامر الصيانة'),
  _screen('maintenance', 'الصيانة', 'settings', 'إعدادات الصيانة'),
  // التصنيع
  _screen('manufacturing', 'التصنيع', 'recipes', 'وصفات التصنيع'),
  _screen('manufacturing', 'التصنيع', 'recipe-lines', 'مكونات الوصفات'),
  _screen('manufacturing', 'التصنيع', 'productions', 'عمليات الإنتاج'),
  _screen('manufacturing', 'التصنيع', 'settings', 'إعدادات التصنيع'),
  // التصنيع المتقدم
  _screen('manufacturing-pro', 'تصنيع متقدم', 'boms', 'وصفات التصنيع المتقدم'),
  _screen('manufacturing-pro', 'تصنيع متقدم', 'orders', 'أوامر الإنتاج'),
  _screen('manufacturing-pro', 'تصنيع متقدم', 'work-centers', 'مراكز العمل'),
  _screen('manufacturing-pro', 'تصنيع متقدم', 'standards', 'التكلفة المعيارية'),
  _screen('manufacturing-pro', 'تصنيع متقدم', 'report-mrp', 'الاحتياج مقابل المتاح (MRP)'),
  _screen('manufacturing-pro', 'تصنيع متقدم', 'settings', 'إعدادات التصنيع المتقدم'),
  // الحلاب
  _screen('dairy', 'مزرعة الحلاب', 'animals', 'القطيع'),
  _screen('dairy', 'مزرعة الحلاب', 'receptions', 'استلام اللبن في المصنع'),
  _screen('dairy', 'مزرعة الحلاب', 'productions', 'الإنتاج'),
  _screen('dairy', 'مزرعة الحلاب', 'feed-issues', 'صرف العليقة'),
  _screen('dairy', 'مزرعة الحلاب', 'outlets', 'منافذ البيع'),
  _screen('dairy', 'مزرعة الحلاب', 'overheads', 'مصاريف التشغيل'),
  _screen('dairy', 'مزرعة الحلاب', 'settings', 'إعدادات المزرعة'),
];

/// What the map says, as a sentence a person can read: section → screens.
const _expected = <String, List<String>>{
  'العمليات': ['الدورات الزراعية', 'الحصاد', 'حصاد مستحق قريب', 'عمليات الإنتاج', 'أوامر الإنتاج', 'الإنتاج', 'أوامر الصيانة'],
  'الأصول': ['الأراضي', 'الأجهزة', 'سجل صيانة الأجهزة', 'مراكز العمل'],
  'المخزون': ['مستلزمات الدورة', 'استلام اللبن في المصنع', 'صرف العليقة', 'وصفات التصنيع', 'مكونات الوصفات', 'وصفات التصنيع المتقدم', 'القطيع'],
  'المبيعات': ['منافذ البيع'],
  'المحاسبة': ['مصروفات الدورات', 'إيجار الأراضي', 'مصاريف التشغيل', 'التكلفة المعيارية'],
  'التحليل': ['تكلفة الدورات', 'مقارنة المواسم', 'ربحية أوامر الصيانة', 'الاحتياج مقابل المتاح (MRP)'],
  'الإعدادات': ['أنواع العمالة', 'إعدادات الزراعة', 'إعدادات الصيانة', 'إعدادات التصنيع', 'إعدادات التصنيع المتقدم', 'إعدادات المزرعة'],
};

final _menu = find.byKey(const Key('erp-shell-nav-list'));

/// A text anywhere in the menu, including a heading the scroll has pushed out
/// of the viewport: the accordion builds every section up front, so a heading
/// being offstage is not a heading being missing.
Finder _inMenu(String text) =>
    find.descendant(of: _menu, matching: find.text(text, skipOffstage: false));
final _frame = GlobalKey();

Future<void> _loadFonts() async {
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
  for (final root in roots) {
    final candidate = File('$root/bin/cache/artifacts/material_fonts/MaterialIcons-Regular.otf');
    if (candidate.existsSync()) {
      final icons = FontLoader('MaterialIcons')
        ..addFont(Future.value(ByteData.sublistView(await candidate.readAsBytes())));
      await icons.load();
      break;
    }
  }
}

Future<void> _pumpShell(WidgetTester tester, {Size size = const Size(1440, 900)}) async {
  tester.view.physicalSize = size;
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
      key: _frame,
      child: ProviderScope(
        overrides: [
          appearanceProvider.overrideWith(_FixedAppearance.new),
          tokenStoreProvider.overrideWithValue(FakeTokenStore()),
          authRepositoryProvider.overrideWithValue(FakeAuthRepository()),
          apiClientProvider.overrideWithValue(_ShellApi()),
          currentUserProvider.overrideWithValue(screenshotAdmin),
          pluginsDataSourceProvider.overrideWithValue(_ScreensApi(_activityScreens)),
          chartOfAccountsProvider.overrideWith(FakeChartOfAccountsController.new),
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
}

class _FixedAppearance extends AppearanceController {
  @override
  Future<Appearance> build() async => const Appearance(topNavigation: false);
}

/// Opens one section by the key the shell gives its heading.
Future<void> _open(WidgetTester tester, String group) async {
  final heading = find.byKey(ValueKey('nav-group-$group'));
  await tester.scrollUntilVisible(
    heading,
    120,
    scrollable: find.descendant(of: _menu, matching: find.byType(Scrollable)),
  );
  await tester.ensureVisible(heading);
  await tester.pumpAndSettle();
  await tester.tap(heading);
  await tester.pumpAndSettle();
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUpAll(_loadFonts);

  // A viewport tall enough to hold the whole column: the list builds its rows
  // lazily, so a heading that has scrolled away is unmounted and a finder
  // would call it missing. Assertions run against a column that is all there.
  const tall = Size(1440, 3600);

  testWidgets('every add-on screen sits under the section Ahmed named', (tester) async {
    await _pumpShell(tester, size: tall);

    const groups = <String, String>{
      'operations': 'العمليات',
      'assets': 'الأصول',
      'inventory': 'المخزون',
      'sales': 'المبيعات',
      'accounting': 'المحاسبة',
      'insights': 'التحليل',
      'settings': 'الإعدادات',
    };
    final seen = <String>{};
    for (final entry in groups.entries) {
      await _open(tester, entry.key);
      for (final screen in _expected[entry.value] ?? const <String>[]) {
        expect(_inMenu(screen), findsOneWidget, reason: '«$screen» must be under «${entry.value}»');
        seen.add(screen);
      }
    }

    // Nothing the packages offer may be lost: every list and settings screen is
    // either under a section above or the test says which one fell through.
    final missing = <String>[
      for (final screen in _activityScreens)
        if (screen.type != PluginScreenType.form && !seen.contains(screen.titleAr)) screen.titleAr,
    ];
    expect(missing, isEmpty, reason: 'these add-on screens are in no section: ${missing.join(', ')}');
  });

  testWidgets('the whole menu, section by section, is written down', (tester) async {
    await _pumpShell(tester, size: tall);
    final lines = <String>[];
    for (final key in const [
      'overview',
      'operations',
      'assets',
      'parties',
      'inventory',
      'sales',
      'purchases',
      'accounting',
      'insights',
      'settings',
      'administration',
    ]) {
      final heading = find.byKey(ValueKey('nav-group-$key'), skipOffstage: false);
      if (heading.evaluate().isEmpty) continue;
      await _open(tester, key);
      final labels = tester
          .widgetList<Text>(find.descendant(of: _menu, matching: find.byType(Text, skipOffstage: false)))
          .map((widget) => widget.data ?? '')
          .where((text) => text.trim().isNotEmpty)
          .toList();
      // Everything after the open section's own rows is the next heading; the
      // rows of the open section are what sits between its heading and the
      // first row of another one.
      lines.add('$key: ${labels.join(' | ')}');
    }
    // ignore: avoid_print
    print('SIDEBAR\n${lines.join('\n')}');
  });

  testWidgets('a picture of the column with one section open', (tester) async {
    final path = Platform.environment['KAYAN_SIDEBAR_SHOT'];
    if (path == null) return;
    await _pumpShell(tester, size: const Size(1440, 1000));
    final open = Platform.environment['KAYAN_SIDEBAR_OPEN'] ?? 'operations';
    if (find.byKey(ValueKey('nav-group-$open')).evaluate().isNotEmpty) {
      await _open(tester, open);
    }
    await tester.runAsync(() async {
      final boundary = _frame.currentContext!.findRenderObject()! as RenderRepaintBoundary;
      final image = await boundary.toImage();
      final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
      File(path).writeAsBytesSync(bytes!.buffer.asUint8List());
    });
  });
}
