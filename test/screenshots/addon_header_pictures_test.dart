import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/core/json/json_utils.dart';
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

/// The header of an add-on's screens, whole screen, at the shop's size.
///
/// Two buttons were repeated in every header: a settings button that opened
/// the same form the side menu already offers, and a commands menu that named
/// every form of the add-on. The owner asked what the clutter was for. These
/// are the before and after of that header on the add-on's own first screen
/// and on a second screen of the same add-on.
const _screens = <PluginScreen>[
  PluginScreen(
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
  ),
  PluginScreen(
    pluginId: 'agriculture',
    pluginNameAr: 'الزراعة',
    id: 'harvests',
    titleAr: 'الحصاد',
    type: PluginScreenType.list,
    endpoint: 'harvests',
    columns: [
      PluginColumn(key: 'date', labelAr: 'التاريخ'),
      PluginColumn(key: 'quantity', labelAr: 'الكمية'),
    ],
  ),
  PluginScreen(
    pluginId: 'agriculture',
    pluginNameAr: 'الزراعة',
    id: 'new-land',
    titleAr: 'أرض جديدة',
    type: PluginScreenType.form,
    endpoint: 'new-land',
    fields: [PluginField(key: 'nameAr', labelAr: 'اسم الأرض')],
  ),
  PluginScreen(
    pluginId: 'agriculture',
    pluginNameAr: 'الزراعة',
    id: 'settings',
    titleAr: 'إعدادات الزراعة',
    type: PluginScreenType.list,
    endpoint: 'settings',
    actions: ['settings-save'],
    columns: [
      PluginColumn(key: 'setting', labelAr: 'الإعداد'),
      PluginColumn(key: 'value', labelAr: 'القيمة'),
      PluginColumn(key: 'note', labelAr: 'بيغيّر إيه'),
    ],
  ),
  PluginScreen(
    pluginId: 'agriculture',
    pluginNameAr: 'الزراعة',
    id: 'settings-save',
    titleAr: 'حفظ إعدادات الزراعة',
    type: PluginScreenType.form,
    endpoint: 'settings-save',
    fields: [PluginField(key: 'value', labelAr: 'القيمة')],
  ),
];

const _rows = <Json>[
  {'id': '1', 'nameAr': 'أرض النخيل', 'area': '4.5'},
  {'id': '2', 'nameAr': 'أرض القمح', 'area': '12.0'},
  {'id': '3', 'nameAr': 'أرض البرسيم', 'area': '6.0'},
];

const _harvestRows = <Json>[
  {'id': '1', 'date': '2026-12-01', 'quantity': '900.00'},
  {'id': '2', 'date': '2026-12-20', 'quantity': '450.00'},
];

class _Fake extends PluginsDataSource {
  _Fake()
    : super(
        ApiClient(
          AppConfig.forLocalServer('http://screenshot.invalid/api/v1'),
          FakeTokenStore(),
        ),
      );

  @override
  dynamic noSuchMethod(Invocation invocation) =>
      throw UnimplementedError('${invocation.memberName}');

  @override
  Future<List<PluginScreen>> fetchScreens() async => _screens;

  @override
  Future<List<Json>> fetchRows(
    PluginScreen screen, {
    Map<String, dynamic>? query,
  }) async => switch (screen.id) {
    'lands' => _rows,
    'settings' => const [
      {
        'id': '1',
        'setting': 'وحدة المساحة في التقارير',
        'value': 'فدان',
        'note': 'المساحة والإنتاجية وتكلفة الوحدة المساحية بتتعرض بالمدة دي.',
      },
      {
        'id': '2',
        'setting': 'المخزن الافتراضي لصرف المستلزمات',
        'value': 'المركز الرئيسي - المخزن الرئيسي',
        'note': 'المخزن اللي المستلزمات بتصرف منه لما ما يحددش مخزن.',
      },
      {
        'id': '3',
        'setting': 'تقييد تكلفة الدورة في اليومية',
        'value': 'مقفل',
        'note': 'لما يتقفل، تكلفة الدورة بتتحمل على قيمة المخزون بقيد يومية وقت الحصاد.',
      },
      {
        'id': '4',
        'setting': 'توزيع إيجار الأرض',
        'value': 'بالأيام والمساحة',
        'note': 'إيجار الأرض بيتوزع على دورات فترته بالأيام والمساحة، أو بالتساوي.',
      },
      {
        'id': '5',
        'setting': 'مصاريف عامة شهرية',
        'value': '15000.0000',
        'note': 'مبلغ شهري بيتوزع على الدورات بعدد شهور كل دورة (صفر = مفيش).',
      },
      {
        'id': '6',
        'setting': 'نسبة مصاريف عامة من تكلفة الدورة',
        'value': '2.0000%',
        'note': 'نسبة من تكلفة الدورة نفسها بتتضاف عليها (صفر = مفيش).',
      },
      {
        'id': '7',
        'setting': 'فترة التقارير الافتراضية',
        'value': 'كل الفترات',
        'note': 'الفترة اللي تقارير الدورات والمواسم بتفتح عليها.',
      },
      {
        'id': '8',
        'setting': 'تنبيه قبل الحصاد',
        'value': '7 يوم',
        'note': 'الدورات اللي موعد حصادها المتوقع جاي في المدة دي بتظهر في «حصاد مستحق قريب».',
      },
    ],
    _ => _harvestRows,
  };
}

Future<void> _fonts() async {
  final loader = FontLoader('IBMPlexSansArabic');
  for (final weight in ['Regular', 'Medium', 'SemiBold', 'Bold']) {
    loader.addFont(
      Future.value(ByteData.sublistView(
        File('assets/fonts/IBMPlexSansArabic-$weight.ttf').readAsBytesSync(),
      )),
    );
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

Future<GlobalKey> _pump(WidgetTester tester, String screenId) async {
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
          pluginsDataSourceProvider.overrideWithValue(_Fake()),
          pluginScreensProvider.overrideWith((ref) async => _screens),
        ],
        child: MaterialApp(
          theme: AppTheme.light(),
          locale: const Locale('ar'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: Scaffold(
            body: PluginScreenPage(pluginId: 'agriculture', screenId: screenId),
          ),
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
  return key;
}

Future<void> _shoot(WidgetTester tester, GlobalKey key, String name) async {
  final boundary = key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
  await tester.runAsync(() async {
    final image = await boundary.toImage();
    final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
    await screenshotFile('$name.png').writeAsBytes(bytes!.buffer.asUint8List());
    image.dispose();
  });
}

void main() {
  final suffix = Platform.environment['KAYAN_SHOT_SUFFIX'] ?? '';

  testWidgets('the add-on home header', (tester) async {
    final key = await _pump(tester, 'lands');
    await _shoot(tester, key, 'addon-header-home$suffix');
  });

  testWidgets('a second screen of the same add-on', (tester) async {
    final key = await _pump(tester, 'harvests');
    await _shoot(tester, key, 'addon-header-second$suffix');
  });

  testWidgets('the settings screen carries one button, not two', (tester) async {
    final key = await _pump(tester, 'settings');
    await _shoot(tester, key, 'addon-header-settings$suffix');
  });
}
