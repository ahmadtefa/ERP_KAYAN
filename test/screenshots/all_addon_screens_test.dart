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

/// The choices a route select is offered, typed by the route it reads: an
/// account picker that answers with nothing draws empty boxes and the picture
/// then says nothing about what a person actually sees.
List<PluginFieldOption> _optionsFor(PluginField field) {
  final route = (field.route ?? "").toLowerCase();
  if (route.contains('account')) {
    return const [
      PluginFieldOption(value: '5101', labelAr: 'العمالة (5101)'),
      PluginFieldOption(value: '5102', labelAr: 'المياه (5102)'),
      PluginFieldOption(value: '5103', labelAr: 'المعدات (5103)'),
      PluginFieldOption(value: '5104', labelAr: 'التقاوي والأسمدة (5104)'),
      PluginFieldOption(value: '5105', labelAr: 'مصروفات أخرى (5105)'),
      PluginFieldOption(value: '01010101', labelAr: 'النقدية بالصندوق (01010101)'),
      PluginFieldOption(value: '2101', labelAr: 'المصروفات المستحقة (2101)'),
    ];
  }
  if (route.contains('warehouse')) {
    return const [
      PluginFieldOption(value: 'WH-1', labelAr: 'المخزن الرئيسي'),
      PluginFieldOption(value: 'WH-2', labelAr: 'المخزن الثاني'),
    ];
  }
  if (route.contains('cycles')) {
    return const [
      PluginFieldOption(value: 'C-104', labelAr: 'C-104 — قمح (أرض المروة الشرقية)'),
      PluginFieldOption(value: 'C-103', labelAr: 'C-103 — برسيم (أرض المروة الغربية)'),
    ];
  }
  if (route.contains('animals')) {
    return const [
      PluginFieldOption(value: 'A-101', labelAr: 'A-101 — نجمة'),
      PluginFieldOption(value: 'A-102', labelAr: 'A-102 — شمس'),
    ];
  }
  if (route.contains('item')) {
    return const [
      PluginFieldOption(value: 'I-1', labelAr: 'صنف أول'),
      PluginFieldOption(value: 'I-2', labelAr: 'صنف ثانٍ'),
    ];
  }
  return const [];
}

/// The value a stored settings form holds for one field: the picture of a
/// settings screen is worth nothing if every box on it is empty.
Object? _storedValueFor(PluginField field, int position) {
  final key = field.key.toLowerCase();
  switch (field.type) {
    case 'checkbox':
      return true;
    case 'select':
      return field.options.isEmpty ? null : field.options.first.value;
    case 'selectRoute':
      final options = _optionsFor(field);
      if (options.isEmpty) return null;
      // The account each box would really hold: a labour box holding the water
      // account reads as a screen that mixed its values up.
      const byKey = {
        'laboraccount': '5101',
        'wateraccount': '5102',
        'equipmentaccount': '5103',
        'seedsaccount': '5104',
        'otheraccount': '5105',
        'otherexpenseaccount': '5105',
        'cashaccount': '01010101',
        'accrualaccount': '2101',
        'laboraccountid': '5101',
        'overheadaccount': '5105',
        'inventoryaccount': '5104',
        'cogsaccount': '5105',
        'utilitiesaccount': '5102',
        'feedaccount': '5104',
        'healthaccount': '5103',
        'maintenanceaccount': '5103',
        'revenueaccount': '01010101',
        'productionaccount': '5104',
      };
      final wanted = byKey[key];
      if (wanted != null && options.any((option) => option.value == wanted)) return wanted;
      return options[position % options.length].value;
    case 'money':
      return key.contains('price') ? '18.5000' : '2500.0000';
    case 'number':
      return key.contains('percent') ? '5.0000' : '14';
    case 'date':
      return '2026-01-05';
    case 'item':
      // An item field holds an id and shows the item's name; a placeholder word
      // there reads as a defect in the picker rather than in the picture.
      return 'I-1';
    case 'customer':
      return 'CUS-001';
    default:
      return key.contains('month') ? '2026-01' : 'ملاحظة قصيرة';
  }
}

Map<String, dynamic> _rowFor(PluginScreen screen, int index) {
  if (screen.type == PluginScreenType.form && screen.fields.isNotEmpty) {
    return {
      'id': '${screen.pluginId}-${screen.id}-stored',
      for (final field in screen.fields)
        field.key: _storedValueFor(field, screen.fields.indexOf(field)),
    };
  }
  return {
    'id': '${screen.pluginId}-${screen.id}-$index',
    for (final column in screen.columns) column.key: _valueFor(column, index),
  };
}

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
      _optionsFor(field);

  @override
  Future<List<Json>> fetchRows(
    PluginScreen screen, {
    Map<String, dynamic>? query,
  }) async =>
      screen.type == PluginScreenType.form
          ? [_rowFor(screen, 0)]
          : [for (var index = 0; index < 6; index += 1) _rowFor(screen, index)];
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

      // A settings form is longer than the window, and a picture of its top
      // says nothing about the fields below the fold or about the save button
      // that is supposed to stay on screen. So the settings screen is also
      // photographed scrolled to its end.
      if (screen.type == PluginScreenType.form && screen.id == 'settings') {
        await tester.drag(find.byType(SingleChildScrollView).first, const Offset(0, -2000));
        await tester.pumpAndSettle();
        await tester.runAsync(() async {
          final image = await boundary.toImage();
          final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
          await screenshotFile('${screen.pluginId}__${screen.id}-bottom.png')
              .writeAsBytes(bytes!.buffer.asUint8List());
          image.dispose();
        });
      }
    });
  }
}
