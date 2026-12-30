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

/// The feed mill activity pack's screens, drawn by the shell.
///
/// The rows below are the answers the live program gave for a real milling
/// order on a real database (formula F-1 «علف تسمين 14%» at 11,400 a ton,
/// order MO-000001 of 10 tons, 9 good tons and 1 wasted, packed in 50 kg bags),
/// so the pictures show what a feed mill would actually see, not a mock.
class _FeedMillApi implements PluginsDataSource {
  _FeedMillApi(this.screens, this.rows);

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

const _formulaRows = <Json>[
  {
    'id': '63fab8df',
    'code': 'F-1',
    'nameAr': 'علف تسمين 14%',
    'lines': 2,
    'percentTotal': '100.0000',
    'costPerTon': '11400.0000',
  },
];

const _orderRows = <Json>[
  {
    'id': 'fc442309',
    'number': 'MO-000001',
    'formulaCode': 'F-1',
    'plannedTons': '10.0000',
    'producedTons': '9.0000',
    'wasteTons': '1.0000',
    'wastePercent': '10.0000',
    'bags': '180',
    'tonCost': '12666.6667',
    'materialCost': '114000.0000',
    'status': 'COMPLETED',
    'journalNumber': 'JV-000005 / JV-000006',
    'journalStatus': 'POSTED',
  },
];

List<PluginScreen> _screens() => [
  PluginScreen.fromJson(const {
    'pluginId': 'feed-mill',
    'pluginNameAr': 'مصنع العلف',
    'id': 'formulas',
    'titleAr': 'خلطات العلف',
    'type': 'list',
    'endpoint': 'formulas',
    'columns': [
      {'key': 'code', 'labelAr': 'الكود'},
      {'key': 'nameAr', 'labelAr': 'الاسم'},
      {'key': 'lines', 'labelAr': 'عدد الخامات', 'type': 'number'},
      {'key': 'percentTotal', 'labelAr': 'مجموع النسب %', 'type': 'number'},
      {'key': 'costPerTon', 'labelAr': 'تكلفة الطن', 'type': 'money'},
    ],
  }),
  PluginScreen.fromJson(const {
    'pluginId': 'feed-mill',
    'pluginNameAr': 'مصنع العلف',
    'id': 'orders',
    'titleAr': 'أوامر الطحن',
    'type': 'list',
    'endpoint': 'orders',
    'columns': [
      {'key': 'number', 'labelAr': 'رقم الأمر'},
      {'key': 'formulaCode', 'labelAr': 'الخلطة'},
      {'key': 'plannedTons', 'labelAr': 'الكمية المخططة (طن)', 'type': 'number'},
      {'key': 'producedTons', 'labelAr': 'الكمية المنتجة (طن)', 'type': 'number'},
      {'key': 'wasteTons', 'labelAr': 'الكمية الهالكة (طن)', 'type': 'number'},
      {'key': 'wastePercent', 'labelAr': 'نسبة الهالك %', 'type': 'number'},
      {'key': 'bags', 'labelAr': 'الشكاير', 'type': 'number'},
      {'key': 'tonCost', 'labelAr': 'تكلفة الطن', 'type': 'money'},
      {
        'key': 'status',
        'labelAr': 'الحالة',
        'type': 'status',
        'labels': {'OPEN': 'مفتوح', 'COMPLETED': 'مكتمل'},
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
        pluginsDataSourceProvider.overrideWithValue(_FeedMillApi(_screens(), rows)),
        pluginScreensProvider.overrideWith((ref) async => _screens()),
      ],
      child: MaterialApp(
        debugShowCheckedModeBanner: false,
        locale: const Locale('ar'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        theme: AppTheme.light(),
        home: Scaffold(
          body: PluginScreenPage(pluginId: 'feed-mill', screenId: screen.id),
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  allowNearEnoughGoldens('test/screenshots/feed_mill_screens_test.dart');

  TestWidgetsFlutterBinding.ensureInitialized();

  setUpAll(_loadScreenshotFonts);

  testWidgets('screenshot: feed formulas', (tester) async {
    await _pump(tester, _screens().first, {'formulas': _formulaRows});
    await expectLater(
      find.byType(PluginScreenPage),
      matchesGoldenFile('goldens/feed_mill_formulas_ar.png'),
    );
  });

  testWidgets('screenshot: feed milling orders', (tester) async {
    await _pump(tester, _screens().last, {'orders': _orderRows});
    await expectLater(
      find.byType(PluginScreenPage),
      matchesGoldenFile('goldens/feed_mill_orders_ar.png'),
    );
  });
}
