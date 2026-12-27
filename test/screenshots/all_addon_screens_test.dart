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

import '../widget/test_harness.dart';
import 'screenshot_fixtures.dart';

/// Every add-on screen, drawn once, so the layout can be looked at in bulk.
///
/// The pictures are of the real screen widget with the real manifest beside it:
/// the columns, the fields and the actions are the add-on's own, read from its
/// manifest at test time. Only the row values are made up, and they are made up
/// to fill every column - which is what a layout review needs and what a
/// correctness review must not trust. Each picture is named
/// `<addon>__<screen>.png` so a defect can be reported against a screen by name.

class _Api extends ApiClient {
  _Api()
      : super(
          AppConfig.forLocalServer('http://screens.invalid/api/v1'),
          FakeTokenStore(),
        );

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async =>
      const [];

  @override
  Future<Map<String, dynamic>> get(
    String path, {
    Map<String, dynamic>? query,
  }) async =>
      const {};
}

/// One plausible value per column, typed by the column's own key so a money
/// column shows an amount and a date column shows a date.
Object _valueFor(PluginColumn column, int index) {
  final key = column.key.toLowerCase();
  if (key.contains('date') || key.contains('day')) {
    return '2026-01-${(index + 3).toString().padLeft(2, '0')}';
  }
  if (key.contains('quantity') || key.contains('qty')) return '12.5000';
  if (key.contains('price') || key.contains('cost') || key.contains('amount')) {
    return '1250.0000';
  }
  if (key.contains('percent') || key.contains('rate')) return '5.00';
  if (key.contains('number') || key.contains('no') || key.contains('count')) {
    return '${100 + index}';
  }
  if (key.contains('status')) return 'POSTED';
  if (key.contains('note')) return 'ملاحظة قصيرة';
  return '${column.labelAr} ${index + 1}';
}

Map<String, dynamic> _rowFor(PluginScreen screen, int index) => {
      'id': '${screen.pluginId}-${screen.id}-$index',
      for (final column in screen.columns) column.key: _valueFor(column, index),
    };

class _Plugins extends PluginsDataSource {
  _Plugins(this.screens)
      : super(ApiClient(
          AppConfig.forLocalServer('http://screens.invalid/api/v1'),
          FakeTokenStore(),
        ));

  final List<PluginScreen> screens;

  @override
  Future<List<PluginScreen>> fetchScreens() async => screens;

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
  }) async =>
      [for (var index = 0; index < 6; index += 1) _rowFor(screen, index)];
}

/// Every screen the add-ons ship, read from their manifests.
List<PluginScreen> _allScreens() {
  final addons = Directory('addons').listSync().whereType<Directory>();
  final screens = <PluginScreen>[];
  for (final addon in addons) {
    final manifest = File('${addon.path}/manifest.json');
    if (!manifest.existsSync()) continue;
    final data = jsonDecode(manifest.readAsStringSync()) as Map<String, dynamic>;
    final id = '${data['id'] ?? addon.path.split('/').last}';
    final nameAr = '${data['nameAr'] ?? data['name'] ?? id}';
    final raw = data['screens'] ?? (data['ui'] as Map?)?['screens'];
    if (raw is! List) continue;
    for (final entry in raw) {
      if (entry is! Map) continue;
      screens.add(
        PluginScreen.fromJson({
          ...Map<String, dynamic>.from(entry),
          'pluginId': id,
          'pluginNameAr': nameAr,
        }),
      );
    }
  }
  return screens;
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
  final screens = _allScreens();

  test('every add-on screen in every manifest has a picture', () {
    // A screen added to a manifest without a picture fails here, by name.
    expect(screens.length, greaterThan(100));
    final seen = <String>{};
    for (final screen in screens) {
      final name = '${screen.pluginId}__${screen.id}';
      expect(seen.add(name), isTrue, reason: 'two screens named $name');
    }
  });

  for (final screen in screens) {
    testWidgets('${screen.pluginId} ${screen.id}', (tester) async {
      await _fonts();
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
              pluginsDataSourceProvider.overrideWithValue(_Plugins(screens)),
              pluginScreensProvider.overrideWith((ref) async => screens),
              currentUserProvider.overrideWithValue(screenshotAdmin),
            ],
            child: MaterialApp(
              theme: AppTheme.light(),
              locale: const Locale('ar'),
              localizationsDelegates: AppLocalizations.localizationsDelegates,
              supportedLocales: AppLocalizations.supportedLocales,
              home: Scaffold(
                body: PluginScreenPage(
                  pluginId: screen.pluginId,
                  screenId: screen.id,
                ),
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      final boundary =
          key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
      await tester.runAsync(() async {
        final image = await boundary.toImage();
        final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
        await screenshotFile('${screen.pluginId}__${screen.id}.png')
            .writeAsBytes(bytes!.buffer.asUint8List());
        image.dispose();
      });
    });
  }
}
