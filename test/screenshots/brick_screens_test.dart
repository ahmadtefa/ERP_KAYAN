import 'dart:io';

import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/json/json_utils.dart';
import 'package:erp_kayan/features/plugins/data/plugins_data_source.dart';
import 'package:erp_kayan/features/plugins/domain/plugin_screen.dart';
import 'package:erp_kayan/features/plugins/presentation/providers/plugins_providers.dart';
import 'package:erp_kayan/features/plugins/presentation/screens/plugin_screen_page.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import '../support/golden_tolerance.dart';

/// The brick factory activity pack's screens, drawn by the shell.
///
/// The rows below are the answers the live program gave for a real brick order
/// on a real database (recipe R-1 «طوب أسمنتي 20×10×6» at 1,300 a thousand,
/// order BO-000001 of 100 thousand, 95 good and 5 broken after curing), so the
/// pictures show what a brick factory would actually see, not a mock.
class _BrickApi implements PluginsDataSource {
  _BrickApi(this.screens, this.rows);

  final List<PluginScreen> screens;
  final Map<String, List<Json>> rows;

  @override
  Future<List<PluginScreen>> fetchScreens() async => screens;

  @override
  Future<List<Json>> fetchRows(PluginScreen screen, {Map<String, dynamic>? query}) async =>
      rows[screen.endpoint] ?? const [];

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

const _recipeRows = <Json>[
  {
    'id': 'd67d0602',
    'code': 'R-1',
    'nameAr': 'طوب أسمنتي 20×10×6',
    'lines': 2,
    'costPerThousand': '1300.0000',
  },
];

const _orderRows = <Json>[
  {
    'id': '34fa994f',
    'number': 'BO-000001',
    'recipeCode': 'R-1',
    'plannedThousands': '100.0000',
    'producedThousands': '95.0000',
    'brokenThousands': '5.0000',
    'wastePercent': '5.0000',
    'costPerThousand': '1368.4211',
    'materialCost': '130000.0000',
    'stage': 'COMPLETED',
    'journalNumber': 'JV-000007 / JV-000008',
    'journalStatus': 'POSTED',
  },
];

List<PluginScreen> _screens() => [
  PluginScreen.fromJson(const {
    'pluginId': 'brick',
    'pluginNameAr': 'مصنع الطوب',
    'id': 'recipes',
    'titleAr': 'تركيبات الطوب',
    'type': 'list',
    'endpoint': 'recipes',
    'columns': [
      {'key': 'code', 'labelAr': 'الكود'},
      {'key': 'nameAr', 'labelAr': 'الاسم'},
      {'key': 'lines', 'labelAr': 'عدد الخامات', 'type': 'number'},
      {'key': 'costPerThousand', 'labelAr': 'تكلفة الألف', 'type': 'money'},
    ],
  }),
  PluginScreen.fromJson(const {
    'pluginId': 'brick',
    'pluginNameAr': 'مصنع الطوب',
    'id': 'orders',
    'titleAr': 'أوامر الطوب',
    'type': 'list',
    'endpoint': 'orders',
    'columns': [
      {'key': 'number', 'labelAr': 'رقم الأمر'},
      {'key': 'recipeCode', 'labelAr': 'التركيبة'},
      {'key': 'plannedThousands', 'labelAr': 'الكمية المخططة (ألف)', 'type': 'number'},
      {'key': 'producedThousands', 'labelAr': 'الكمية السليمة (ألف)', 'type': 'number'},
      {'key': 'brokenThousands', 'labelAr': 'الكمية المكسورة (ألف)', 'type': 'number'},
      {'key': 'wastePercent', 'labelAr': 'نسبة المكسور %', 'type': 'number'},
      {'key': 'costPerThousand', 'labelAr': 'تكلفة الألف', 'type': 'money'},
      {
        'key': 'stage',
        'labelAr': 'المرحلة',
        'type': 'status',
        'labels': {'MIXING': 'خلط وكبس', 'CURING': 'تجفيف ومعالجة', 'COMPLETED': 'مكتمل'},
      },
      {'key': 'journalNumber', 'labelAr': 'القيد'},
    ],
  }),
];

Future<void> _loadScreenshotFonts() async {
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
  File? icons;
  for (final root in roots) {
    final candidate = File('$root/bin/cache/artifacts/material_fonts/MaterialIcons-Regular.otf');
    if (await candidate.exists()) {
      icons = candidate;
      break;
    }
  }
  if (icons == null) {
    throw StateError('Flutter SDK MaterialIcons font is required for screenshot tests');
  }
  final iconLoader = FontLoader('MaterialIcons')
    ..addFont(Future.value(ByteData.sublistView(await icons.readAsBytes())));
  await iconLoader.load();
}

Future<void> _pump(WidgetTester tester, PluginScreen screen, Map<String, List<Json>> rows) async {
  tester.view.physicalSize = const Size(1280, 720);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(() {
    tester.view.resetPhysicalSize();
    tester.view.resetDevicePixelRatio();
  });

  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        pluginsDataSourceProvider.overrideWithValue(_BrickApi(_screens(), rows)),
        pluginScreensProvider.overrideWith((ref) async => _screens()),
      ],
      child: MaterialApp(
        debugShowCheckedModeBanner: false,
        locale: const Locale('ar'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        theme: AppTheme.light(),
        home: Scaffold(
          body: PluginScreenPage(pluginId: 'brick', screenId: screen.id),
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  allowNearEnoughGoldens('test/screenshots/brick_screens_test.dart');

  TestWidgetsFlutterBinding.ensureInitialized();

  setUpAll(_loadScreenshotFonts);

  testWidgets('screenshot: brick recipes', (tester) async {
    await _pump(tester, _screens().first, {'recipes': _recipeRows});
    await expectLater(
      find.byType(PluginScreenPage),
      matchesGoldenFile('goldens/brick_recipes_ar.png'),
    );
  });

  testWidgets('screenshot: brick orders', (tester) async {
    await _pump(tester, _screens().last, {'orders': _orderRows});
    await expectLater(
      find.byType(PluginScreenPage),
      matchesGoldenFile('goldens/brick_orders_ar.png'),
    );
  });
}
