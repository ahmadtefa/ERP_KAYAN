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

/// The catalogue with the balance column, drawn from the answer the server
/// actually sends: `stockBalance` is the item's on-hand total over every
/// warehouse of the company, already added up, so the screen only has to draw
/// it. One item is held in two branches (30 + 12.5), one has nothing anywhere,
/// and one is a service item that is not stock tracked.
class _Api extends ApiClient {
  _Api()
    : super(
        AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'),
        FakeTokenStore(),
      );

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async => [
    {
      'id': 'i1',
      'code': 'TEA-500',
      'nameEn': 'Tea 500g',
      'nameAr': 'شاي ٥٠٠ جم',
      'unit': 'كرتونة',
      'salePrice': '120.0000',
      'purchasePrice': '95.0000',
      'isActive': true,
      'isStockTracked': true,
      // 30 in the Cairo branch + 12.5 in Giza.
      'stockBalance': '42.5000',
    },
    {
      'id': 'i2',
      'code': 'SUGAR-1K',
      'nameEn': 'Sugar 1kg',
      'nameAr': 'سكر ١ كجم',
      'unit': 'كرتونة',
      'salePrice': '45.0000',
      'purchasePrice': '38.0000',
      'isActive': true,
      'isStockTracked': true,
      'stockBalance': '310.0000',
    },
    {
      'id': 'i3',
      'code': 'SALT-1K',
      'nameEn': 'Salt 1kg',
      'nameAr': 'ملح ١ كجم',
      'unit': 'كرتونة',
      'salePrice': '20.0000',
      'purchasePrice': '15.0000',
      'isActive': true,
      'isStockTracked': true,
      // No stock in any warehouse: 0, not an empty cell.
      'stockBalance': '0.0000',
    },
    {
      'id': 'i4',
      'code': 'DELIVERY',
      'nameEn': 'Delivery service',
      'nameAr': 'خدمة توصيل',
      'unit': 'خدمة',
      'salePrice': '50.0000',
      'purchasePrice': '0.0000',
      'isActive': true,
      'isStockTracked': false,
      'stockBalance': '0.0000',
    },
  ];

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async => const {};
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
        ..addFont(
          Future.value(
            ByteData.sublistView(
              File('assets/fonts/IBMPlexSansArabic-Regular.ttf').readAsBytesSync(),
            ),
          ),
        ))
      .load();
  await (FontLoader('MaterialIcons')
        ..addFont(
          Future.value(
            ByteData.sublistView(File(materialIconsFontPath).readAsBytesSync()),
          ),
        ))
      .load();
})();

void main() {
  testWidgets('the catalogue with the balance over every warehouse', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1500, 1000);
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
            appConfigProvider.overrideWithValue(
              AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'),
            ),
            exportCapabilitiesProvider.overrideWith(
              (ref) async => ExportCapabilities.unknown,
            ),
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

    expect(find.text('الرصيد'), findsOneWidget);
    expect(find.text('42.5'), findsOneWidget);

    final boundary =
        _key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
    await tester.runAsync(() async {
      final image = await boundary.toImage();
      final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
      await screenshotFile('items-balance-column.png')
          .writeAsBytes(bytes!.buffer.asUint8List());
      image.dispose();
    });
  });
}
