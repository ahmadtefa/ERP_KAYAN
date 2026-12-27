import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/json/json_utils.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/accounting/presentation/screens/fiscal_periods_screen.dart';
import 'package:erp_kayan/features/inventory/presentation/screens/inventory_reports_screen.dart';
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

class _Api extends ApiClient {
  _Api()
    : super(
        AppConfig.forLocalServer('http://screenshot.invalid/api/v1'),
        FakeTokenStore(),
      );

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    if (path == '/accounting/fiscal-periods') {
      return const [
        {'id': '1', 'code': 'FY2026', 'nameAr': 'السنة المالية 2026', 'startDate': '2026-01-01', 'endDate': '2026-12-31', 'status': 'OPEN'},
        {'id': '2', 'code': 'FY2025', 'nameAr': 'السنة المالية 2025', 'startDate': '2025-01-01', 'endDate': '2025-12-31', 'status': 'OPEN'},
      ];
    }
    return const [];
  }

  @override
  Future<Map<String, dynamic>> get(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    if (path == '/inventory/reports') {
      return {
        'reports': [
          {
            'slug': 'item-card',
            'titleEn': 'Item card',
            'titleAr': 'بطاقة الصنف',
            'filters': ['itemId', 'warehouseId', 'from', 'to'],
            'requires': ['itemId'],
          },
        ],
        'capabilities': const {'pdf': true, 'xlsx': true},
      };
    }
    return jsonDecode(File('test/fixtures/item-card.json').readAsStringSync())
        as Map<String, dynamic>;
  }
}

const _lands = PluginScreen(
  pluginId: 'agriculture',
  pluginNameAr: 'الزراعة',
  id: 'lands',
  titleAr: 'الأراضي',
  type: PluginScreenType.list,
  endpoint: 'lands',
  columns: [
    PluginColumn(key: 'nameAr', labelAr: 'اسم الأرض'),
    PluginColumn(key: 'area', labelAr: 'المساحة'),
  ],
);

class _Plugins extends PluginsDataSource {
  _Plugins()
    : super(ApiClient(
        AppConfig.forLocalServer('http://screenshot.invalid/api/v1'),
        FakeTokenStore(),
      ));

  @override
  dynamic noSuchMethod(Invocation invocation) =>
      throw UnimplementedError('${invocation.memberName}');

  @override
  Future<List<PluginScreen>> fetchScreens() async => const [_lands];

  @override
  Future<List<Json>> fetchRows(
    PluginScreen screen, {
    Map<String, dynamic>? query,
  }) async => const [
    {'id': '1', 'nameAr': 'أرض النخيل', 'area': '4.5'},
    {'id': '2', 'nameAr': 'أرض القمح', 'area': '12.0'},
    {'id': '3', 'nameAr': 'أرض البرسيم', 'area': '6.0'},
  ];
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
    final file =
        File('${dir.path}/bin/cache/artifacts/material_fonts/MaterialIcons-Regular.otf');
    if (file.existsSync()) {
      await (FontLoader('MaterialIcons')
            ..addFont(Future.value(ByteData.sublistView(file.readAsBytesSync()))))
          .load();
      break;
    }
    dir = dir.parent;
  }
}

Future<void> _shoot(WidgetTester tester, Widget home, String name, {required bool dark}) async {
  await _fonts();
  tester.view.physicalSize = const Size(1366, 460);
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
          pluginsDataSourceProvider.overrideWithValue(_Plugins()),
          pluginScreensProvider.overrideWith((ref) async => const [_lands]),
          currentUserProvider.overrideWithValue(screenshotAdmin),
        ],
        child: MaterialApp(
          theme: dark ? AppTheme.dark() : AppTheme.light(),
          locale: const Locale('ar'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: Scaffold(body: home),
        ),
      ),
    ),
  );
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
  for (final dark in [false, true]) {
    final mode = dark ? 'dark' : 'light';
    testWidgets('eleven columns $mode', (tester) async {
      await _shoot(
        tester,
        InventoryReportsScreen(
          initialReportSlug: 'item-card',
          initialItemId: '55555555-5555-4555-8555-555555555501',
          initialItemLabel: 'BED-005 - قاعدة تولايت إنجليزي',
        ),
        'header-after-11-$mode',
        dark: dark,
      );
    });
    testWidgets('fiscal periods $mode', (tester) async {
      await _shoot(
        tester,
        const FiscalPeriodsScreen(),
        'header-after-fy-$mode',
        dark: dark,
      );
    });
    testWidgets('two columns $mode', (tester) async {
      await _shoot(
        tester,
        const PluginScreenPage(pluginId: 'agriculture', screenId: 'lands'),
        'header-after-2-$mode',
        dark: dark,
      );
    });
  }
}
