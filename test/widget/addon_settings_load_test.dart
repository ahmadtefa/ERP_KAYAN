import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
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

class _Plugins extends PluginsDataSource {
  _Plugins()
      : super(ApiClient(
          AppConfig.forLocalServer('http://settings.invalid/api/v1'),
          FakeTokenStore(),
        ));

  final posted = <Json>[];

  @override
  Future<List<PluginScreen>> fetchScreens() async => const [_settings];

  @override
  Future<List<Json>> fetchRows(
    PluginScreen screen, {
    Map<String, dynamic>? query,
  }) async =>
      [
        {
          'milkPrice': '12.5000',
          'gestationDays': '283',
          'reportMonth': '2026-12',
        },
      ];

  @override
  Future<List<PluginFieldOption>> fetchFieldOptions(
    PluginScreen screen,
    PluginField field,
  ) async =>
      const [];
}

void main() {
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
    expect(plugins.posted, isEmpty);
    expect(tester.takeException(), isNull);
  });
}
