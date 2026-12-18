import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/notifications/presentation/screens/notification_center_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../widget/test_harness.dart';

/// «التنبيهات» at 1366x768: the filters and the count on one thin line, then
/// the alerts the program wants the user to know about.
class _Api extends ApiClient {
  _Api()
    : super(
        AppConfig.forLocalServer('http://screenshot.invalid/api/v1'),
        FakeTokenStore(),
      );

  static const _alerts = [
    ('STOCK_BELOW_MINIMUM', 'CRITICAL', 'الصنف IT-1041 أقل من الحد الأدنى', 'المتاح 3 والمطلوب 10 في المخزن الرئيسي', false),
    ('STOCK_EXPIRY_SOON', 'WARNING', 'دفعة تنتهي صلاحيتها هذا الشهر', 'تشغيلة LOT-2291 تنتهي في 2026-12-28', false),
    ('STOCK_ABOVE_MAXIMUM', 'INFO', 'الصنف IT-2033 أكثر من الحد الأقصى', 'المتاح 480 والحد الأقصى 300', true),
    ('ADMIN_ALERT', 'WARNING', 'نسخة احتياطية لم تُنفَّذ منذ ٣ أيام', 'آخر نسخة ناجحة 2026-12-15', false),
  ];

  @override
  Future<Map<String, dynamic>> get(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    if (!path.contains('/notifications')) return {'blocked': false};
    return {
      'items': [
        for (var i = 0; i < _alerts.length; i++)
          {
            'id': 'n$i',
            'type': _alerts[i].$1,
            'severity': _alerts[i].$2,
            'titleAr': _alerts[i].$3,
            'titleEn': _alerts[i].$3,
            'bodyAr': _alerts[i].$4,
            'bodyEn': _alerts[i].$4,
            'isRead': _alerts[i].$5,
            'createdAt': '2026-12-1${i + 4}T09:00:00.000Z',
          },
      ],
      'total': _alerts.length,
    };
  }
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

  testWidgets('the notification centre', (tester) async {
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
              permissions: ['notifications.read'],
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
            child: const NotificationCenterScreen(),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    await _shoot(tester, key, 'notification-center-ar');
  });
}
