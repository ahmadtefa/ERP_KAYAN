import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/data/presentation/providers/data_providers.dart'
    show exportCapabilitiesProvider, ExportCapabilities;
import 'package:erp_kayan/features/invoicing/presentation/providers/invoice_providers.dart';
import 'package:erp_kayan/features/invoicing/presentation/screens/invoice_list_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../widget/test_harness.dart';

/// «فواتير البيع» at 1366x768 with the year's invoices.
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
    {'id': 'i1', 'invoiceNumber': 'SI-000041', 'invoiceDate': '2026-12-16', 'status': 'posted', 'totalAmount': '12,480.0000', 'customer': {'nameAr': 'مؤسسة النور', 'nameEn': 'Al Nour'}},
    {'id': 'i2', 'invoiceNumber': 'SI-000040', 'invoiceDate': '2026-12-15', 'status': 'posted', 'totalAmount': '3,150.0000', 'customer': {'nameAr': 'ورشة الأمل', 'nameEn': 'Al Amal'}},
    {'id': 'i3', 'invoiceNumber': 'SI-000039', 'invoiceDate': '2026-12-14', 'status': 'draft', 'totalAmount': '740.0000', 'customer': {'nameAr': 'مؤسسة النور', 'nameEn': 'Al Nour'}},
    {'id': 'i4', 'invoiceNumber': 'SI-000038', 'invoiceDate': '2026-12-13', 'status': 'posted', 'totalAmount': '22,900.0000', 'customer': {'nameAr': 'شركة الدلتا', 'nameEn': 'Delta Co'}},
    {'id': 'i5', 'invoiceNumber': 'SI-000037', 'invoiceDate': '2026-12-12', 'status': 'reversed', 'totalAmount': '1,200.0000', 'customer': {'nameAr': 'ورشة الأمل', 'nameEn': 'Al Amal'}},
    {'id': 'i6', 'invoiceNumber': 'SI-000036', 'invoiceDate': '2026-12-11', 'status': 'posted', 'totalAmount': '6,410.0000', 'customer': {'nameAr': 'مؤسسة النور', 'nameEn': 'Al Nour'}},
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

  testWidgets('the sales invoice list', (tester) async {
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
              username: 'accountant',
              fullName: 'Accountant',
              companyId: 'company-1',
              branchId: 'branch',
              isSuperAdmin: true,
            ),
          ),
          exportCapabilitiesProvider.overrideWith(
            (ref) async => ExportCapabilities.unknown,
          ),
        ],
        child: MaterialApp(
          theme: AppTheme.light(),
          locale: const Locale('ar'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: RepaintBoundary(
            key: key,
            child: const Scaffold(
              body: InvoiceListScreen(kind: InvoiceKind.sales),
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    await _shoot(tester, key, 'invoice-list-ar');
  });
}
