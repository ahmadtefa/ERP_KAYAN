import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/inventory/presentation/screens/stock_vouchers_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../widget/test_harness.dart';

/// «أذون المخزون» at the size Ahmed actually works at, 1366x768: the buttons,
/// the search and the counts on one thin line, then the list.
class _Api extends ApiClient {
  _Api()
    : super(
        AppConfig.forLocalServer('http://screenshot.invalid/api/v1'),
        FakeTokenStore(),
      );

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    if (path != '/inventory/stock-documents') return const {};
    return {
      'items': [
        {'id': 'd1', 'documentNumber': 'SA-1041', 'documentDate': '2026-12-14T00:00:00.000Z', 'voucherKind': 'ISSUE', 'status': 'posted', 'counterpartyName': 'المخزن الرئيسي'},
        {'id': 'd2', 'documentNumber': 'SR-1040', 'documentDate': '2026-12-13T00:00:00.000Z', 'voucherKind': 'RECEIPT', 'status': 'draft', 'counterpartyName': 'مورد النور'},
        {'id': 'd3', 'documentNumber': 'SA-1039', 'documentDate': '2026-12-12T00:00:00.000Z', 'voucherKind': 'ISSUE', 'status': 'posted', 'counterpartyName': 'فرع المنصورة'},
        {'id': 'd4', 'documentNumber': 'SR-1038', 'documentDate': '2026-12-11T00:00:00.000Z', 'voucherKind': 'RECEIPT', 'status': 'posted', 'counterpartyName': 'مورد الأمل'},
      ],
      'total': 128,
    };
  }
}

Future<void> _shoot(WidgetTester tester, GlobalKey key, String name) async {
  await tester.runAsync(() async {
    final boundary =
        key.currentContext!.findRenderObject() as RenderRepaintBoundary;
    final image = await boundary.toImage();
    final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
    await screenshotFile('$name.png').writeAsBytes(
      bytes!.buffer.asUint8List(),
    );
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

  testWidgets('the stock vouchers list', (tester) async {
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
              id: 'u1',
              username: 'storekeeper',
              fullName: 'Storekeeper',
              companyId: 'company-1',
              branchId: 'branch-1',
              permissions: [
                'inventory.stock.voucher.create',
                'inventory.stock.read',
                'inventory.items.read',
                'inventory.warehouses.read',
                'accounting.costcenters.read',
              ],
            ),
          ),
        ],
        child: MaterialApp(
          theme: AppTheme.light(),
          locale: const Locale('ar'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: RepaintBoundary(key: key, child: const StockVouchersScreen()),
        ),
      ),
    );
    await tester.pumpAndSettle();
    await _shoot(tester, key, 'stock-vouchers-ar');
  });
}
