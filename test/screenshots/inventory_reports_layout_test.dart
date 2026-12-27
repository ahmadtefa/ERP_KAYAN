import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/inventory/presentation/screens/inventory_reports_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../widget/test_harness.dart';
import 'screenshot_fixtures.dart';

/// The inventory reports screen, whole screen, at the size the shop runs it.
///
/// The complaint was the shape of the screen rather than a figure in it: the
/// names of the reports took a column down one side, the filters sat loose in
/// the middle, and the table was left with the strip at the bottom. These are
/// the before and after of that complaint, drawn from the real screen over the
/// catalogue the server actually serves (all twenty-one inventory reports) and
/// the item-card rows from a real run.
class _Api extends ApiClient {
  _Api()
    : super(
        AppConfig.forLocalServer('http://screenshot.invalid/api/v1'),
        FakeTokenStore(),
      );

  static Map<String, dynamic> _fixture(String name) =>
      jsonDecode(File('test/fixtures/$name.json').readAsStringSync())
          as Map<String, dynamic>;

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async => switch (path) {
    '/inventory/warehouses' => const [
      {'id': 'w1', 'code': 'MAIN', 'nameAr': 'المخزن الرئيسي', 'nameEn': 'Main store'},
      {'id': 'w2', 'code': 'SHOP', 'nameAr': 'مخزن المعرض', 'nameEn': 'Showroom'},
    ],
    _ => const <Map<String, dynamic>>[],
  };

  @override
  Future<Map<String, dynamic>> get(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    if (path == '/inventory/reports') {
      return {'reports': _catalogue, 'capabilities': const {'pdf': true, 'xlsx': true}};
    }
    if (path.endsWith('/item-card')) return _fixture('item-card');
    if (path.endsWith('/balance-by-warehouse')) {
      return {
        'slug': 'balance-by-warehouse',
        'rows': const [
          {
            'warehouseCode': 'MAIN',
            'warehouseNameAr': 'المخزن الرئيسي',
            'warehouseNameEn': 'Main store',
            'itemCode': 'BED-005',
            'itemNameAr': 'قاعدة - BED-005 تولايت إنجليزي',
            'itemNameEn': 'Toilet base',
            'unit': 'قطعة',
            'quantity': '5.0000',
            'averageCost': '1,699.5680',
            'value': '8,497.8400',
          },
          {
            'warehouseCode': 'MAIN',
            'warehouseNameAr': 'المخزن الرئيسي',
            'warehouseNameEn': 'Main store',
            'itemCode': 'SHR-012',
            'itemNameAr': 'شاور - SHR-012 خلاط دش',
            'itemNameEn': 'Shower mixer',
            'unit': 'قطعة',
            'quantity': '9.0000',
            'averageCost': '420.0000',
            'value': '3,780.0000',
          },
          {
            'warehouseCode': 'SHOP',
            'warehouseNameAr': 'مخزن المعرض',
            'warehouseNameEn': 'Showroom',
            'itemCode': 'BED-005',
            'itemNameAr': 'قاعدة - BED-005 تولايت إنجليزي',
            'itemNameEn': 'Toilet base',
            'unit': 'قطعة',
            'quantity': '2.0000',
            'averageCost': '1,699.5680',
            'value': '3,399.1360',
          },
        ],
        'totals': const {'value': '15,676.9760'},
        'rowCount': 3,
      };
    }
    return const {'rows': <dynamic>[]};
  }
}

/// The inventory catalogue exactly as `inventory-analysis.service.ts` serves
/// it: twenty-one reports, each with the filters it understands.
const _catalogue = <Map<String, dynamic>>[
  {'slug': 'item-card', 'titleEn': 'Item card', 'titleAr': 'بطاقة الصنف', 'filters': ['itemId', 'warehouseId', 'from', 'to'], 'requires': ['itemId']},
  {'slug': 'item-movement', 'titleEn': 'Item movement', 'titleAr': 'حركة الصنف', 'filters': ['itemId', 'warehouseId', 'from', 'to'], 'requires': ['itemId']},
  {'slug': 'balance-by-warehouse', 'titleEn': 'Balance by warehouse', 'titleAr': 'الرصيد حسب المخزن', 'filters': ['warehouseId', 'itemId', 'categoryId']},
  {'slug': 'balance-by-branch', 'titleEn': 'Balance by branch', 'titleAr': 'الرصيد حسب الفرع', 'filters': ['branchId', 'itemId']},
  {'slug': 'valuation-by-warehouse', 'titleEn': 'Valuation by warehouse', 'titleAr': 'تقييم المخزون لكل مخزن', 'filters': ['warehouseId']},
  {'slug': 'below-minimum', 'titleEn': 'Below minimum', 'titleAr': 'تحت الحد الأدنى', 'filters': ['warehouseId']},
  {'slug': 'above-maximum', 'titleEn': 'Above maximum', 'titleAr': 'فوق الحد الأقصى', 'filters': ['warehouseId']},
  {'slug': 'slow-moving', 'titleEn': 'Slow moving', 'titleAr': 'بطيئة الحركة', 'filters': ['days', 'warehouseId']},
  {'slug': 'dead-stock', 'titleEn': 'Dead stock', 'titleAr': 'راكدة', 'filters': ['days', 'warehouseId']},
  {'slug': 'zero-stock', 'titleEn': 'Zero balance', 'titleAr': 'أصناف بصفر رصيد', 'filters': ['warehouseId']},
  {'slug': 'lots', 'titleEn': 'Lots', 'titleAr': 'تقرير الدفعات', 'filters': ['itemId', 'warehouseId', 'from', 'to']},
  {'slug': 'expiring', 'titleEn': 'Expiring soon', 'titleAr': 'قرب انتهاء الصلاحية', 'filters': ['days', 'warehouseId']},
  {'slug': 'expired', 'titleEn': 'Expired', 'titleAr': 'منتهي الصلاحية', 'filters': ['warehouseId']},
  {'slug': 'value-at-risk', 'titleEn': 'Value at risk', 'titleAr': 'القيمة المعرضة للخطر', 'filters': ['days', 'warehouseId']},
  {'slug': 'write-offs', 'titleEn': 'Write-offs and scrap', 'titleAr': 'الهالك والإعدام', 'filters': ['from', 'to', 'warehouseId']},
  {'slug': 'transfers', 'titleEn': 'Transfers', 'titleAr': 'التحويلات', 'filters': ['from', 'to', 'warehouseId']},
  {'slug': 'count-variances', 'titleEn': 'Count variances', 'titleAr': 'فروق الجرد', 'filters': ['from', 'to', 'warehouseId']},
  {'slug': 'cost-by-warehouse', 'titleEn': 'Warehouse cost report', 'titleAr': 'تقرير تكلفة المخزون', 'filters': ['warehouseId']},
  {'slug': 'reconciliation', 'titleEn': 'Stock against the ledger', 'titleAr': 'مطابقة المخزون مع الحسابات', 'filters': ['branchId']},
  {'slug': 'audit-trail', 'titleEn': 'Inventory audit trail', 'titleAr': 'سجل تدقيق المخزون', 'filters': ['from', 'to']},
  {'slug': 'data-quality', 'titleEn': 'Item data quality', 'titleAr': 'جودة بيانات الأصناف', 'filters': []},
];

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

Future<GlobalKey> _pump(
  WidgetTester tester, {
  String? slug,
  String? itemId,
  String? itemLabel,
}) async {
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
          currentUserProvider.overrideWithValue(screenshotAdmin),
        ],
        child: MaterialApp(
          theme: AppTheme.light(),
          locale: const Locale('ar'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: Scaffold(
            body: InventoryReportsScreen(
              initialReportSlug: slug,
              initialItemId: itemId,
              initialItemLabel: itemLabel,
            ),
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

  testWidgets('the item card fills the screen', (tester) async {
    final key = await _pump(
      tester,
      slug: 'item-card',
      itemId: '55555555-5555-4555-8555-555555555501',
      itemLabel: 'BED-005 - قاعدة تولايت إنجليزي',
    );
    await _shoot(tester, key, 'inventory-reports-item-card$suffix');
  });

  testWidgets('the balance report fills the screen', (tester) async {
    final key = await _pump(tester, slug: 'balance-by-warehouse');
    await _shoot(tester, key, 'inventory-reports-balance$suffix');
  });
}
