import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/invoicing/presentation/providers/invoice_providers.dart';
import 'package:erp_kayan/features/invoicing/presentation/screens/returns_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../widget/test_harness.dart';

/// «مرتجعات البيع» at 1366x768: a dense header carrying the count, then the
/// returns themselves.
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

  static const _rows = [
    {'id': 'r1', 'invoiceNumber': 'SR-000004', 'invoiceDate': '2026-12-16', 'originalInvoiceNumber': 'SI-000041', 'status': 'posted', 'totalAmount': '450.0000', 'customer': {'nameAr': 'مؤسسة النور', 'nameEn': 'Al Nour'}},
    {'id': 'r2', 'invoiceNumber': 'SR-000003', 'invoiceDate': '2026-12-14', 'originalInvoiceNumber': 'SI-000039', 'status': 'draft', 'totalAmount': '120.0000', 'customer': {'nameAr': 'ورشة الأمل', 'nameEn': 'Al Amal'}},
    {'id': 'r3', 'invoiceNumber': 'SR-000002', 'invoiceDate': '2026-12-11', 'originalInvoiceNumber': 'SI-000036', 'status': 'posted', 'totalAmount': '1,200.0000', 'customer': {'nameAr': 'شركة الدلتا', 'nameEn': 'Delta Co'}},
    {'id': 'r4', 'invoiceNumber': 'SR-000001', 'invoiceDate': '2026-12-09', 'originalInvoiceNumber': 'SI-000031', 'status': 'reversed', 'totalAmount': '300.0000', 'customer': {'nameAr': 'ورشة الأمل', 'nameEn': 'Al Amal'}},
  ];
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

  testWidgets('the sales returns screen', (tester) async {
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
              username: 'clerk',
              fullName: 'Clerk',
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
          home: RepaintBoundary(
            key: key,
            child: const ReturnsScreen(kind: InvoiceKind.sales),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    await _shoot(tester, key, 'returns-ar');
  });
}
