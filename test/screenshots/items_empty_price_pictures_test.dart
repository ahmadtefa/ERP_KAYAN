import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/data/presentation/providers/data_providers.dart'
    show exportCapabilitiesProvider, ExportCapabilities;
import 'package:erp_kayan/features/inventory/presentation/screens/items_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../widget/test_harness.dart';

/// The same item form twice: once for a new item, once for an item that already
/// has a price. The empty-price line has to say a different thing in each,
/// because an empty field does a different thing in each.
class _Api extends ApiClient {
  _Api()
    : super(AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'), FakeTokenStore());

  @override
  Future<Map<String, dynamic>> get(String path, {Map<String, dynamic>? query}) async => {
    'state': 'ready',
    'branch': {'nameEn': 'Cairo branch', 'nameAr': 'فرع القاهرة'},
    'warehouse': {'id': 'w', 'code': 'MAIN', 'nameEn': 'Main warehouse', 'nameAr': 'المخزن الرئيسي'},
    'warehouses': [
      {'id': 'w', 'code': 'MAIN', 'nameEn': 'Main warehouse', 'nameAr': 'المخزن الرئيسي'},
    ],
  };

  @override
  Future<List<Map<String, dynamic>>> getList(String path, {Map<String, dynamic>? query}) async {
    if (path.contains('locations')) {
      return [
        {'id': 'loc-1', 'warehouseId': 'w', 'code': 'A-01', 'nameEn': 'Aisle A', 'nameAr': 'ممر أ', 'isActive': true},
      ];
    }
    if (path.contains('warehouses')) {
      return [
        {'id': 'w', 'branchId': 'br', 'code': 'MAIN', 'nameEn': 'Main warehouse', 'nameAr': 'المخزن الرئيسي', 'isDefault': true},
      ];
    }
    if (path.contains('items')) {
      return [
        {
          'id': 'i1',
          'code': 'MILK-1L',
          'nameEn': 'Milk 1L',
          'nameAr': 'حليب ١ لتر',
          'unit': 'كرتونة',
          'salePrice': '25.0000',
          'purchasePrice': '18.0000',
          'isActive': true,
          'isStockTracked': true,
        },
      ];
    }
    return const [];
  }

  @override
  Future<Map<String, dynamic>> getObject(String path, {Map<String, dynamic>? query}) async => const {};
}

final _key = GlobalKey();

const _user = AppUser(
  id: 'u',
  username: 'u',
  fullName: 'Manager',
  companyId: 'c',
  branchId: 'br',
  permissions: [
    'inventory.items.create',
    'inventory.items.update',
    'inventory.cost.manage',
    'inventory.items.purchaseprice.manage',
    'inventory.items.saleprice.manage',
    'inventory.barcodes.manage',
  ],
);

Future<void> _fonts() => (() async {
      await (FontLoader('IBMPlexSansArabic')
            ..addFont(Future.value(ByteData.sublistView(
                File('assets/fonts/IBMPlexSansArabic-Regular.ttf').readAsBytesSync()))))
          .load();
      await (FontLoader('MaterialIcons')
            ..addFont(Future.value(
                ByteData.sublistView(File(materialIconsFontPath).readAsBytesSync()))))
          .load();
    })();

Future<void> _shoot(WidgetTester tester, String name) async {
  final boundary = _key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
  await tester.runAsync(() async {
    final image = await boundary.toImage();
    final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
    await screenshotFile(name).writeAsBytes(bytes!.buffer.asUint8List());
    image.dispose();
  });
}

Future<void> _pump(WidgetTester tester) async {
  tester.view.physicalSize = const Size(1200, 1900);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  await tester.runAsync(_fonts);
  await tester.pumpWidget(
    RepaintBoundary(
      key: _key,
      child: ProviderScope(
        overrides: [
          apiClientProvider.overrideWithValue(_Api()),
          currentUserProvider.overrideWithValue(_user),
          appConfigProvider.overrideWithValue(AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1')),
          exportCapabilitiesProvider.overrideWith((ref) async => ExportCapabilities.unknown),
        ],
        child: MaterialApp(
          theme: ThemeData(fontFamily: 'IBMPlexSansArabic'),
          locale: const Locale('ar'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: const Scaffold(body: ItemsScreen()),
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('new item form, the empty price line', (tester) async {
    await _pump(tester);
    await tester.tap(find.text('صنف جديد').first);
    await tester.pumpAndSettle();
    await tester.enterText(find.widgetWithText(TextField, 'الرمز'), 'MILK-1L');
    await tester.enterText(find.widgetWithText(TextField, 'الاسم (عربي)'), 'حليب ١ لتر');
    await tester.pumpAndSettle();
    await _shoot(tester, 'items-create-ar');
  });

  testWidgets('edit form of an item that already has a price', (tester) async {
    await _pump(tester);
    await tester.tap(find.byTooltip('تعديل').first);
    await tester.pumpAndSettle();
    await _shoot(tester, 'items-edit-ar');
  });
}
