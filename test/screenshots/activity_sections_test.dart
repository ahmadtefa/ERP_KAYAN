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
  _screen('agriculture', 'الزراعة', 'lands', 'الأراضي', type: PluginScreenType.list),
  _screen('agriculture', 'الزراعة', 'cycles', 'الدورات الزراعية', type: PluginScreenType.list),
  _screen('agriculture', 'الزراعة', 'expenses', 'مصروفات الدورات', type: PluginScreenType.list),
  _screen('agriculture', 'الزراعة', 'labor-kinds', 'أنواع العمالة', type: PluginScreenType.list),
  _screen('agriculture', 'الزراعة', 'harvests', 'الحصاد', type: PluginScreenType.list),
  _screen('agriculture', 'الزراعة', 'cycle-supplies', 'مستلزمات الدورة', type: PluginScreenType.list),
  _screen('agriculture', 'الزراعة', 'land-rents', 'إيجار الأراضي', type: PluginScreenType.list),
  _screen('agriculture', 'الزراعة', 'report-cycles', 'تكلفة الدورات', type: PluginScreenType.list),
  _screen('agriculture', 'الزراعة', 'report-labor', 'تفصيل العمالة', type: PluginScreenType.list),
  _screen('agriculture', 'الزراعة', 'harvest-alerts', 'حصاد مستحق قريب', type: PluginScreenType.list),
  _screen('agriculture', 'الزراعة', 'report-seasons', 'مقارنة المواسم', type: PluginScreenType.list),
  _screen('agriculture', 'الزراعة', 'settings', 'إعدادات الزراعة', type: PluginScreenType.form),
  _screen('dairy', 'مزرعة الحلاب', 'animals', 'القطيع', type: PluginScreenType.list),
  _screen('dairy', 'مزرعة الحلاب', 'milkings', 'الحلب', type: PluginScreenType.list),
  _screen('dairy', 'مزرعة الحلاب', 'rations', 'العليقة', type: PluginScreenType.list),
  _screen('dairy', 'مزرعة الحلاب', 'ration-lines', 'مكونات العليقة', type: PluginScreenType.list),
  _screen('dairy', 'مزرعة الحلاب', 'feed-issues', 'صرف العليقة', type: PluginScreenType.list),
  _screen('dairy', 'مزرعة الحلاب', 'health', 'الصحة', type: PluginScreenType.list),
  _screen('dairy', 'مزرعة الحلاب', 'withdrawal', 'حالات سحب اللبن', type: PluginScreenType.list),
  _screen('dairy', 'مزرعة الحلاب', 'breedings', 'التناسق', type: PluginScreenType.list),
  _screen('dairy', 'مزرعة الحلاب', 'overheads', 'مصاريف التشغيل', type: PluginScreenType.list),
  _screen('dairy', 'مزرعة الحلاب', 'receptions', 'استلام اللبن في المصنع', type: PluginScreenType.list),
  _screen('dairy', 'مزرعة الحلاب', 'productions', 'الإنتاج', type: PluginScreenType.list),
  _screen('dairy', 'مزرعة الحلاب', 'production-inputs', 'مدخلات الإنتاج', type: PluginScreenType.list),
  _screen('dairy', 'مزرعة الحلاب', 'outlets', 'منافذ البيع', type: PluginScreenType.list),
  _screen('dairy', 'مزرعة الحلاب', 'outlet-transfers', 'تحويل للمنافذ', type: PluginScreenType.list),
  _screen('dairy', 'مزرعة الحلاب', 'outlet-sales', 'مبيعات المنافذ', type: PluginScreenType.list),
  _screen('dairy', 'مزرعة الحلاب', 'settings', 'إعدادات المزرعة', type: PluginScreenType.form),
  _screen('dairy', 'مزرعة الحلاب', 'report-milk', 'تقرير إنتاج اللبن', type: PluginScreenType.list),
  _screen('dairy', 'مزرعة الحلاب', 'report-cost', 'تقرير تكلفة اللتر', type: PluginScreenType.list),
  _screen('dairy', 'مزرعة الحلاب', 'report-animal', 'ربحية الرأس', type: PluginScreenType.list),
  _screen('dairy', 'مزرعة الحلاب', 'report-feed', 'استهلاك العليقة', type: PluginScreenType.list),
  _screen('dairy', 'مزرعة الحلاب', 'report-outlets', 'ربحية المنافذ', type: PluginScreenType.list),
  _screen('dairy', 'مزرعة الحلاب', 'report-herd', 'تكوين القطيع', type: PluginScreenType.list),
  _screen('dairy', 'مزرعة الحلاب', 'report-calvings', 'الولادات المتوقعة', type: PluginScreenType.list),
  _screen('maintenance', 'الصيانة', 'orders', 'أوامر الصيانة', type: PluginScreenType.list),
  _screen('maintenance', 'الصيانة', 'devices', 'الأجهزة', type: PluginScreenType.list),
  _screen('maintenance', 'الصيانة', 'device-history', 'سجل صيانة الأجهزة', type: PluginScreenType.list),
  _screen('maintenance', 'الصيانة', 'report-orders', 'ربحية أوامر الصيانة', type: PluginScreenType.list),
  _screen('maintenance', 'الصيانة', 'report-period', 'ربحية الصيانة للفترة', type: PluginScreenType.list),
  _screen('maintenance', 'الصيانة', 'report-technicians', 'أداء الفنيين', type: PluginScreenType.list),
  _screen('maintenance', 'الصيانة', 'report-faults', 'الأعطال المتكررة والأجهزة', type: PluginScreenType.list),
  _screen('maintenance', 'الصيانة', 'report-open', 'الأوامر المفتوحة والمتأخرة', type: PluginScreenType.list),
  _screen('maintenance', 'الصيانة', 'settings', 'إعدادات الصيانة', type: PluginScreenType.form),
  _screen('manufacturing', 'التصنيع', 'recipes', 'وصفات التصنيع', type: PluginScreenType.list),
  _screen('manufacturing', 'التصنيع', 'recipe-lines', 'مكونات الوصفات', type: PluginScreenType.list),
  _screen('manufacturing', 'التصنيع', 'productions', 'عمليات الإنتاج', type: PluginScreenType.list),
  _screen('manufacturing', 'التصنيع', 'settings', 'إعدادات التصنيع', type: PluginScreenType.form),
  _screen('manufacturing-pro', 'تصنيع متقدم', 'boms', 'وصفات التصنيع المتقدم', type: PluginScreenType.list),
  _screen('manufacturing-pro', 'تصنيع متقدم', 'bom-lines', 'مكونات الوصفات', type: PluginScreenType.list),
  _screen('manufacturing-pro', 'تصنيع متقدم', 'bom-levels', 'مستويات الوصفات (حتى الخام)', type: PluginScreenType.list),
  _screen('manufacturing-pro', 'تصنيع متقدم', 'standards', 'التكلفة المعيارية', type: PluginScreenType.list),
  _screen('manufacturing-pro', 'تصنيع متقدم', 'orders', 'أوامر الإنتاج', type: PluginScreenType.list),
  _screen('manufacturing-pro', 'تصنيع متقدم', 'order-components', 'مكونات الأوامر: المطلوب مقابل المصروف', type: PluginScreenType.list),
  _screen('manufacturing-pro', 'تصنيع متقدم', 'settings', 'إعدادات التصنيع المتقدم', type: PluginScreenType.form),
  _screen('manufacturing-pro', 'تصنيع متقدم', 'report-period', 'الإنتاج للفترة', type: PluginScreenType.list),
  _screen('manufacturing-pro', 'تصنيع متقدم', 'report-item-cost', 'تكلفة الصنف', type: PluginScreenType.list),
  _screen('manufacturing-pro', 'تصنيع متقدم', 'report-scrap', 'نسبة الهالك', type: PluginScreenType.list),
  _screen('manufacturing-pro', 'تصنيع متقدم', 'report-consumption', 'استهلاك المكونات', type: PluginScreenType.list),
  _screen('manufacturing-pro', 'تصنيع متقدم', 'report-variance', 'معياري مقابل فعلي', type: PluginScreenType.list),
  _screen('manufacturing-pro', 'تصنيع متقدم', 'work-centers', 'مراكز العمل', type: PluginScreenType.list),
  _screen('manufacturing-pro', 'تصنيع متقدم', 'routings', 'مسارات التشغيل', type: PluginScreenType.list),
  _screen('manufacturing-pro', 'تصنيع متقدم', 'time-log', 'الوقت المحجوز', type: PluginScreenType.list),
  _screen('manufacturing-pro', 'تصنيع متقدم', 'quality', 'فحوص الجودة', type: PluginScreenType.list),
  _screen('manufacturing-pro', 'تصنيع متقدم', 'by-products', 'المنتجات الثانوية', type: PluginScreenType.list),
  _screen('manufacturing-pro', 'تصنيع متقدم', 'report-mrp', 'الاحتياج مقابل المتاح (MRP)', type: PluginScreenType.list),
  _screen('feed-mill', 'مصنع العلف', 'formulas', 'خلطات العلف', type: PluginScreenType.list),
  _screen('feed-mill', 'مصنع العلف', 'orders', 'أوامر الطحن', type: PluginScreenType.list),
  _screen('brick', 'مصنع الطوب', 'recipes', 'تركيبات الطوب', type: PluginScreenType.list),
  _screen('brick', 'مصنع الطوب', 'orders', 'أوامر الطوب', type: PluginScreenType.list),
];

/// What the map says, as a sentence a person can read: section → screens.
const _expected = <String, List<String>>{
  'العمليات': ['الدورات الزراعية', 'الحصاد', 'حصاد مستحق قريب', 'الحلب', 'الصحة', 'التناسق', 'حالات سحب اللبن', 'الإنتاج', 'مدخلات الإنتاج', 'أوامر الطحن', 'أوامر الطوب', 'أوامر الصيانة', 'عمليات الإنتاج', 'أوامر الإنتاج', 'مكونات الأوامر: المطلوب مقابل المصروف', 'الوقت المحجوز', 'فحوص الجودة'],
  'الأصول': ['الأراضي', 'القطيع', 'الأجهزة', 'سجل صيانة الأجهزة', 'مراكز العمل'],
  'المخزون': ['مستلزمات الدورة', 'استلام اللبن في المصنع', 'صرف العليقة', 'تحويل للمنافذ'],
  'المبيعات': ['منافذ البيع', 'مبيعات المنافذ'],
  'المحاسبة': ['مصروفات الدورات', 'إيجار الأراضي', 'مصاريف التشغيل', 'التكلفة المعيارية'],
  'التحليل': ['تكلفة الدورات', 'تفصيل العمالة', 'مقارنة المواسم', 'ربحية الرأس', 'الولادات المتوقعة', 'تقرير تكلفة اللتر', 'استهلاك العليقة', 'تكوين القطيع', 'تقرير إنتاج اللبن', 'ربحية المنافذ', 'الأعطال المتكررة والأجهزة', 'الأوامر المفتوحة والمتأخرة', 'ربحية أوامر الصيانة', 'ربحية الصيانة للفترة', 'أداء الفنيين', 'استهلاك المكونات', 'تكلفة الصنف', 'الاحتياج مقابل المتاح (MRP)', 'الإنتاج للفترة', 'نسبة الهالك', 'معياري مقابل فعلي'],
  'الإعدادات': ['أنواع العمالة', 'العليقة', 'مكونات العليقة', 'وصفات التصنيع', 'مكونات الوصفات', 'وصفات التصنيع المتقدم', 'مكونات الوصفات', 'مستويات الوصفات (حتى الخام)', 'المنتجات الثانوية', 'مسارات التشغيل', 'خلطات العلف', 'تركيبات الطوب', 'إعدادات الزراعة', 'إعدادات المزرعة', 'إعدادات الصيانة', 'إعدادات التصنيع', 'إعدادات التصنيع المتقدم'],
};


final _menu = find.byKey(const Key('erp-shell-nav-list'));
final _frame = GlobalKey();

/// The entries inside one open section: the labels that follow its heading and
/// stop at the next one. Reading the column this way is what lets a test ask
/// "where is «القطيع»?" instead of "does «القطيع» exist somewhere?".
List<String> _itemsOf(WidgetTester tester, String heading, Set<String> headings) {
  final labels = tester
      .widgetList<Text>(find.descendant(of: _menu, matching: find.byType(Text, skipOffstage: false)))
      .map((widget) => widget.data ?? '')
      .where((text) => text.trim().isNotEmpty)
      .toList();
  final start = labels.indexOf(heading);
  if (start < 0) return const [];
  final items = <String>[];
  for (final label in labels.skip(start + 1)) {
    if (headings.contains(label)) break;
    items.add(label);
  }
  return items;
}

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
    final items = <String, List<String>>{};
    for (final entry in groups.entries) {
      await _open(tester, entry.key);
      items[entry.value] = _itemsOf(tester, entry.value, groups.values.toSet());
    }

    for (final section in _expected.keys) {
      final drawn = items[section] ?? const <String>[];
      for (final title in _expected[section]!) {
        expect(drawn, contains(title), reason: '«$title» must be under «$section»');
      }
    }
    // And nowhere else: the herd was filed under stock, which is exactly the
    // mistake this test exists to catch. A title that two sections both claim
    // (two add-ons name one of their screens the same) is only checked against
    // the section that claims it.
    for (final section in _expected.keys) {
      for (final other in _expected.keys.where((name) => name != section)) {
        for (final title in _expected[other]!) {
          if (_expected[section]!.contains(title)) continue;
          expect(items[section] ?? const <String>[], isNot(contains(title)),
              reason: '«$title» belongs to «$other» and must not also be under «$section»');
        }
      }
    }

    // Nothing the packages offer may be lost: every list and settings screen is
    // either under a section above or the test says which one fell through.
    final seen = items.values.expand((labels) => labels).toSet();
    final missing = <String>[
      for (final screen in _activityScreens)
        if (!seen.contains(screen.titleAr)) screen.titleAr,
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
