import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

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
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../screenshots/screenshot_fixtures.dart';
import '../widget/test_harness.dart';

/// The cycle picker open, with the farm's own cycles in it: the evidence that
/// the field is a list of real cycles and not a box to type a number into.

class _Api extends ApiClient {
  _Api()
      : super(
          AppConfig.forLocalServer('http://pickers.invalid/api/v1'),
          FakeTokenStore(),
        );
}

class _Plugins extends PluginsDataSource {
  _Plugins(this.screen, this.options)
      : super(ApiClient(
          AppConfig.forLocalServer('http://pickers.invalid/api/v1'),
          FakeTokenStore(),
        ));

  final PluginScreen screen;
  final List<PluginFieldOption> options;

  @override
  Future<List<PluginScreen>> fetchScreens() async => [screen];

  @override
  Future<List<PluginFieldOption>> fetchFieldOptions(
    PluginScreen screen,
    PluginField field,
  ) async =>
      options;

  @override
  Future<List<Json>> fetchRows(
    PluginScreen screen, {
    Map<String, dynamic>? query,
  }) async =>
      const [];
}

PluginScreen _fromManifest(String addon, String screenId) {
  final manifest = jsonDecode(
    File('addons/$addon/manifest.json').readAsStringSync(),
  ) as Map<String, dynamic>;
  final entry = (manifest['screens'] as List)
      .cast<Map<String, dynamic>>()
      .firstWhere((screen) => screen['id'] == screenId);
  return PluginScreen.fromJson({
    ...entry,
    'pluginId': '${manifest['id']}',
    'pluginNameAr': '${manifest['nameAr']}',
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

/// Opens one add-on form, opens one picker, and photographs the open list.
Future<void> _shoot(
  WidgetTester tester, {
  required String addon,
  required String screenId,
  required String fieldKey,
  required String name,
  required List<PluginFieldOption> options,
}) async {
  await _fonts();
  final screen = _fromManifest(addon, screenId);
  tester.view.physicalSize = const Size(1366, 768);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  final key = GlobalKey();
  await tester.pumpWidget(
    RepaintBoundary(
      key: key,
      child: ProviderScope(
        overrides: [
          apiClientProvider.overrideWithValue(_Api()),
          pluginsDataSourceProvider.overrideWithValue(_Plugins(screen, options)),
          pluginScreensProvider.overrideWith((ref) async => [screen]),
          currentUserProvider.overrideWithValue(screenshotAdmin),
        ],
        child: MaterialApp(
          theme: AppTheme.light(),
          locale: const Locale('ar'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: Scaffold(
            body: PluginScreenPage(pluginId: addon, screenId: screenId),
          ),
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
  await tester.tap(find.byKey(ValueKey('plugin-field-$fieldKey')));
  await tester.pumpAndSettle();

  final boundary = key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
  await tester.runAsync(() async {
    final image = await boundary.toImage();
    final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
    await screenshotFile('$name.png').writeAsBytes(bytes!.buffer.asUint8List());
    image.dispose();
  });
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('the animal field is a list of the herd', (tester) async {
    await _shoot(
      tester,
      addon: 'dairy',
      screenId: 'issue-feed',
      fieldKey: 'animalTag',
      name: 'dairy__animal-picker-open',
      options: const [
        PluginFieldOption(value: 'A-101', labelAr: 'A-101 — نجمة'),
        PluginFieldOption(value: 'A-102', labelAr: 'A-102 — شمس'),
      ],
    );
  });

  testWidgets('the cycle field is a list of the farm cycles', (tester) async {
    await _shoot(
      tester,
      addon: 'agriculture',
      screenId: 'add-expense',
      fieldKey: 'cycleNumber',
      name: 'agriculture__cycle-picker-open',
      options: const [
        PluginFieldOption(value: 'C-104', labelAr: 'C-104 — قمح (أرض المروة الشرقية)'),
        PluginFieldOption(value: 'C-103', labelAr: 'C-103 — برسيم (أرض المروة الغربية)'),
      ],
    );
  });
}
