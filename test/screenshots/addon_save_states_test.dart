import 'dart:io';
import 'dart:typed_data';
import 'dart:ui' as ui;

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
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../screenshots/screenshot_fixtures.dart';
import '../widget/test_harness.dart';

/// The three ways a save can fail, drawn as three different things.
///
/// A shop that sees one grey line for all of them cannot tell a refusal it has
/// to fix from a save that may already have landed - and saving again after the
/// second one writes the record twice.

const _settings = PluginScreen(
  pluginId: 'agriculture',
  pluginNameAr: 'الزراعة',
  id: 'settings',
  titleAr: 'إعدادات الزراعة',
  type: PluginScreenType.form,
  endpoint: 'settings',
  permission: 'plugin.agriculture.settings.manage',
  loadStored: true,
  fields: [
    PluginField(key: 'overheadMonthly', labelAr: 'مصاريف عامة شهرية (صفر = مفيش)'),
    PluginField(key: 'harvestAlertDays', labelAr: 'تنبيه قبل الحصاد بكام يوم'),
  ],
);

class _Api extends ApiClient {
  _Api()
      : super(
          AppConfig.forLocalServer('http://save.invalid/api/v1'),
          FakeTokenStore(),
        );
}

class _Plugins extends PluginsDataSource {
  _Plugins(this.error)
      : super(ApiClient(
          AppConfig.forLocalServer('http://save.invalid/api/v1'),
          FakeTokenStore(),
        ));

  final Object? error;
  bool failRead = false;

  @override
  Future<List<PluginScreen>> fetchScreens() async => const [_settings];

  @override
  Future<List<PluginFieldOption>> fetchFieldOptions(
    PluginScreen screen,
    PluginField field,
  ) async =>
      const [];

  @override
  Future<List<Json>> fetchRows(
    PluginScreen screen, {
    Map<String, dynamic>? query,
  }) async {
    if (failRead) {
      throw const NetworkFailure('no answer', null, NetworkKind.noAnswer);
    }
    return const [
      {'overheadMonthly': '2500.0000', 'harvestAlertDays': '14'},
    ];
  }

  @override
  Future<Map<String, dynamic>> submit(
    PluginScreen screen,
    Map<String, dynamic> body,
  ) async {
    if (error != null) throw error!;
    return {'item': body};
  }
}

Future<void> _shoot(
  WidgetTester tester, {
  required String name,
  required Object? error,
  bool failReadAfterSave = false,
}) async {
  await _fonts();
  tester.view.physicalSize = const Size(1366, 768);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  final key = GlobalKey();
  final plugins = _Plugins(error);
  await tester.pumpWidget(
    RepaintBoundary(
      key: key,
      child: ProviderScope(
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
            body: PluginScreenPage(pluginId: 'agriculture', screenId: 'settings'),
          ),
        ),
      ),
    ),
  );
  for (var i = 0; i < 8; i += 1) {
    await tester.pump(const Duration(milliseconds: 150));
  }
  plugins.failRead = failReadAfterSave;
  await tester.tap(find.text('حفظ').first);
  for (var i = 0; i < 8; i += 1) {
    await tester.pump(const Duration(milliseconds: 150));
  }

  final boundary = key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
  await tester.runAsync(() async {
    final image = await boundary.toImage();
    final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
    await screenshotFile('$name.png').writeAsBytes(bytes!.buffer.asUint8List());
    image.dispose();
  });
}

Future<void> _fonts() async {
  final loader = FontLoader('IBMPlexSansArabic');
  for (final weight in ['Regular', 'Medium', 'SemiBold', 'Bold']) {
    loader.addFont(Future.value(ByteData.sublistView(
        File('assets/fonts/IBMPlexSansArabic-$weight.ttf').readAsBytesSync())));
  }
  await loader.load();
  var dir = File(Platform.resolvedExecutable).parent;
  while (dir.path != dir.parent.path) {
    final file = File(
        '${dir.path}/bin/cache/artifacts/material_fonts/MaterialIcons-Regular.otf');
    if (file.existsSync()) {
      await (FontLoader('MaterialIcons')
            ..addFont(Future.value(ByteData.sublistView(file.readAsBytesSync()))))
          .load();
      break;
    }
    dir = dir.parent;
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('the server refused the save', (tester) async {
    await _shoot(
      tester,
      name: 'addon-save-refused',
      error: const ApiFailure(
        'نسبة المصاريف العامة لازم تكون من صفر إلى ١٠٠.',
        statusCode: 422,
        code: 'PLUGIN_FIELD_INVALID',
      ),
    );
  });

  testWidgets('the answer never came', (tester) async {
    await _shoot(
      tester,
      name: 'addon-save-unknown',
      error: const NetworkFailure('no answer', null, NetworkKind.noAnswer),
    );
  });

  testWidgets('the save landed but cannot be read back', (tester) async {
    await _shoot(
      tester,
      name: 'addon-save-unreadable',
      error: null,
      failReadAfterSave: true,
    );
  });
}
