import 'package:erp_kayan/core/json/amount_format.dart';
import 'package:erp_kayan/core/json/json_utils.dart';
import 'package:erp_kayan/features/plugins/data/plugins_data_source.dart';
import 'package:erp_kayan/features/plugins/domain/plugin_screen.dart';
import 'package:erp_kayan/features/plugins/presentation/providers/plugins_providers.dart';
import 'package:erp_kayan/features/plugins/presentation/screens/plugin_screen_page.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

/// The shell drawing a screen it did not write.
///
/// What these cover: the add-on declares columns and fields, the frame draws
/// them with the core table and form controls, money is only ever formatted
/// and never parsed, and a required field is refused before the add-on's
/// endpoint is called. The add-on's own code is not involved in any of it.
class _FakePlugins implements PluginsDataSource {
  _FakePlugins({this.rows = const []});

  final List<Json> rows;
  Map<String, dynamic>? submitted;
  String? submittedEndpoint;

  @override
  Future<List<PluginScreen>> fetchScreens() async => const [];

  @override
  Future<List<Json>> fetchRows(PluginScreen screen, {Map<String, dynamic>? query}) async => rows;

  // The administration calls are not exercised by these cases; the screen
  // that drives them has its own test.
  @override
  Future<List<Json>> fetchInstalled() async => const [];

  @override
  Future<Json> reconcile() async => const {};

  @override
  Future<Json> inspect(String packageBase64) async => const {};

  @override
  Future<Json> install(String packageBase64) async => const {};

  @override
  Future<Json> activate(String pluginId, String companyId, String key) async => const {};

  @override
  Future<Json> deactivate(String pluginId, String companyId) async => const {};

  @override
  Future<Json> remove(String pluginId, {bool dropData = false}) async => const {};

  @override
  Future<Json> submit(PluginScreen screen, Map<String, dynamic> body) async {
    submittedEndpoint = '/plugins/${screen.pluginId}/${screen.endpoint}';
    submitted = body;
    return const {'ok': true};
  }
}

const _listScreen = PluginScreen(
  pluginId: 'manufacturing',
  pluginNameAr: 'التصنيع',
  id: 'boms',
  titleAr: 'قوائم المواد',
  type: PluginScreenType.list,
  endpoint: 'boms',
  columns: [
    PluginColumn(key: 'code', labelAr: 'الكود'),
    PluginColumn(key: 'unitCost', labelAr: 'تكلفة الوحدة', type: 'money'),
    PluginColumn(key: 'startedOn', labelAr: 'تاريخ البدء', type: 'date'),
  ],
);

const _formScreen = PluginScreen(
  pluginId: 'manufacturing',
  pluginNameAr: 'التصنيع',
  id: 'new-order',
  titleAr: 'أمر إنتاج جديد',
  type: PluginScreenType.form,
  endpoint: 'orders',
  fields: [
    PluginField(key: 'itemId', labelAr: 'الصنف', type: 'select', required: true, options: [
      PluginFieldOption(value: 'a', labelAr: 'صنف أ'),
    ]),
    PluginField(key: 'qty', labelAr: 'الكمية', type: 'number', required: true),
    PluginField(key: 'unitCost', labelAr: 'تكلفة الوحدة', type: 'money'),
    PluginField(key: 'note', labelAr: 'ملاحظة'),
    PluginField(key: 'urgent', labelAr: 'عاجل', type: 'checkbox'),
  ],
);

Future<void> _pump(
  WidgetTester tester, {
  required PluginScreen screen,
  required _FakePlugins plugins,
}) async {
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        pluginsDataSourceProvider.overrideWithValue(plugins),
        pluginScreensProvider.overrideWith((ref) async => [screen]),
      ],
      child: MaterialApp(
        locale: const Locale('ar'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: Scaffold(
          body: PluginScreenPage(pluginId: screen.pluginId, screenId: screen.id),
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('a list screen draws the add-on columns, its title and its name', (tester) async {
    await _pump(
      tester,
      screen: _listScreen,
      plugins: _FakePlugins(rows: [
        {
          'id': '1',
          'code': 'BOM-1',
          'unitCost': '1250.5',
          'startedOn': '2026-12-08T00:00:00.000Z',
        },
      ]),
    );

    expect(find.text('قوائم المواد'), findsOneWidget);
    expect(find.text('التصنيع'), findsOneWidget);
    for (final label in ['الكود', 'تكلفة الوحدة', 'تاريخ البدء']) {
      expect(find.text(label), findsOneWidget);
    }
    expect(find.text('BOM-1'), findsOneWidget);
    // Money arrives as a string and is formatted, never parsed into a double.
    expect(find.text(formatAmount('1250.5')), findsOneWidget);
    expect(find.text('1250.5'), findsNothing);
    // The date column shows the day, not the whole timestamp.
    expect(find.text('2026-12-08'), findsOneWidget);
  });

  testWidgets('a list screen with no rows says so instead of showing an empty table', (tester) async {
    await _pump(tester, screen: _listScreen, plugins: _FakePlugins());

    expect(find.text('لا توجد بيانات للعرض'), findsOneWidget);
    expect(find.text('الكود'), findsNothing);
  });

  testWidgets('a form screen sends the typed values to the add-on endpoint', (tester) async {
    final plugins = _FakePlugins();
    await _pump(tester, screen: _formScreen, plugins: plugins);

    expect(find.text('أمر إنتاج جديد'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('plugin-field-itemId')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('صنف أ').last);
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const ValueKey('plugin-field-qty')), '12');
    await tester.enterText(find.byKey(const ValueKey('plugin-field-unitCost')), '3.75');
    await tester.enterText(find.byKey(const ValueKey('plugin-field-note')), 'دفعة أولى');
    await tester.tap(find.byKey(const ValueKey('plugin-field-urgent')));
    await tester.pumpAndSettle();

    await tester.tap(find.text('حفظ'));
    await tester.pumpAndSettle();

    expect(plugins.submittedEndpoint, '/plugins/manufacturing/orders');
    expect(plugins.submitted, {
      'itemId': 'a',
      'qty': 12,
      'unitCost': '3.75',
      'note': 'دفعة أولى',
      'urgent': true,
    });
    expect(find.text('تم الحفظ'), findsOneWidget);
  });

  testWidgets('a required field is refused before the add-on is called', (tester) async {
    final plugins = _FakePlugins();
    await _pump(tester, screen: _formScreen, plugins: plugins);

    await tester.tap(find.text('حفظ'));
    await tester.pumpAndSettle();

    expect(plugins.submitted, isNull);
    expect(find.text('هذا الحقل مطلوب'), findsWidgets);
  });

  testWidgets('a screen the server no longer lists explains itself instead of a blank page', (tester) async {
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          pluginsDataSourceProvider.overrideWithValue(_FakePlugins()),
          pluginScreensProvider.overrideWith((ref) async => const <PluginScreen>[]),
        ],
        child: MaterialApp(
          locale: const Locale('ar'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: const Scaffold(
            body: PluginScreenPage(pluginId: 'manufacturing', screenId: 'boms'),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.textContaining('هذه الشاشة غير متاحة'), findsOneWidget);
  });
}
