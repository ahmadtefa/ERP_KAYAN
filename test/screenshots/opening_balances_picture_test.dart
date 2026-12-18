import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/accounting/presentation/screens/opening_balances_screen.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../widget/test_harness.dart';

/// «أرصدة افتتاحية» at 1366x768 with the drafts that were imported and not yet
/// posted.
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
  }) async => {
    'items': [
      {
        'id': 'ob1',
        'documentNumber': 'OB-000003',
        'asOfDate': '2026-12-01',
        'status': 'draft',
        'branch': {'code': 'MAIN', 'nameAr': 'الفرع الرئيسي', 'nameEn': 'Main'},
      },
      {
        'id': 'ob2',
        'documentNumber': 'OB-000002',
        'asOfDate': '2026-12-01',
        'status': 'draft',
        'branch': {'code': 'BR2', 'nameAr': 'فرع المنصورة', 'nameEn': 'Mansoura'},
      },
      {
        'id': 'ob3',
        'documentNumber': 'OB-000001',
        'asOfDate': '2026-11-01',
        'status': 'posted',
        'branch': {'code': 'MAIN', 'nameAr': 'الفرع الرئيسي', 'nameEn': 'Main'},
      },
    ],
    'total': 3,
  };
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

  testWidgets('the opening balances screen', (tester) async {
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
              permissions: [
                'accounting.openingbalances.manage',
                'accounting.accounts.read',
              ],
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
            child: const OpeningBalancesScreen(),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    await _shoot(tester, key, 'opening-balances-ar');
  });
}
