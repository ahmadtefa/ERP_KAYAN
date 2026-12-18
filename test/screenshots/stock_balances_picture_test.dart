import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/inventory/presentation/screens/stock_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../widget/test_harness.dart';

/// «أرصدة المخزون» at 1366x768: the balances with their totals on one thin line.
class _Api extends ApiClient {
  _Api()
    : super(
        AppConfig.forLocalServer('http://screenshot.invalid/api/v1'),
        FakeTokenStore(),
      );

  static const _rows = [
    {'id': 's1', 'itemCode': 'IT-1041', 'itemNameAr': 'شاي معبأ 250 جم', 'itemNameEn': 'Tea 250g', 'unit': 'علبة', 'quantity': '240.0000', 'value': '3600.0000'},
    {'id': 's2', 'itemCode': 'IT-1042', 'itemNameAr': 'سكر معبأ 1 كجم', 'itemNameEn': 'Sugar 1kg', 'unit': 'كيس', 'quantity': '180.0000', 'value': '2700.0000'},
    {'id': 's3', 'itemCode': 'IT-2033', 'itemNameAr': 'زيت ذرة 1 لتر', 'itemNameEn': 'Corn oil 1L', 'unit': 'زجاجة', 'quantity': '96.0000', 'value': '5760.0000'},
    {'id': 's4', 'itemCode': 'IT-2034', 'itemNameAr': 'مكرونة 400 جم', 'itemNameEn': 'Pasta 400g', 'unit': 'كيس', 'quantity': '12.0000', 'value': '216.0000'},
    {'id': 's5', 'itemCode': 'IT-3101', 'itemNameAr': 'مياه 1.5 لتر', 'itemNameEn': 'Water 1.5L', 'unit': 'زجاجة', 'quantity': '480.0000', 'value': '2400.0000'},
    {'id': 's6', 'itemCode': 'IT-3102', 'itemNameAr': 'عصير برتقال 1 لتر', 'itemNameEn': 'Orange juice 1L', 'unit': 'كرتونة', 'quantity': '0.0000', 'value': '0.0000'},
  ];

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async => _rows;

  @override
  Future<List<Map<String, dynamic>>> getListAll(
    String path, {
    Map<String, dynamic>? query,
  }) async => _rows;

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async => const {};
}

Future<void> _shoot(WidgetTester tester, GlobalKey key, String name) async {
  await tester.runAsync(() async {
    final boundary =
        key.currentContext!.findRenderObject() as RenderRepaintBoundary;
    final image = await boundary.toImage();
    final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
    await screenshotFile('$name.png').writeAsBytes(bytes!.buffer.asUint8List());
  });
}

void main() {
  setUpAll(() async {
    final loader = FontLoader('IBMPlexSansArabic');
    for (final w in ['Regular', 'Medium', 'SemiBold', 'Bold']) {
      loader.addFont(
        Future.value(
          ByteData.sublistView(
            File('assets/fonts/IBMPlexSansArabic-$w.ttf').readAsBytesSync(),
          ),
        ),
      );
    }
    await loader.load();
    await (FontLoader('MaterialIcons')..addFont(
          Future.value(
            ByteData.sublistView(File(materialIconsFontPath).readAsBytesSync()),
          ),
        ))
        .load();
  });

  testWidgets('the stock balances screen', (tester) async {
    tester.view.physicalSize = const Size(1366, 768);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final key = GlobalKey();
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          apiClientProvider.overrideWithValue(_Api()),
          currentUserProvider.overrideWithValue(
            const AppUser(
              id: 'u',
              username: 'storekeeper',
              fullName: 'Storekeeper',
              companyId: 'company-1',
              branchId: 'branch',
              isSuperAdmin: true,
            ),
          ),
        ],
        child: MaterialApp(
          theme: AppTheme.light(),
          locale: const Locale('ar'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: RepaintBoundary(key: key, child: const StockScreen()),
        ),
      ),
    );
    await tester.pumpAndSettle();
    await _shoot(tester, key, 'stock-balances-ar');
  });
}
