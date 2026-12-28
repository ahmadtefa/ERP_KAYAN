import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/error/failure.dart';
import 'package:erp_kayan/core/json/json_utils.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/plugins/data/plugins_data_source.dart';
import 'package:erp_kayan/features/plugins/domain/plugin_screen.dart';
import 'package:erp_kayan/features/plugins/presentation/providers/plugins_providers.dart';
import 'package:erp_kayan/features/plugins/presentation/screens/plugin_screen_page.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../widget/test_harness.dart';
import '../screenshots/screenshot_fixtures.dart';

/// The settings screen opens on the values the server holds.
///
/// This is the case that matters most on this screen: a form that opens empty
/// asks the person to retype what the program already knows, and the save then
/// writes those retyped values over the stored ones. The stub below answers the
/// read the way the dairy add-on now answers it - with the editable values
/// under the names the form posts back - and the test looks for those values in
/// the fields.

const _settings = PluginScreen(
  pluginId: 'dairy',
  pluginNameAr: 'مزرعة الحلاب',
  id: 'settings',
  titleAr: 'إعدادات المزرعة',
  type: PluginScreenType.form,
  endpoint: 'settings',
  permission: 'plugin.dairy.settings.manage',
  loadStored: true,
  fields: [
    PluginField(key: 'milkPrice', labelAr: 'سعر تقييم اللتر'),
    PluginField(key: 'gestationDays', labelAr: 'مدة الحمل (أيام)'),
    PluginField(key: 'reportMonth', labelAr: 'شهر التقارير'),
  ],
);

class _Api extends ApiClient {
  _Api()
      : super(
          AppConfig.forLocalServer('http://settings.invalid/api/v1'),
          FakeTokenStore(),
        );
}

/// A create form: its endpoint is the list it adds to, and it must never open
/// on what that list already holds.
const _create = PluginScreen(
  pluginId: 'dairy',
  pluginNameAr: 'مزرعة الحلاب',
  id: 'new-animal',
  titleAr: 'رأس جديد',
  type: PluginScreenType.form,
  endpoint: 'animals',
  permission: 'plugin.dairy.animals.manage',
  fields: [
    PluginField(key: 'tag', labelAr: 'رقم الرأس'),
    PluginField(key: 'nameAr', labelAr: 'الاسم'),
  ],
);

class _Plugins extends PluginsDataSource {
  _Plugins({this.screens = const [_settings]})
      : super(ApiClient(
          AppConfig.forLocalServer('http://settings.invalid/api/v1'),
          FakeTokenStore(),
        ));

  final List<PluginScreen> screens;
  final posted = <Json>[];

  /// Thrown by the next save, when the test is about a save that failed.
  Object? submitError;

  /// Makes the read fail, which is how a save that landed cannot be read back.
  bool failRead = false;

  /// The values the add-on holds, changed by a save the way the server would.
  Map<String, dynamic> stored = {
    'milkPrice': '12.5000',
    'gestationDays': '283',
    'reportMonth': '2026-12',
  };

  @override
  Future<List<PluginScreen>> fetchScreens() async => screens;

  @override
  Future<Map<String, dynamic>> submit(
    PluginScreen screen,
    Map<String, dynamic> body,
  ) async {
    posted.add(body);
    if (submitError != null) throw submitError!;
    stored = {...stored, ...body};
    return {'item': stored};
  }

  @override
  Future<List<Json>> fetchRows(
    PluginScreen screen, {
    Map<String, dynamic>? query,
  }) async {
    if (failRead) throw const NetworkFailure('no answer', null, NetworkKind.noAnswer);
    // The create form's endpoint answers with the records it already has.
    if (screen.id == 'new-animal') {
      return [
        {'tag': 'A-1', 'nameAr': 'بقرة موجودة'},
      ];
    }
    return [Map<String, dynamic>.from(stored)];
  }

  @override
  Future<List<PluginFieldOption>> fetchFieldOptions(
    PluginScreen screen,
    PluginField field,
  ) async =>
      const [];
}

/// Opens one add-on screen with the given stub, the way the shell does.
Future<void> _open(WidgetTester tester, _Plugins plugins, PluginScreen screen) async {
  tester.view.physicalSize = const Size(1200, 900);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        apiClientProvider.overrideWithValue(_Api()),
        pluginsDataSourceProvider.overrideWithValue(plugins),
        pluginScreensProvider.overrideWith((ref) async => plugins.screens),
        currentUserProvider.overrideWithValue(screenshotAdmin),
      ],
      child: MaterialApp(
        theme: AppTheme.light(),
        locale: const Locale('ar'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: Scaffold(
          body: PluginScreenPage(pluginId: screen.pluginId, screenId: screen.id),
        ),
      ),
    ),
  );
  // The screen keeps a spinner while it reads, so settle by hand rather than
  // waiting for every animation in the tree to stop.
  for (var i = 0; i < 8; i += 1) {
    await tester.pump(const Duration(milliseconds: 150));
  }
}

Future<void> _tapSave(WidgetTester tester) async {
  await tester.tap(find.text('حفظ').first);
  for (var i = 0; i < 8; i += 1) {
    await tester.pump(const Duration(milliseconds: 150));
  }
}

void main() {
  testWidgets('a create form never opens on a record that already exists', (tester) async {
    final plugins = _Plugins(screens: const [_create]);
    await _open(tester, plugins, _create);

    // The add-on's list answers with an animal, and a new animal's form must
    // not take it: the tag and the name belong to that other animal.
    expect(find.text('A-1'), findsNothing);
    expect(find.text('بقرة موجودة'), findsNothing);
  });

  testWidgets('a refusal leaves the values in the form and says what it refused', (tester) async {
    final plugins = _Plugins()
      ..submitError = const ApiFailure(
        'سعر تقييم اللتر لازم يكون أكبر من صفر',
        statusCode: 422,
        code: 'PLUGIN_FIELD_INVALID',
      );
    await _open(tester, plugins, _settings);
    await tester.enterText(find.byType(TextField).first, '0');
    await _tapSave(tester);

    expect(plugins.posted, hasLength(1));
    // A refusal is shown as a refusal, in the form, and it offers no "check":
    // there is nothing to check, the server already answered.
    expect(find.byKey(const ValueKey('plugin-save-ending')), findsOneWidget);
    expect(find.byKey(const ValueKey('plugin-save-ending-action')), findsNothing);
    // And the value the person typed is still there to fix.
    expect(find.text('0'), findsWidgets);
  });

  testWidgets('an answer that never came says so and offers a check, not a second save', (tester) async {
    final plugins = _Plugins()
      ..submitError = const NetworkFailure('no answer', null, NetworkKind.noAnswer);
    await _open(tester, plugins, _settings);
    await _tapSave(tester);

    expect(find.byKey(const ValueKey('plugin-save-ending')), findsOneWidget);
    expect(find.textContaining('قبل ما نعرف'), findsOneWidget);
    expect(find.text('اتأكد من الحفظ'), findsOneWidget);
  });

  testWidgets('a save that landed but cannot be read back is reported as saved', (tester) async {
    final plugins = _Plugins();
    await _open(tester, plugins, _settings);
    plugins.failRead = true;
    await _tapSave(tester);

    expect(plugins.posted, hasLength(1));
    expect(find.textContaining('اتحفظت على السيرفر'), findsOneWidget);
    expect(find.text('حاول تقرا تاني'), findsOneWidget);
  });

  testWidgets('the form opens on the values the server holds', (tester) async {
    final plugins = _Plugins();
    tester.view.physicalSize = const Size(1200, 900);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          apiClientProvider.overrideWithValue(_Api()),
          pluginsDataSourceProvider.overrideWithValue(plugins),
          pluginScreensProvider.overrideWith((ref) async => const [_settings]),
          currentUserProvider.overrideWithValue(screenshotAdmin),
        ],
        child: MaterialApp(
          theme: AppTheme.light(),
          locale: const Locale('ar'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: const Scaffold(
            body: PluginScreenPage(pluginId: 'dairy', screenId: 'settings'),
          ),
        ),
      ),
    );
    // The screen keeps a spinner while it reads, so settle by hand rather than
    // waiting for every animation in the tree to stop.
    for (var i = 0; i < 8; i += 1) {
      await tester.pump(const Duration(milliseconds: 150));
    }

    expect(find.text('12.5000'), findsOneWidget);
    expect(find.text('283'), findsOneWidget);
    expect(find.text('2026-12'), findsOneWidget);

    // Saving keeps what the form was opened with, and a change is sent as the
    // whole body - the server fills the rest from what it already holds.
    await tester.enterText(find.byType(TextField).first, '13.7500');
    await tester.tap(find.text('حفظ').first);
    for (var i = 0; i < 6; i += 1) {
      await tester.pump(const Duration(milliseconds: 150));
    }
    // The save was sent with the value the person typed...
    expect(plugins.posted, hasLength(1));
    expect(plugins.posted.single['milkPrice'], '13.7500');
    // ...and the form keeps what it saved instead of going blank: a settings
    // screen that empties itself after saving loses the values on screen.
    expect(find.text('13.7500'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
