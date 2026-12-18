import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/quotations/presentation/screens/quotation_list_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../widget/test_harness.dart';

/// «عروض الأسعار» at 1366x768: the hint and the count on one line, then the
/// quotations.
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
    {'id': 'q1', 'quotationNumber': 'QT-000012', 'quotationDate': '2026-12-10', 'validUntil': '2026-12-24', 'customer': {'code': 'C-001', 'nameAr': 'مؤسسة النور', 'nameEn': 'Al Nour'}, 'subject': 'توريد مواد خام', 'status': 'draft', 'totalAmount': '1,500.0000'},
    {'id': 'q2', 'quotationNumber': 'QT-000011', 'quotationDate': '2026-12-08', 'validUntil': '2026-12-22', 'customer': {'code': 'C-002', 'nameAr': 'ورشة الأمل', 'nameEn': 'Al Amal'}, 'subject': 'صيانة خط إنتاج', 'status': 'sent', 'totalAmount': '800.0000'},
    {'id': 'q3', 'quotationNumber': 'QT-000010', 'quotationDate': '2026-12-05', 'validUntil': '2026-12-19', 'customer': {'code': 'C-003', 'nameAr': 'شركة الدلتا', 'nameEn': 'Delta Co'}, 'subject': 'توريد عبوات', 'status': 'accepted', 'totalAmount': '22,900.0000'},
    {'id': 'q4', 'quotationNumber': 'QT-000009', 'quotationDate': '2026-12-01', 'validUntil': '2026-12-15', 'customer': {'code': 'C-001', 'nameAr': 'مؤسسة النور', 'nameEn': 'Al Nour'}, 'subject': 'عرض سعر تجريبي', 'status': 'rejected', 'totalAmount': '300.0000'},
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

  testWidgets('the quotation list', (tester) async {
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
          home: RepaintBoundary(key: key, child: const QuotationListScreen()),
        ),
      ),
    );
    await tester.pumpAndSettle();
    await _shoot(tester, key, 'quotation-list-ar');
  });
}
