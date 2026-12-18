import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/installments/presentation/installments_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../widget/test_harness.dart';

/// «أقساط العملاء» at 1366x768: the two views and the count on one line, then
/// the plans.
class _Api extends ApiClient {
  _Api()
    : super(
        AppConfig.forLocalServer('http://screenshot.invalid/api/v1'),
        FakeTokenStore(),
      );

  static const _plans = [
    {'id': 'p1', 'invoiceNumber': 'SI-000041', 'customerAr': 'مؤسسة النور', 'customerEn': 'Al Nour', 'total': '12,000.0000', 'paid': '4,000.0000', 'installmentsCount': 6, 'paidCount': 2, 'overdueAmount': '0.0000', 'status': 'ACTIVE', 'nextDue': '2027-01-15'},
    {'id': 'p2', 'invoiceNumber': 'SI-000039', 'customerAr': 'ورشة الأمل', 'customerEn': 'Al Amal', 'total': '6,000.0000', 'paid': '1,000.0000', 'installmentsCount': 4, 'paidCount': 1, 'overdueAmount': '500.0000', 'status': 'ACTIVE', 'nextDue': '2027-01-20'},
    {'id': 'p3', 'invoiceNumber': 'SI-000036', 'customerAr': 'شركة الدلتا', 'customerEn': 'Delta Co', 'total': '22,900.0000', 'paid': '22,900.0000', 'installmentsCount': 8, 'paidCount': 8, 'overdueAmount': '0.0000', 'status': 'COMPLETED', 'nextDue': null},
  ];

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async => _plans;

  @override
  Future<List<Map<String, dynamic>>> getListAll(
    String path, {
    Map<String, dynamic>? query,
  }) async => _plans;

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

  testWidgets('the installments screen', (tester) async {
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
          home: RepaintBoundary(key: key, child: const InstallmentsScreen()),
        ),
      ),
    );
    await tester.pumpAndSettle();
    await _shoot(tester, key, 'installments-ar');
  });
}
