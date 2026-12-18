import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/inventory/presentation/screens/items_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../widget/test_harness.dart';

/// «الأصناف» as the shop sees it on a 1366×768 desk screen.
class _ItemsApi extends ApiClient {
  _ItemsApi()
    : super(AppConfig.forLocalServer('http://screenshot.invalid/api/v1'), FakeTokenStore());

  static const _rows = [
    {'id': 'i1', 'code': 'SCN-0001', 'nameAr': 'أسمنت بورتلاندي', 'nameEn': 'Portland cement', 'unit': 'شيكارة', 'salePrice': '95.0000', 'cost': '80.0000', 'isActive': true},
    {'id': 'i2', 'code': 'SCN-0002', 'nameAr': 'حديد تسليح ١٢ مم', 'nameEn': 'Rebar 12mm', 'unit': 'طن', 'salePrice': '42000.0000', 'cost': '39500.0000', 'isActive': true},
    {'id': 'i3', 'code': 'SCN-0003', 'nameAr': 'رمل ناعم', 'nameEn': 'Fine sand', 'unit': 'متر', 'salePrice': '180.0000', 'cost': '140.0000', 'isActive': true},
    {'id': 'i4', 'code': 'SCN-0004', 'nameAr': 'طوب طفلي', 'nameEn': 'Clay brick', 'unit': 'ألف', 'salePrice': '2600.0000', 'cost': '2300.0000', 'isActive': true},
    {'id': 'i5', 'code': 'SCN-0005', 'nameAr': 'جبس أبيض', 'nameEn': 'White gypsum', 'unit': 'شيكارة', 'salePrice': '110.0000', 'cost': '92.0000', 'isActive': false},
  ];

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async => path.contains('/inventory/items') ? _rows : const [];

  @override
  int? lastTotalFor(String path) =>
      path.contains('/inventory/items') ? _rows.length : null;

  @override
  Future<Map<String, dynamic>> get(
    String path, {
    Map<String, dynamic>? query,
  }) async => {'items': _rows, 'total': _rows.length};

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async => const {'items': <Object>[], 'rows': <Object>[], 'total': 0};
}

Future<void> _shoot(WidgetTester tester, GlobalKey key, String name) async {
  await tester.runAsync(() async {
    final boundary = key.currentContext!.findRenderObject() as RenderRepaintBoundary;
    final image = await boundary.toImage();
    final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
    await screenshotFile('$name.png').writeAsBytes(bytes!.buffer.asUint8List());
  });
}

void main() {
  setUpAll(() async {
    final loader = FontLoader('IBMPlexSansArabic');
    for (final w in ['Regular', 'Medium', 'SemiBold', 'Bold']) {
      loader.addFont(Future.value(ByteData.sublistView(File('assets/fonts/IBMPlexSansArabic-$w.ttf').readAsBytesSync())));
    }
    await loader.load();
    await (FontLoader('MaterialIcons')
          ..addFont(Future.value(ByteData.sublistView(File(materialIconsFontPath).readAsBytesSync()))))
        .load();
  });

  testWidgets('the items catalogue on a 1366x768 desk screen', (tester) async {
    tester.view.physicalSize = const Size(1366, 768);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final key = GlobalKey();
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          apiClientProvider.overrideWithValue(_ItemsApi()),
          currentUserProvider.overrideWithValue(const AppUser(
            id: 'u1',
            username: 'clerk',
            fullName: 'Store clerk',
            companyId: 'company-1',
            branchId: 'branch-1',
            permissions: ['inventory.items.read', 'inventory.items.create'],
          )),
        ],
        child: MaterialApp(
          theme: AppTheme.light(),
          locale: const Locale('ar'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: RepaintBoundary(key: key, child: const Scaffold(body: ItemsScreen())),
        ),
      ),
    );
    await tester.pumpAndSettle();
    await _shoot(tester, key, 'items-catalogue-ar');
  });
}
