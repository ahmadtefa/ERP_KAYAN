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

/// The ration screen with its components table filled: the picture that shows a
/// document saved with its lines, not one screen per component.

class _Api extends ApiClient {
  _Api()
      : super(
          AppConfig.forLocalServer('http://lines.invalid/api/v1'),
          FakeTokenStore(),
        );

  /// The stock lists the picker asks for beside the catalogue: empty here, so
  /// no request leaves the test.
  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async =>
      const [];

  /// The item catalogue the picker reads. A picture of an item box with nothing
  /// in it proves nothing: the box has to show the name a person picks.
  @override
  Future<List<Map<String, dynamic>>> getListAll(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    if (path == '/inventory/items') {
      return [
        {
          'id': 'item-corn',
          'code': 'I-1',
          'nameAr': 'ذرة صفراء',
          'nameEn': 'Yellow corn',
          'unit': 'كجم',
          'isActive': true,
        },
        {
          'id': 'item-soy',
          'code': 'I-2',
          'nameAr': 'كسب صويا',
          'nameEn': 'Soy meal',
          'unit': 'كجم',
          'isActive': true,
        },
      ];
    }
    return const [];
  }
}

class _Plugins extends PluginsDataSource {
  _Plugins(this.screen)
      : super(ApiClient(
          AppConfig.forLocalServer('http://lines.invalid/api/v1'),
          FakeTokenStore(),
        ));

  final PluginScreen screen;

  @override
  Future<List<PluginScreen>> fetchScreens() async => [screen];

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
      const [];

  @override
  Future<Map<String, dynamic>> submit(
    PluginScreen screen,
    Map<String, dynamic> body,
  ) async =>
      {'item': body};
}

/// The screen as the add-on declares it, read from its own manifest.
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

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('the ration screen with two components in its table', (tester) async {
    await _fonts();
    final screen = _fromManifest('dairy', 'new-ration');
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
            pluginsDataSourceProvider.overrideWithValue(_Plugins(screen)),
            pluginScreensProvider.overrideWith((ref) async => [screen]),
            currentUserProvider.overrideWithValue(screenshotAdmin),
          ],
          child: MaterialApp(
            theme: AppTheme.light(),
            locale: const Locale('ar'),
            localizationsDelegates: AppLocalizations.localizationsDelegates,
            supportedLocales: AppLocalizations.supportedLocales,
            home: Scaffold(
              body: PluginScreenPage(pluginId: 'dairy', screenId: 'new-ration'),
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    await tester.enterText(
        find.byKey(const ValueKey('plugin-field-nameAr')), 'عليقة الصباح');
    // Pick the item from the program's own picker: the box then says its name.
    await tester.tap(find.byKey(const ValueKey('plugin-line-components-0-itemId')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('ذرة صفراء').last);
    await tester.pumpAndSettle();
    await tester.enterText(
        find.byKey(const ValueKey('plugin-line-components-0-qtyPerHead')), '2.5');
    await tester.enterText(
        find.byKey(const ValueKey('plugin-line-components-0-unit')), 'كجم');
    await tester.tap(find.byKey(const ValueKey('plugin-line-add-components')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('plugin-line-components-1-itemId')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('كسب صويا').last);
    await tester.pumpAndSettle();
    await tester.enterText(
        find.byKey(const ValueKey('plugin-line-components-1-qtyPerHead')), '1');
    await tester.enterText(
        find.byKey(const ValueKey('plugin-line-components-1-unit')), 'كجم');
    await tester.pumpAndSettle();

    final boundary = key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
    await tester.runAsync(() async {
      final image = await boundary.toImage();
      final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
      await screenshotFile('dairy__new-ration-filled.png')
          .writeAsBytes(bytes!.buffer.asUint8List());
      image.dispose();
    });
  });
}
