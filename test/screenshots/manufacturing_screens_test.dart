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

/// The manufacturing add-on's screens, drawn by the shell.
///
/// The rows below are the answers the live program gave for a real production
/// order (bill of material BOM-1, order PO-000001, 9 good units and 1 wasted),
/// so the pictures show the screen with the data a factory would actually see,
/// not a mock.
class _ManufacturingApi implements PluginsDataSource {
  _ManufacturingApi(this.screens, this.rows);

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

const _bomRows = <Json>[
  {
    'id': '18f27424',
    'code': 'BOM-1',
    'nameAr': 'عصير برتقال 1 لتر',
    'outputQty': '10.0000',
    'components': 1,
    'materialCost': '100.0000',
    'unitCost': '10.0000',
  },
  {
    'id': '18f27425',
    'code': 'BOM-2',
    'nameAr': 'عصير مانجو 1 لتر',
    'outputQty': '20.0000',
    'components': 3,
    'materialCost': '480.0000',
    'unitCost': '24.0000',
  },
];

const _orderRows = <Json>[
  {
    'id': '8c7f1443',
    'number': 'PO-000001',
    'bomCode': 'BOM-1',
    'plannedQty': '10.0000',
    'producedQty': '9.0000',
    'wasteQty': '1.0000',
    'wastePercent': '10.0000',
    'unitCost': '11.1111',
    'materialCost': '100.0000',
    'status': 'COMPLETED',
    'journalNumber': 'JV-000001 / JV-000002',
    'journalStatus': 'POSTED',
  },
];

List<PluginScreen> _screens() => [
  PluginScreen.fromJson(const {
    'pluginId': 'manufacturing',
    'pluginNameAr': 'التصنيع',
    'id': 'boms',
    'titleAr': 'قوائم المواد',
    'type': 'list',
    'endpoint': 'boms',
    'columns': [
      {'key': 'code', 'labelAr': 'الكود'},
      {'key': 'nameAr', 'labelAr': 'الاسم'},
      {'key': 'components', 'labelAr': 'عدد المكونات', 'type': 'number'},
      {'key': 'outputQty', 'labelAr': 'الكمية الناتجة', 'type': 'number'},
      {'key': 'unitCost', 'labelAr': 'تكلفة الوحدة', 'type': 'money'},
    ],
  }),
  PluginScreen.fromJson(const {
    'pluginId': 'manufacturing',
    'pluginNameAr': 'التصنيع',
    'id': 'orders',
    'titleAr': 'أوامر الإنتاج',
    'type': 'list',
    'endpoint': 'orders',
    'columns': [
      {'key': 'number', 'labelAr': 'رقم الأمر'},
      {'key': 'bomCode', 'labelAr': 'قائمة المواد'},
      {'key': 'plannedQty', 'labelAr': 'الكمية المخططة', 'type': 'number'},
      {'key': 'producedQty', 'labelAr': 'الكمية المنتجة', 'type': 'number'},
      {'key': 'wasteQty', 'labelAr': 'الكمية الهالكة', 'type': 'number'},
      {'key': 'wastePercent', 'labelAr': 'نسبة الهالك %', 'type': 'number'},
      {'key': 'unitCost', 'labelAr': 'تكلفة الوحدة', 'type': 'money'},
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
        pluginsDataSourceProvider.overrideWithValue(_ManufacturingApi(_screens(), rows)),
        pluginScreensProvider.overrideWith((ref) async => _screens()),
      ],
      child: MaterialApp(
        debugShowCheckedModeBanner: false,
        locale: const Locale('ar'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        theme: AppTheme.light(),
        home: Scaffold(
          body: PluginScreenPage(pluginId: 'manufacturing', screenId: screen.id),
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  allowNearEnoughGoldens('test/screenshots/manufacturing_screens_test.dart');

  TestWidgetsFlutterBinding.ensureInitialized();

  setUpAll(_loadScreenshotFonts);

  testWidgets('screenshot: manufacturing bills of material', (tester) async {
    await _pump(tester, _screens().first, {'boms': _bomRows});
    await expectLater(
      find.byType(PluginScreenPage),
      matchesGoldenFile('goldens/manufacturing_boms_ar.png'),
    );
  });

  testWidgets('screenshot: manufacturing production orders', (tester) async {
    await _pump(tester, _screens().last, {'orders': _orderRows});
    await expectLater(
      find.byType(PluginScreenPage),
      matchesGoldenFile('goldens/manufacturing_orders_ar.png'),
    );
  });
}
