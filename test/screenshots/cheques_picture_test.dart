import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/cheques/presentation/cheques_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../widget/test_harness.dart';

/// «الشيكات» at 1366x768: the filters and the count on one line, then the
/// cheques.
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
    {'id': 'c1', 'direction': 'RECEIVED', 'chequeNumber': 'CH-1001', 'bankName': 'بنك مصر', 'partyAr': 'مؤسسة النور', 'dueDate': '2026-12-20', 'amount': '12,500.0000', 'status': 'HELD', 'overdue': false},
    {'id': 'c2', 'direction': 'RECEIVED', 'chequeNumber': 'CH-1002', 'bankName': 'بنك القاهرة', 'partyAr': 'ورشة الأمل', 'dueDate': '2026-12-18', 'amount': '3,400.0000', 'status': 'COLLECTED', 'overdue': false},
    {'id': 'c3', 'direction': 'ISSUED', 'chequeNumber': 'CH-1003', 'bankName': 'بنك مصر', 'partyAr': 'مورد الأمل', 'dueDate': '2026-12-15', 'amount': '800.0000', 'status': 'BOUNCED', 'overdue': true},
    {'id': 'c4', 'direction': 'ISSUED', 'chequeNumber': 'CH-1004', 'bankName': 'بنك الإسكندرية', 'partyAr': 'شركة الدلتا', 'dueDate': '2026-12-25', 'amount': '5,000.0000', 'status': 'DEPOSITED', 'overdue': false},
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

  testWidgets('the cheques screen', (tester) async {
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
              username: 'cashier',
              fullName: 'Cashier',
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
          home: RepaintBoundary(key: key, child: const ChequesScreen()),
        ),
      ),
    );
    await tester.pumpAndSettle();
    await _shoot(tester, key, 'cheques-ar');
  });
}
